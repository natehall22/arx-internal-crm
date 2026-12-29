/**
 * Trade bills: THE reader and the one door for every change (rules in lib/trade-bills.ts, SQL in migration 202612290310). Switch
 * `tradeBills`, any contractor. Cost codes need Project tools, "waits on" needs the funding plan; without them neither is there.
 *
 * Every change is one entry of BILL_ACTIONS behind `billsAccess` (feature, money permission, this company's job, work category), written
 * by one SQL function that locks the bill and adds the history row in the same step. It records what a person did about a bill: no money
 * moves, no cost line's amount is written, and QuickBooks is told nothing new.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveCostFileAccess } from '@/lib/cost-file-access'
import { currentVersions } from '@/lib/files/replace-version'
import { isCostCodeSlug, type CostCode } from '@/lib/cost-codes'
import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { MONEY_RECORD_PERMISSION } from '@/lib/financials-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { proposalByJob } from '@/lib/job-materials-need'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { loadCostCodes } from '@/lib/project-tools/budget-db'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { dollarsToCents, isUuid, lineTotalCents } from '@/lib/purchase-orders'
import { resolvePoAccess } from '@/lib/purchase-orders-access'
import { listPurchaseOrders, type PurchaseOrder } from '@/lib/purchase-orders-db'
import { itemUnitCostCents, type CostedItem } from '@/lib/quote-margin'
import { readKitComponents } from '@/lib/price-list'
import { isCountedLine } from '@/lib/quotes/pricing'
import { isYmd } from '@/lib/service-plans'
import { isMissingFunctionNamed, isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'
import { houseByCode, isBillPayMethod, sortBills, type BidLine, type BillPayment, type HouseCode, type TradeBill } from '@/lib/trade-bills'
import { ymdInZone } from '@/lib/timezone'
import { loadDraws } from '@/lib/trade-bills-draws'
import { billCodes, knownCode, tradeBillsReady } from '@/lib/trade-bills-ready'
import { papersNote } from '@/lib/trade-papers'
import { crewPapers } from '@/lib/trade-papers-db'
import type { User } from '@/lib/types/database'

export type BillsProfile = Pick<User, 'id' | 'org_id' | 'role'> & Partial<User>
export type BillsFail = { ok: false; status: number; error: string; /** What can be paid now, when a payment was more than that. */ openCents?: number; /** The person may say yes and send it again. */ needsConfirm?: true }
export type BillsCtx = { admin: SupabaseClient; orgId: string; userId: string; jobId: string; canEdit: boolean; /** Supplier files (their invoice, the waiver): who opens and who adds is lib/cost-file-access.ts, the same as everywhere. */ files: { see: boolean; attach: boolean } }
const fail = (status: number, error: string): BillsFail => ({ ok: false, status, error })
const cents = (v: unknown): number => Math.round((Number(v) || 0) * 100)

/** Who may open a job's bills: people who record money, and people who see financials (they look only). Field roles never. */
export async function billsAccess(admin: SupabaseClient, profile: BillsProfile, jobId: string): Promise<{ ok: true; ctx: BillsCtx } | BillsFail> {
  if (!(await isOrgFeatureOn(profile.org_id, 'tradeBills'))) return fail(403, 'Trade bills are turned off for this company')
  if (await resolveIsFieldRole(admin, profile as User)) return fail(403, 'Forbidden')
  // An owner's money OFF switch for this person wins over everything, reports:financials too (as in lib/cost-file-access.ts).
  if ((await resolveOpsAccess(admin, profile.id, profile as User)).permissions.denied?.has(MONEY_RECORD_PERMISSION)) return fail(403, 'Forbidden')
  const access = await resolvePoAccess(admin, profile.id, profile as User)
  if (!access.canBill && !access.canSeePricebookCost) return fail(403, 'Forbidden')
  if (!isUuid(jobId)) return fail(404, 'Job not found')
  const { data: job, error } = await orgDb(admin, profile.org_id).from('production_jobs').select('id').eq('id', jobId).maybeSingle()
  if (error) return fail(503, 'Could not read the job. Try again.')
  if (!job || (await jobHiddenFrom(admin, profile as User, jobId))) return fail(404, 'Job not found')
  return { ok: true, ctx: { admin, orgId: profile.org_id, userId: profile.id, jobId, canEdit: access.canBill, files: await resolveCostFileAccess(admin, profile as User) } }
}

/* ---- Reading --------------------------------------------------------------------------------------------------------------------- */

type Row = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

export type DrawChoice = { id: string; label: string }
export type BillsView =
  | { ready: false }
  | { ready: true; today: string; canEdit: boolean; files: BillsCtx['files']; bills: TradeBill[]; /** Empty = no Project tools: nothing about codes shows. */ codes: CostCode[]; /** The job's draws, for "Waits on". Empty = no funding plan. */ draws: DrawChoice[] }

const MISSING_W9 = (name: string) => `No W-9 on file for ${name}`

/** What to look at before paying each vendor: papers out of date today, or no W-9. A warning only; a failed read says so. */
async function vendorPapers(admin: SupabaseClient, orgId: string, vendors: ReadonlyArray<{ id: string; name: string; subId: string | null }>, today: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const linked = vendors.filter((v) => v.subId)
  if (linked.length === 0 || !(await isOrgFeatureOn(orgId, 'tradePapers'))) return out
  const subs = await orgDb(admin, orgId).from('sub_contractors').select('id, w9_on_file, tracks_time').in('id', linked.map((v) => v.subId as string))
  const by = new Map(((subs.data ?? []) as Row[]).map((r) => [String(r.id), r]))
  await Promise.all(linked.map(async (v) => {
    const papers = await crewPapers(admin, orgId, v.subId as string)
    const sub = by.get(v.subId as string)
    const said = subs.error ? [`Couldn’t check ${v.name}’s papers`] : [papersNote(v.name, papers, today), papers && sub && sub.tracks_time !== true && sub.w9_on_file !== true ? MISSING_W9(v.name) : null].filter(Boolean)
    if (said.length) out.set(v.id, said.join('. '))
  }))
  return out
}

/** Every live bill on the job with its payments, files and warnings. Any read that fails throws: a bill missing a payment looks unpaid. */
export async function loadBillsView(ctx: BillsCtx): Promise<BillsView> {
  const { admin, orgId, jobId } = ctx
  if (!(await tradeBillsReady(admin, orgId))) return { ready: false }
  const db = orgDb(admin, orgId)
  const [zone, today, codes, rows] = await Promise.all([
    loadOrgTimeZone(admin, orgId),
    orgTodayYmd(admin, orgId),
    billCodes(admin, orgId),
    fetchSupabaseAllPages<Row>((from, to) => db.from('purchase_order_bills').select('id, supplier_order_id, vendor_id, bill_number, bill_date, due_date, amount, is_credit, held_amount, cost_code, cost_type, cost_line_id, ok_to_pay_at, ok_to_pay_by, waits_on_line_id, waiver_document_id, version').eq('job_id', jobId).eq('status', 'active').order('created_at').order('id').range(from, to)),
  ])
  const ids = rows.map((r) => String(r.id))
  const uniq = (k: string) => Array.from(new Set(rows.map((r) => str(r[k])).filter(Boolean))) as string[]
  const [draws, payments, vendors, orders, attached] = await Promise.all([
    loadDraws(admin, orgId, jobId, uniq('waits_on_line_id')),
    selectIn<Row>(ids, (chunk, from, to) => db.from('vendor_bill_payments').select('id, bill_id, credit_bill_id, amount, paid_on, method, check_number, note, created_by').is('voided_at', null).in('bill_id', chunk).order('paid_on').order('created_at').order('id').range(from, to)),
    selectIn<Row>(uniq('vendor_id'), (chunk, from, to) => db.from('vendors').select('id, name, sub_contractor_id').in('id', chunk).order('id').range(from, to)),
    selectIn<Row>(uniq('supplier_order_id'), (chunk, from, to) => db.from('supplier_orders').select('id, po_number').in('id', chunk).order('id').range(from, to)),
    selectIn<Row>(ctx.files.see ? uniq('cost_line_id') : [], (chunk, from, to) => db.from('cost_attachments').select('job_cost_line_id, document_id').is('deleted_at', null).in('job_cost_line_id', chunk).order('created_at').order('id').range(from, to)),
  ])
  // A file somebody replaced under Files is shown as the version that counts now.
  const now = await currentVersions(admin, orgId, ctx.files.see ? [...attached.map((a) => String(a.document_id)), ...uniq('waiver_document_id')] : [])
  const docIds = Array.from(new Set(Array.from(now.values())))
  const people = Array.from(new Set([...payments.map((p) => str(p.created_by)), ...uniq('ok_to_pay_by')].filter(Boolean))) as string[]
  const [docs, names] = await Promise.all([
    selectIn<Row>(docIds, (chunk, from, to) => db.from('documents').select('id, filename, status').is('deleted_at', null).in('id', chunk).order('id').range(from, to)),
    selectIn<Row>(people, (chunk, from, to) => db.from('users').select('id, full_name').in('id', chunk).order('id').range(from, to)),
  ])
  const docOf = new Map(docs.filter((d) => d.status !== 'archived' && d.status !== 'deleted').map((d) => [String(d.id), { documentId: String(d.id), filename: String(d.filename ?? 'File') }]))
  const nameOf = (id: unknown) => (names.find((n) => n.id === id)?.full_name as string | null | undefined) ?? null
  const vendorOf = new Map(vendors.map((v) => [String(v.id), { id: String(v.id), name: String(v.name ?? 'Vendor'), subId: str(v.sub_contractor_id) }]))
  const papers = await vendorPapers(admin, orgId, Array.from(vendorOf.values()), today)
  const poOf = new Map(orders.map((o) => [String(o.id), String(o.po_number ?? '')]))

  const bills = rows.map((r): TradeBill => {
    const id = String(r.id)
    const waiver = now.get(String(r.waiver_document_id)) ?? null
    const waits = draws ? str(r.waits_on_line_id) : null
    const draw = waits ? draws?.get(waits) : undefined
    return {
      id,
      poId: String(r.supplier_order_id),
      poLabel: poOf.get(String(r.supplier_order_id)) ?? '',
      vendorId: String(r.vendor_id),
      vendorName: vendorOf.get(String(r.vendor_id))?.name ?? 'Vendor',
      billNumber: str(r.bill_number),
      billDate: str(r.bill_date),
      dueDate: str(r.due_date),
      isCredit: r.is_credit === true,
      amountCents: cents(r.amount),
      heldCents: cents(r.held_amount),
      settledCents: payments.filter((p) => p.bill_id === id || p.credit_bill_id === id).reduce((a, p) => a + cents(p.amount), 0),
      okToPay: r.ok_to_pay_at ? { day: ymdInZone(new Date(String(r.ok_to_pay_at)), zone), by: nameOf(r.ok_to_pay_by) } : null,
      costCode: codes.length ? str(r.cost_code) : null,
      costType: String(r.cost_type),
      costLineId: str(r.cost_line_id),
      waitsOn: waits ? { id: waits, label: draw?.label ?? 'A draw', over: draw ? draw.over : 'removed' } : null,
      waiver: waiver ? docOf.get(waiver) ?? null : null,
      files: Array.from(new Set(attached.filter((a) => a.job_cost_line_id === r.cost_line_id).map((a) => now.get(String(a.document_id)) ?? ''))).filter((d) => d !== waiver).map((d) => docOf.get(d)).filter((d): d is NonNullable<typeof d> => !!d),
      payments: payments.filter((p) => p.bill_id === id).map((p): BillPayment => ({ id: String(p.id), amountCents: cents(p.amount), paidOn: String(p.paid_on), method: p.method as BillPayment['method'], checkNumber: str(p.check_number), note: str(p.note), by: nameOf(p.created_by) })),
      papers: r.is_credit === true ? null : papers.get(String(r.vendor_id)) ?? null,
      version: Number(r.version),
    }
  })
  return { ready: true, today, canEdit: ctx.canEdit, files: ctx.files, bills: sortBills(bills, today), codes, draws: Array.from(draws ?? []).filter(([, d]) => !d.over).map(([id, d]) => ({ id, label: d.label })) }
}

/** Ordered, billed, paid and still to come per cost code, for the budget card. Null = the switch is off or the update has not run. */
export async function loadHouseByCode(admin: SupabaseClient, orgId: string, jobId: string): Promise<Record<string, HouseCode> | null> {
  if (!(await tradeBillsReady(admin, orgId))) return null
  const db = orgDb(admin, orgId)
  const [codes, orders, rows] = await Promise.all([
    loadCostCodes(admin, orgId),
    listPurchaseOrders(admin, orgId, { jobId }, { showMoney: true }),
    fetchSupabaseAllPages<Row>((from, to) => db.from('purchase_order_bills').select('id, supplier_order_id, amount, is_credit, cost_code, cost_type').eq('job_id', jobId).eq('status', 'active').order('id').range(from, to)),
  ])
  const paid = await selectIn<Row>(rows.map((r) => String(r.id)), (chunk, from, to) => db.from('vendor_bill_payments').select('id, bill_id, amount').is('voided_at', null).neq('method', 'credit').in('bill_id', chunk).order('id').range(from, to))
  return Object.fromEntries(houseByCode(
    orders.filter((o: PurchaseOrder) => o.kind === 'general').map((o) => ({ id: o.id, status: o.status, lines: o.lines.map((l) => ({ costCode: knownCode(l.costCode, codes), costType: l.costType, totalCents: lineTotalCents(l.quantity, l.unitCostCents) })) })),
    rows.map((r) => ({ orderId: String(r.supplier_order_id), costCode: str(r.cost_code), costType: String(r.cost_type), isCredit: r.is_credit === true, amountCents: cents(r.amount), paidCents: paid.filter((p) => p.bill_id === r.id).reduce((a, p) => a + cents(p.amount), 0) })),
  ))
}

/** The lines of the house's approved bid (the quote behind the job). Our cost only for a person who may see price book costs. Null = no approved bid. */
export async function loadBidLines(admin: SupabaseClient, orgId: string, jobId: string, withCost: boolean): Promise<BidLine[] | null> {
  const db = orgDb(admin, orgId)
  const { data: job, error } = await db.from('production_jobs').select('id, project_id, linked_proposal_id, accepted_proposal_id').eq('id', jobId).maybeSingle()
  if (error) throw new Error(`bid: ${error.message}`)
  const proposalId = job ? (await proposalByJob(admin, orgId, [job as { id: string }])).get(jobId) : undefined
  if (!proposalId) return null
  const rows = (await fetchSupabaseAllPages<Row>((from, to) => db.from('proposal_line_items').select('id, category, name, quantity, unit, line_total, pricebook_item_id, is_optional, optional_default_on, auto_kind, service_plan_template_id').eq('proposal_id', proposalId).order('sort_order').order('id').range(from, to)))
    .filter((l) => isCountedLine(l as never) && !l.service_plan_template_id)
  const items = new Map<string, CostedItem>()
  if (withCost) {
    const read = async (ids: string[]) => {
      for (const i of await selectIn<CostedItem>(ids.filter((id) => !items.has(id)), (chunk, from, to) => db.from('pricebook_items').select('id, cost_price, material_cost, labor_cost, components').in('id', chunk).order('id').range(from, to))) items.set(i.id, i)
    }
    await read(Array.from(new Set(rows.map((r) => str(r.pricebook_item_id)).filter(Boolean))) as string[])
    await read(Array.from(new Set(Array.from(items.values()).flatMap((i) => readKitComponents(i.components).map((c) => c.itemId)))))
  }
  return rows.map((l) => {
    const item = items.get(String(l.pricebook_item_id))
    const unit = l.auto_kind || l.unit === 'percent' ? 0 : item ? itemUnitCostCents(item, items) : null
    return { section: str(l.category)?.trim() || 'Other', name: String(l.name ?? 'Item'), priceCents: cents(l.line_total), costCents: unit === null ? null : Math.round((Number(l.quantity) || 0) * unit) }
  })
}

/* ---- Changing -------------------------------------------------------------------------------------------------------------------- */

type Done = { ok: true; /** False = it was already so (a repeat). */ changed: boolean; /** The bill as it is after this save. */ version?: number }
type Input = Record<string, unknown>

const SAID: Record<string, [number, string]> = {
  bill_not_found: [404, 'Bill not found.'],
  payment_taken_off: [409, 'This payment was recorded and then taken off. Close this and open it again to record a new one.'],
  payment_differs: [409, 'A payment was already recorded from this form with other details. Close it and look at the bill.'],
  payment_not_found: [404, 'Payment not found.'],
  bill_void: [409, 'This bill was voided.'],
  bill_changed: [409, 'Someone changed this bill. Look at it again, then try once more.'],
  is_credit: [409, 'This is a vendor credit. Use it on a bill instead.'],
  held_too_much: [409, 'That is more than what is still owed on the bill.'],
  over_open: [409, 'That is more than can be paid on this bill now.'],
  over_credit: [409, 'That is more than what is left of the credit.'],
  bad_credit: [409, 'A credit can only be used on the same vendor’s bill on this job.'],
}

async function run(ctx: BillsCtx, fn: string, args: Row): Promise<Done | BillsFail> {
  const { data, error } = await ctx.admin.rpc(fn, { p_org: ctx.orgId, p_user: ctx.userId, ...args })
  if (error) {
    if (isMissingFunctionNamed(error, fn)) return fail(503, 'Trade bills are not switched on yet (database update pending).')
    const key = Object.keys(SAID).find((k) => error.message?.includes(k))
    if (!key) {
      console.error('[trade-bills]', fn, error)
      return fail(503, 'That did not save. Try again.')
    }
    const open = key.startsWith('over_') ? Number((error as { details?: string }).details) : NaN
    return { ...fail(...SAID[key]), ...(Number.isFinite(open) ? { openCents: Math.max(0, Math.round(open * 100)) } : {}) }
  }
  const r = (data ?? {}) as { changed?: boolean; again?: boolean; version?: number }
  return { ok: true, changed: r.changed !== false && r.again !== true, ...(r.version ? { version: r.version } : {}) }
}

const patch = (ctx: BillsCtx, i: Input, p: Row) => (Number.isInteger(i.version) ? run(ctx, 'set_vendor_bill', { p_bill: i.bill_id, p_version: i.version, p_patch: p }) : Promise.resolve(fail(400, 'Look at the bill again, then try once more.')))

export const BILL_ACTIONS = {
  /** { due_date: 'YYYY-MM-DD' | null } */
  set_due: async (ctx: BillsCtx, i: Input) => {
    const due = i.due_date || null
    if (due && (!isYmd(due) || due < '2000-01-01' || due > '2100-12-31')) return fail(400, 'Pick a real due date.')
    return patch(ctx, i, { due_date: due })
  },
  /** { ok: boolean }. Its own fact: it is not needed to record a payment, and paying does not set it. */
  ok_to_pay: async (ctx: BillsCtx, i: Input) => (typeof i.ok === 'boolean' ? patch(ctx, i, { ok_to_pay: i.ok }) : fail(400, 'Say yes or no.')),
  /** { amount: dollars } kept back from this bill (a warranty hold). 0 = none. */
  set_held: async (ctx: BillsCtx, i: Input) => {
    const c = i.amount === '' ? 0 : dollarsToCents(i.amount)
    return c === null || c < 0 ? fail(400, 'Enter an amount of $0 or more.') : patch(ctx, i, { held_amount: c / 100 })
  },
  /** { cost_code }: moves the bill, and its one cost line, to another code. Its amount never changes. */
  set_code: async (ctx: BillsCtx, i: Input) => {
    if (!isCostCodeSlug(i.cost_code) || !(await billCodes(ctx.admin, ctx.orgId)).some((c) => c.code === i.cost_code)) return fail(400, 'Pick a cost code from your list.')
    return patch(ctx, i, { cost_code: i.cost_code })
  },
  /** { line_id: funding line | null } */
  waits_on: async (ctx: BillsCtx, i: Input) => {
    const { data } = await orgDb(ctx.admin, ctx.orgId).from('purchase_order_bills').select('waits_on_line_id').eq('id', String(i.bill_id)).maybeSingle()
    const had = str((data as Row | null)?.waits_on_line_id)
    const draws = await loadDraws(ctx.admin, ctx.orgId, ctx.jobId, had ? [had] : [])
    const next = i.line_id ? draws?.get(String(i.line_id)) : null
    if (i.line_id && next?.over === 'paid') return fail(409, 'That draw is already paid, so there is nothing to wait for.')
    if (i.line_id && (!next || next.over)) return fail(400, 'Pick a draw on this job’s funding plan.')
    const was = had ? draws?.get(had)?.label ?? null : null
    return patch(ctx, i, { waits_on_line_id: i.line_id || null, waits_on_label: next?.label ?? null, waits_on_was: was })
  },
  /** { document_id: a file already on this bill | null } */
  set_waiver: async (ctx: BillsCtx, i: Input) => {
    if (i.document_id) {
      const db = orgDb(ctx.admin, ctx.orgId)
      const bill = isUuid(i.document_id) ? await db.from('purchase_order_bills').select('cost_line_id').eq('id', String(i.bill_id)).maybeSingle() : null
      const line = str((bill?.data as Row | null | undefined)?.cost_line_id)
      const file = line ? await db.from('cost_attachments').select('id').eq('job_cost_line_id', line).eq('document_id', String(i.document_id)).is('deleted_at', null).maybeSingle() : null
      if (bill?.error || file?.error) return fail(503, 'Could not check the file. Try again.')
      if (!file?.data) return fail(400, 'That file is not on this bill.')
    }
    return patch(ctx, i, { waiver_document_id: i.document_id || null })
  },
  /** { amount, paid_on, method, check_number?, confirm_check?, note?, key } or { credit_bill_id, amount, paid_on, key }. A record of what a person paid elsewhere. */
  record_payment: async (ctx: BillsCtx, i: Input) => {
    const c = dollarsToCents(i.amount)
    if (c === null || c <= 0) return fail(400, 'Enter the amount paid (more than $0).')
    if (!isYmd(i.paid_on) || i.paid_on < '2000-01-01') return fail(400, 'Pick the day it was paid.')
    if (i.paid_on > (await orgTodayYmd(ctx.admin, ctx.orgId))) return fail(400, 'The day it was paid can’t be in the future.')
    const credit = i.credit_bill_id || null
    if (credit && !isUuid(credit)) return fail(400, 'Pick the credit to use.')
    if (!credit && !isBillPayMethod(i.method)) return fail(400, 'Pick how it was paid.')
    if (typeof i.key !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(i.key)) return fail(400, 'Close this and open it again.')
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '') || null
    const check = !credit && i.method === 'check' ? text(i.check_number, 40) : null
    if (check && i.confirm_check !== true) {
      const { data, error } = await orgDb(ctx.admin, ctx.orgId).from('vendor_bill_payments').select('check_number, client_key').eq('bill_id', String(i.bill_id)).is('voided_at', null).not('check_number', 'is', null)
      if (error) return isMissingTable(error) ? fail(503, 'Trade bills are not switched on yet (database update pending).') : fail(503, 'Could not check the check number. Try again.')
      // The same form again (a retry) is not a second check.
      if (((data ?? []) as Row[]).some((p) => p.client_key !== i.key && String(p.check_number).toLowerCase() === check.toLowerCase())) return { ...fail(409, 'This check is already recorded. Record it again?'), needsConfirm: true as const }
    }
    return run(ctx, 'record_vendor_bill_payment', { p_bill: i.bill_id, p_amount: c / 100, p_paid_on: i.paid_on, p_method: credit ? 'credit' : i.method, p_check: check, p_note: text(i.note, 300), p_key: i.key, p_credit_bill: credit })
  },
  /** { payment_id }: it was recorded by mistake. */
  remove_payment: async (ctx: BillsCtx, i: Input) => (isUuid(i.payment_id) ? run(ctx, 'void_vendor_bill_payment', { p_bill: i.bill_id, p_payment: i.payment_id }) : fail(404, 'Payment not found.')),
} as const

/** THE door for every change to a bill. The route, the screens and any later AI tool call this. */
export async function doBillAction(admin: SupabaseClient, profile: BillsProfile, jobId: string, action: unknown, input: Input): Promise<Done | BillsFail> {
  if (typeof action !== 'string' || !Object.hasOwn(BILL_ACTIONS, action)) return fail(400, 'Unknown action')
  const access = await billsAccess(admin, profile, jobId)
  if (!access.ok) return access
  if (!access.ctx.canEdit) return fail(403, 'Forbidden')
  if (!isUuid(input.bill_id)) return fail(404, 'Bill not found.')
  const { data, error } = await orgDb(admin, profile.org_id).from('purchase_order_bills').select('id').eq('id', input.bill_id).eq('job_id', jobId).maybeSingle()
  if (error) return fail(503, 'Could not read the bill. Try again.')
  if (!data) return fail(404, 'Bill not found.')
  return BILL_ACTIONS[action as keyof typeof BILL_ACTIONS](access.ctx, input)
}
