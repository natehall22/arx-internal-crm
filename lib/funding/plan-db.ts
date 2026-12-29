/**
 * The funding plan, server side: who may touch it, the ONE loader, and one function per action. Pure rules: lib/funding/plan.ts.
 *
 * Every write is one SQL function of migration 202612290100: it locks the job, checks the line is still as the person saw it,
 * writes, and leaves one line in the job's history. Invoices are made only by create_job_invoice_checked (inside those
 * functions). Nothing here writes sale_amount, commission, payments or paid-in-full.
 *
 * Off (feature `fundingPlan`) or before the migration runs: `loadFundingPlan` answers ready: false and nothing is shown.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { formatCurrency } from '@/lib/job-payments'
import { loadInvoiceOwed } from '@/lib/invoice-balance'
import { applyJobPaymentToOpenInvoices, finalizeAndSendInvoice, recalculateInvoiceTotals } from '@/lib/invoices'
import { recordJobChanges } from '@/lib/job-changes'
import { jobCollections } from '@/lib/job-collection-db'
import { lotPoRefusal } from '@/lib/lot-jobs'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { leftToApply, loadGivenBackCents } from '@/lib/payment-left'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { JobInvoice } from '@/lib/types/invoices'
import type { PaymentPayer } from '@/lib/types/job-payments'
import { buildFundingView, paymentPayerOf, LINE_KIND_LABELS, PAYER_KIND_LABELS, type FundingInvoice, type FundingLineRow, type FundingPayer, type FundingStage, type FundingView, type SignedChangeOrder } from './plan'

type Fail = { ok: false; status: number; error: string; code?: string }
const fail = (status: number, error: string, code?: string): Fail => ({ ok: false, status, error, ...(code ? { code } : {}) })

export const FUNDING_NOT_READY = 'The funding plan needs a database update first. Ask your admin to apply it.'

type Profile = { id: string; org_id: string; role: string; custom_role_id?: string | null }
export type FundingCtx = { admin: SupabaseClient; orgId: string; userId: string; jobId: string }

/**
 * THE gate, asked by every action and every reader (screen or AI connector): the company has the plan on, the person bills jobs
 * (money:record), is not a field role (refused before any grant), and the job is this company's and inside their work.
 */
export async function fundingAccess(admin: SupabaseClient, profile: Profile, jobId: string): Promise<{ ok: true; ctx: FundingCtx } | Fail> {
  if (!(await isOrgFeatureOn(profile.org_id, 'fundingPlan'))) return fail(403, 'The funding plan is turned off for this company', 'feature_off')
  if ((await resolveIsFieldRole(admin, profile)) || !(await callerCanAccessJobBilling(admin, profile))) return fail(403, 'Forbidden')
  const { data: job, error } = await orgDb(admin, profile.org_id).from('production_jobs').select('id').eq('id', jobId).maybeSingle()
  if (error && error.code !== '22P02') return fail(500, 'Could not read the job. Try again.')
  if (!job || (await jobHiddenFrom(admin, profile as never, jobId))) return fail(404, 'Job not found')
  return { ok: true, ctx: { admin, orgId: profile.org_id, userId: profile.id, jobId } }
}

// ---- reading -----------------------------------------------------------------------------------------------------------

export type FundingState =
  | { ready: false }
  | {
      ready: true
      /** Why no plan can be made or changed; null = it can. */
      locked: string | null
      /** null = no plan on this job yet. */
      view: FundingView | null
      /** Before a plan: what is on the job already, for the start form. */
      start: { contractCents: number; invoices: FundingView['otherInvoices']; customerName: string | null } | null
      stages: FundingStage[]
      /** Payments on the job with money no invoice holds yet, by who paid it. The screen offers a line only its own payer's. */
      jobMoney: Array<{ payer: PaymentPayer; cents: number }>
    }

const PAYER_COLS = 'id, kind, name, contact_name, contact_email, contact_phone, loan_number, held_bps, pays, version'
const LINE_COLS = 'id, payer_id, kind, label, amount_cents, held_cents, asked_cents, approved_cents, stage_key, change_order_id, held_from_payer_id, adopted, asked_on, approved_on, short_payer_id, sort_order, version, created_at'

/** Every read that fails throws (a plan missing a payment or a line is a wrong plan); only "the tables are not there yet" is quiet. */
export async function loadFundingPlan({ admin, orgId, jobId }: Pick<FundingCtx, 'admin' | 'orgId' | 'jobId'>): Promise<FundingState> {
  const db = orgDb(admin, orgId)
  const payersRes = await db.from('job_funding_payers').select(PAYER_COLS).eq('job_id', jobId).is('removed_at', null).order('created_at').order('id')
  if (isMissingTable(payersRes.error)) return { ready: false }
  const [linesRes, jobRes, invoicesRes] = await Promise.all([
    db.from('job_funding_lines').select(LINE_COLS).eq('job_id', jobId).is('removed_at', null),
    db.from('production_jobs').select('id, sale_amount, status, billing_mode, project_id, customer:customers(name)').eq('id', jobId).maybeSingle(),
    db.from('job_invoices').select('*').eq('job_id', jobId).neq('status', 'void').order('created_at'),
  ])
  for (const r of [payersRes, linesRes, jobRes, invoicesRes]) if (r.error) throw new Error(`funding plan: ${r.error.message}`)
  const job = jobRes.data as { sale_amount: number | null; status: string; billing_mode: string | null; project_id: string | null; customer: { name: string | null } | Array<{ name: string | null }> | null } | null
  if (!job) throw new Error('funding plan: job not found')
  const rows = (invoicesRes.data ?? []) as Array<JobInvoice & { funding_line_id?: string | null }>
  const payers = (payersRes.data ?? []) as FundingPayer[]
  const contractCents = Math.round(Number(job.sale_amount ?? 0) * 100)

  const [items, owed, collections, changeOrders, stages, free] = await Promise.all([
    loadItems(admin, rows.map((r) => r.id)),
    loadInvoiceOwed(admin, orgId, rows),
    jobCollections(admin, orgId, [jobId]),
    loadSignedChangeOrders(admin, orgId, jobId, job.project_id),
    loadStageNames(admin, orgId, jobId),
    unusedPayments(admin, jobId),
  ])
  const jobMoney = Array.from(new Set(free.map((p) => p.payer))).map((payer) => ({ payer, cents: free.filter((p) => p.payer === payer).reduce((t, p) => t + p.left, 0) }))
  const invoices: FundingInvoice[] = rows.map((r) => ({
    id: r.id, number: r.invoice_number, status: r.status, totalCents: r.total_cents, taxCents: r.tax_cents ?? 0,
    owedCents: owed.get(r.id)?.balanceCents ?? r.total_cents, dueAt: r.due_at ? String(r.due_at).slice(0, 10) : null, lineId: r.funding_line_id ?? null, emailed: !!r.sent_to_email,
    description: items.get(r.id)?.description ?? null, extraWork: items.get(r.id)?.extraWork ?? false,
  }))
  const locked = job.status === 'cancelled' ? 'This job is cancelled, so its funding plan is kept as it was.'
    : job.billing_mode === 'time_materials' ? 'This job is billed by the hour, so it has no funding plan.'
    : contractCents <= 0 ? 'This job has no signed price yet. The plan starts from the contract.' : null
  const view = buildFundingView({
    contractCents, inCents: collections.get(jobId)?.collectedCents ?? 0, payers, lines: (linesRes.data ?? []) as FundingLineRow[], invoices, changeOrders, stages,
  })
  const customer = Array.isArray(job.customer) ? job.customer[0] : job.customer
  return payers.length > 0
    ? { ready: true, locked, view, start: null, stages, jobMoney }
    : { ready: true, locked, view: null, start: { contractCents, invoices: view.otherInvoices, customerName: customer?.name ?? null }, stages, jobMoney }
}

type FreePayment = { id: string; amount_cents: number; funding_status: string | null; payer: PaymentPayer; left: number }

/** Money in on the job that no invoice holds yet, oldest first (undone and refunded money left out). The job was checked in its company. */
async function unusedPayments(admin: SupabaseClient, jobId: string): Promise<FreePayment[]> {
  const { data, error } = await admin.from('job_payments').select('id, amount_cents, funding_status, payer').eq('job_id', jobId).gt('amount_cents', 0).order('paid_at').order('created_at').limit(1000) // org-scope-ok: the job was just read company-scoped
  if (error) throw new Error(`funding plan: payments: ${error.message}`)
  const rows = ((data ?? []) as Array<Omit<FreePayment, 'left'>>).filter((p) => p.funding_status !== 'pending')
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const [back, apps] = await Promise.all([
    loadGivenBackCents(admin, jobId, ids),
    admin.from('invoice_payments').select('job_payment_id, applied_cents').in('job_payment_id', ids), // org-scope-ok: this job's own payments
  ])
  if (apps.error) throw new Error(`funding plan: payments on invoices: ${apps.error.message}`)
  const used = new Map<string, number>()
  for (const a of (apps.data ?? []) as Array<{ job_payment_id: string; applied_cents: number }>) used.set(a.job_payment_id, (used.get(a.job_payment_id) ?? 0) + a.applied_cents)
  return rows.map((r) => ({ ...r, left: leftToApply(r.amount_cents, used.get(r.id) ?? 0, back.get(r.id) ?? 0) })).filter((r) => r.left > 0)
}

async function loadItems(admin: SupabaseClient, invoiceIds: string[]): Promise<Map<string, { description: string; extraWork: boolean }>> {
  const out = new Map<string, { description: string; extraWork: boolean }>()
  if (invoiceIds.length === 0) return out
  const { data, error } = await admin.from('job_invoice_items').select('invoice_id, description, lot_work_line_id, sort_order').in('invoice_id', invoiceIds).order('sort_order') // org-scope-ok: the invoice ids were just read company-scoped
  if (error) throw new Error(`funding plan: invoice lines: ${error.message}`)
  for (const r of (data ?? []) as Array<{ invoice_id: string; description: string; lot_work_line_id: string | null }>) {
    const have = out.get(r.invoice_id)
    out.set(r.invoice_id, { description: have?.description ?? r.description, extraWork: (have?.extraWork ?? false) || !!r.lot_work_line_id })
  }
  return out
}

/** Signed change orders of the job (one saved before the job existed hangs off its project): the commission base's own rule. */
async function loadSignedChangeOrders(admin: SupabaseClient, orgId: string, jobId: string, projectId: string | null): Promise<SignedChangeOrder[]> {
  const read = (cols: string) => {
    const q = orgDb(admin, orgId).from('job_change_orders').select(cols).eq('status', 'completed')
    return (projectId ? q.or(`job_id.eq.${jobId},and(job_id.is.null,project_id.eq.${projectId})`) : q.eq('job_id', jobId)).order('created_at')
  }
  const base = 'id, co_number, description, original_amount, updated_total'
  let { data, error } = await read(`${base}, funding_payer_id`)
  if (isMissingColumn(error, 'funding_payer_id')) ({ data, error } = await read(base))
  if (error) throw new Error(`funding plan: change orders: ${error.message}`)
  return ((data ?? []) as Array<{ id: string; co_number: string; description: string | null; original_amount: number | null; updated_total: number | null; funding_payer_id?: string | null }>).map((c) => ({
    id: c.id, number: c.co_number, description: c.description, payerId: c.funding_payer_id ?? null,
    deltaCents: Math.round(Number(c.updated_total ?? 0) * 100) - Math.round(Number(c.original_amount ?? 0) * 100),
  }))
}

async function loadStageNames(admin: SupabaseClient, orgId: string, jobId: string): Promise<FundingStage[]> {
  const { data, error } = await orgDb(admin, orgId).from('job_stages').select('stage_key, name, done_at').eq('job_id', jobId).order('sort_order')
  if (error) {
    if (isMissingTable(error)) return []
    throw new Error(`funding plan: schedule: ${error.message}`)
  }
  return ((data ?? []) as Array<{ stage_key: string; name: string; done_at: string | null }>).map((s) => ({ key: s.stage_key, name: s.name, done: !!s.done_at }))
}

/**
 * The jobs of a list whose billing runs through a funding plan. Off, or before the migration = none, without reading the table,
 * so every other company's billing is exactly as before. A failed read throws: guessing "no plan" would bill held money early.
 */
export async function jobsWithFundingPlan(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Set<string>> {
  if (jobIds.length === 0 || !(await isOrgFeatureOn(orgId, 'fundingPlan'))) return new Set()
  const { data, error } = await orgDb(admin, orgId).from('job_funding_payers').select('job_id').in('job_id', [...jobIds]).is('removed_at', null)
  if (isMissingTable(error)) return new Set()
  if (error) throw new Error(`Could not check the funding plan: ${error.message}`)
  return new Set(((data ?? []) as Array<{ job_id: string }>).map((r) => r.job_id))
}

export const BILL_FROM_PLAN = 'This job has a funding plan. Bill it from Funding, so held money is not billed early.'

// ---- actions -----------------------------------------------------------------------------------------------------------

type Done = { ok: true; duplicate?: boolean; lineId?: string; payerId?: string; invoiceId?: string; invoiceNumber?: string; restLineId?: string | null }
export type FundingResult = Done | Fail

const WORDS: Record<string, [number, string]> = {
  job_not_found: [404, 'Job not found'],
  job_cancelled: [409, 'This job is cancelled, so its funding plan cannot change.'],
  hourly_job: [409, 'This job is billed by the hour, so it has no funding plan.'],
  no_contract: [409, 'This job has no signed price yet. The plan starts from the contract.'],
  payer_not_found: [404, 'That payer is not on this plan anymore. Look again.'],
  line_not_found: [404, 'That line is not on this plan anymore. Look again.'],
  invoice_not_found: [404, 'That invoice is not on this job anymore. Look again.'],
  change_order_not_found: [404, 'That change order is not signed on this job.'],
  line_changed: [409, 'Someone just changed this. Nothing was saved. Look again.'],
  line_billed: [409, 'This is already billed, so it cannot change. Void the invoice first.'],
  line_asked: [409, 'The bank has been asked for this. Pull it back first, then change it.'],
  payer_in_use: [409, 'Lines on the plan still belong to this payer. Move those first.'],
  more_than_asked: [400, 'That is more than was asked for.'],
  not_asked: [409, 'Ask the bank for this first.'],
  not_approved: [409, 'The bank has not approved this yet.'],
  already_approved: [409, 'Someone already saved a different answer for this. Look again.'],
  no_ask_needed: [409, 'Only a bank or an investor is asked. Bill this one instead.'],
  own_money: [409, 'Our own money is never invoiced.'],
  nothing_to_bill: [400, 'All of it would be held, so there is nothing to bill.'],
  held_released: [409, 'The money held on this was already released. Take that line off first.'],
  not_short: [409, 'This invoice is not waiting on money.'],
  not_billed: [409, 'This is not billed yet.'],
  extra_work_invoice: [409, 'That invoice bills extra work on top of the contract, so it stays off the plan.'],
  already_invoiced: [409, 'The invoices on this job already cover its contract. Void the extra invoice first.'],
  over_contract: [409, 'That is more than the contract has left to bill.'],
  too_many: [400, 'That is more than one plan holds.'],
  bad_input: [400, 'Check what you typed.'],
}

async function run(ctx: FundingCtx, fn: string, args: Record<string, unknown>): Promise<FundingResult> {
  const call = () => ctx.admin.rpc(fn, { p_org: ctx.orgId, p_job: ctx.jobId, p_user: ctx.userId, ...args })
  let { data, error } = await call()
  // Two people made invoices on this job at the same moment and the database undid one of them completely: do that one again.
  if (error?.code === '40P01') ({ data, error } = await call())
  if (error) {
    const code = String(error.message ?? '').trim()
    if (error.code === 'PGRST202' || error.code === '42883') return fail(409, FUNDING_NOT_READY)
    if (code === 'more_than_held') return fail(409, `Only ${formatCurrency(Math.max(0, Number(error.details) || 0))} is held and not released yet.`, code)
    const w = WORDS[code]
    if (w) return fail(w[0], w[1], code)
    if (error.code === '23514' || error.code === '22P02' || error.code === '22003') return fail(400, 'Check what you typed.')
    console.error('[funding plan]', fn, ctx.jobId, error.code, error.message)
    return fail(500, 'Could not save. Try again.')
  }
  const r = (data ?? {}) as { line_id?: string; line_ids?: string[]; payer_id?: string; invoice_id?: string; invoice_number?: string; rest_line_id?: string | null; duplicate?: boolean }
  return { ok: true, duplicate: r.duplicate === true, lineId: r.line_id ?? r.line_ids?.[0], payerId: r.payer_id, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number, restLineId: r.rest_line_id ?? null }
}

/** An action that makes an invoice: a builder's lot asks for its PO number first; then the invoice gets its tax snapshot like any other. */
async function runBilling(ctx: FundingCtx, fn: string, args: Record<string, unknown>): Promise<FundingResult> {
  const refusal = await lotPoRefusal(ctx.admin, ctx.jobId, ctx.orgId)
  if (refusal) return fail(409, refusal)
  const r = await run(ctx, fn, args)
  // A contract line is untaxed, so the total does not move. The invoice is already saved: a failure here must not read as "not billed".
  if (r.ok && r.invoiceId && !r.duplicate) await recalculateInvoiceTotals(ctx.admin, r.invoiceId).catch((e) => console.error('[funding plan] tax snapshot', r.invoiceId, (e as Error).message))
  return r
}

// Input checks. Amounts arrive in whole cents; anything else is refused, never rounded.
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null)
const id = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null)
const centsOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2_000_000_000 ? v : null)
const dayOf = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null)
const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k)
const version = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null)
const key = (ctx: FundingCtx, v: unknown): string | null => (typeof v === 'string' && v.trim() ? `${ctx.userId}:${v.trim()}`.slice(0, 110) : null)

function payerFields(input: Record<string, unknown>, isNew: boolean): { fields: Record<string, unknown> } | Fail {
  const f: Record<string, unknown> = {}
  if (isNew || has(input, 'kind')) {
    if (typeof input.kind !== 'string' || !has(PAYER_KIND_LABELS, input.kind)) return fail(400, 'Pick who this is: buyer, bank, investor or our own money')
    f.kind = input.kind
  }
  if (isNew || has(input, 'name')) {
    const name = text(input.name, 120)
    if (!name) return fail(400, 'Give the payer a name')
    f.name = name
  }
  for (const [k, max] of [['contact_name', 120], ['contact_email', 200], ['contact_phone', 40], ['loan_number', 60]] as const) {
    if (!has(input, k)) continue
    const v = input[k]
    if (v !== null && (typeof v !== 'string' || v.trim().length > max)) return fail(400, 'That is too long')
    f[k] = typeof v === 'string' ? v.trim() : ''
  }
  if (has(input, 'held_percent')) {
    const pct = input.held_percent === '' || input.held_percent === null ? 0 : Number(input.held_percent)
    const bps = Math.round(pct * 100)
    if (!Number.isFinite(pct) || pct < 0 || pct > 50 || Math.abs(bps - pct * 100) > 1e-6) return fail(400, 'The percent held is 0 to 50, with at most two decimals')
    f.held_bps = bps
  }
  if (has(input, 'pays')) {
    if (input.pays !== 'us' && input.pays !== 'client') return fail(400, 'Pick who the bank pays')
    f.pays = input.pays
  }
  return { fields: f }
}

const isLineKind = (v: unknown): v is keyof typeof LINE_KIND_LABELS => typeof v === 'string' && has(LINE_KIND_LABELS, v)

/** The first plan for a job. Invoices already on the job come along, each under the payer picked for it. */
export async function startPlan(ctx: FundingCtx, input: { payers?: unknown; adopt?: unknown }): Promise<FundingResult> {
  if (!Array.isArray(input.payers) || input.payers.length === 0 || input.payers.length > 12) return fail(400, 'Add at least one payer')
  const payers: Record<string, unknown>[] = []
  for (const p of input.payers) {
    const r = payerFields((p ?? {}) as Record<string, unknown>, true)
    if (!('fields' in r)) return r
    payers.push(r.fields)
  }
  const adopt: Record<string, unknown>[] = []
  for (const a of Array.isArray(input.adopt) ? (input.adopt as Array<Record<string, unknown>>) : []) {
    const label = text(a?.label, 120)
    const payer = a?.payer
    if (!id(a?.invoice_id) || !label || !isLineKind(a?.kind) || typeof payer !== 'number' || !Number.isInteger(payer) || !heldOk(a?.held_cents)) return fail(400, 'Check the invoices already on this job')
    adopt.push({ invoice_id: a.invoice_id, payer, kind: a.kind, label, held_cents: a.held_cents ?? 0 })
  }
  return run(ctx, 'funding_start', { p_payers: payers, p_adopt: adopt })
}
const heldOk = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2_000_000_000)

export async function savePayer(ctx: FundingCtx, input: Record<string, unknown>): Promise<FundingResult> {
  const payerId = input.payer_id == null ? null : id(input.payer_id)
  if (input.payer_id != null && !payerId) return fail(404, 'Payer not found')
  const r = payerFields(input, !payerId)
  if (!('fields' in r)) return r
  return run(ctx, 'funding_save_payer', { p_payer: payerId, p_version: version(input.version), p_fields: r.fields, p_key: payerId ? null : key(ctx, input.key) })
}

export async function removePayer(ctx: FundingCtx, input: { payer_id?: unknown }): Promise<FundingResult> {
  const payerId = id(input.payer_id)
  return payerId ? run(ctx, 'funding_remove_payer', { p_payer: payerId }) : fail(404, 'Payer not found')
}

export async function addLines(ctx: FundingCtx, input: { lines?: unknown; key?: unknown }): Promise<FundingResult> {
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 40) return fail(400, 'Add at least one line')
  const lines: Record<string, unknown>[] = []
  for (const l of input.lines as Array<Record<string, unknown>>) {
    const label = text(l?.label, 120)
    const amount = centsOf(l?.amount_cents)
    if (!label) return fail(400, 'Give the line a name')
    if (!amount) return fail(400, 'Enter an amount above zero')
    if (!id(l?.payer_id)) return fail(400, 'Pick who pays')
    if (!isLineKind(l?.kind)) return fail(400, 'Pick what kind of payment this is')
    if (l?.change_order_id != null && !id(l.change_order_id)) return fail(404, 'Change order not found')
    lines.push({ payer_id: l.payer_id, kind: l.kind, label, amount_cents: amount, stage_key: text(l?.stage_key, 40), change_order_id: l?.change_order_id ?? null })
  }
  return run(ctx, 'funding_add_lines', { p_lines: lines, p_key: key(ctx, input.key), p_first_for_co: false })
}

export async function editLine(ctx: FundingCtx, input: Record<string, unknown>): Promise<FundingResult> {
  const lineId = id(input.line_id)
  if (!lineId) return fail(404, 'Line not found')
  const f: Record<string, unknown> = {}
  if (has(input, 'label')) { const v = text(input.label, 120); if (!v) return fail(400, 'Give the line a name'); f.label = v }
  if (has(input, 'amount_cents')) { const v = centsOf(input.amount_cents); if (!v) return fail(400, 'Enter an amount above zero'); f.amount_cents = v }
  if (has(input, 'payer_id')) { const v = id(input.payer_id); if (!v) return fail(400, 'Pick who pays'); f.payer_id = v }
  if (has(input, 'stage_key')) f.stage_key = text(input.stage_key, 40)
  if (has(input, 'kind')) { if (!isLineKind(input.kind) && input.kind !== 'release') return fail(400, 'Pick what kind of payment this is'); f.kind = input.kind }
  return run(ctx, 'funding_edit_line', { p_line: lineId, p_version: version(input.version), p_fields: f })
}

export async function removeLine(ctx: FundingCtx, input: { line_id?: unknown; version?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  return lineId ? run(ctx, 'funding_remove_line', { p_line: lineId, p_version: version(input.version) }) : fail(404, 'Line not found')
}

/** A date a person types for "asked" or "approved": a real day, not after today on the company's clock. */
async function pastDay(ctx: FundingCtx, v: unknown): Promise<{ day: string } | Fail> {
  const { orgTodayYmd } = await import('@/lib/project-tools/org-today')
  const today = await orgTodayYmd(ctx.admin, ctx.orgId)
  if (v == null || v === '') return { day: today }
  const day = dayOf(v)
  if (!day) return fail(400, 'Pick a date')
  return day > today ? fail(400, 'That date has not come yet') : { day }
}

export async function askForLine(ctx: FundingCtx, input: { line_id?: unknown; version?: unknown; on?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  if (!lineId) return fail(404, 'Line not found')
  const d = await pastDay(ctx, input.on)
  return 'day' in d ? run(ctx, 'funding_ask', { p_line: lineId, p_version: version(input.version), p_on: d.day }) : d
}

export async function pullBackLine(ctx: FundingCtx, input: { line_id?: unknown; version?: unknown; reason?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  return lineId ? run(ctx, 'funding_pull_back', { p_line: lineId, p_version: version(input.version), p_reason: text(input.reason, 300) }) : fail(404, 'Line not found')
}

/** The bank's answer: makes the invoice for what was approved less what is held; the rest becomes its own line. */
export async function approveLine(ctx: FundingCtx, input: { line_id?: unknown; version?: unknown; approved_cents?: unknown; held_cents?: unknown; on?: unknown; rest_payer_id?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  if (!lineId) return fail(404, 'Line not found')
  const approved = centsOf(input.approved_cents)
  if (!approved) return fail(400, 'Enter what the bank approved. If it said no, pull the line back.')
  if (!heldOk(input.held_cents)) return fail(400, 'Check the amount held')
  if (input.rest_payer_id != null && !id(input.rest_payer_id)) return fail(400, 'Pick who pays the rest')
  const d = await pastDay(ctx, input.on)
  if (!('day' in d)) return d
  return runBilling(ctx, 'funding_approve', { p_line: lineId, p_version: version(input.version), p_approved: approved, p_held: input.held_cents ?? null, p_on: d.day, p_rest_payer: input.rest_payer_id ?? null })
}

export async function billLine(ctx: FundingCtx, input: { line_id?: unknown; version?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  return lineId ? runBilling(ctx, 'funding_bill', { p_line: lineId, p_version: version(input.version) }) : fail(404, 'Line not found')
}

export async function releaseHeld(ctx: FundingCtx, input: { payer_id?: unknown; amount_cents?: unknown; label?: unknown; key?: unknown }): Promise<FundingResult> {
  const payerId = id(input.payer_id)
  const amount = centsOf(input.amount_cents)
  if (!payerId) return fail(404, 'Payer not found')
  if (!amount) return fail(400, 'Enter an amount above zero')
  return run(ctx, 'funding_release_held', { p_payer: payerId, p_amount: amount, p_label: text(input.label, 120), p_key: key(ctx, input.key) })
}

export async function adoptInvoice(ctx: FundingCtx, input: { invoice_id?: unknown; payer_id?: unknown; kind?: unknown; label?: unknown; held_cents?: unknown }): Promise<FundingResult> {
  const invoiceId = id(input.invoice_id)
  const payerId = id(input.payer_id)
  const label = text(input.label, 120)
  if (!invoiceId) return fail(404, 'Invoice not found')
  if (!payerId) return fail(400, 'Pick who pays')
  if (!label || !isLineKind(input.kind)) return fail(400, 'Give the line a name')
  if (!heldOk(input.held_cents)) return fail(400, 'Check the amount held')
  return run(ctx, 'funding_adopt_invoice', { p_invoice: invoiceId, p_payer: payerId, p_kind: input.kind, p_label: label, p_held: input.held_cents ?? 0 })
}

export async function markShort(ctx: FundingCtx, input: { line_id?: unknown; payer_id?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  if (!lineId) return fail(404, 'Line not found')
  if (input.payer_id != null && !id(input.payer_id)) return fail(404, 'Payer not found')
  return run(ctx, 'funding_mark_short', { p_line: lineId, p_payer: input.payer_id ?? null })
}

export async function matchInvoice(ctx: FundingCtx, input: { line_id?: unknown; version?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  return lineId ? run(ctx, 'funding_match_invoice', { p_line: lineId, p_version: version(input.version) }) : fail(404, 'Line not found')
}

/**
 * "$25,000 is already on this job. Use it for this invoice?" A person said yes to exactly `cents`. The line's invoice is issued (not
 * emailed) if it was a draft, then takes the money through the ONE apply, never more than it bills. What it cannot take stays on
 * the job. Safe to tap again: a payment already on the invoice is skipped, so a retry only finishes.
 */
export async function applyJobMoney(ctx: FundingCtx, input: { line_id?: unknown; cents?: unknown }): Promise<FundingResult> {
  const lineId = id(input.line_id)
  if (!lineId) return fail(404, 'Line not found')
  const db = orgDb(ctx.admin, ctx.orgId)
  const [{ data, error }, { data: job, error: jobError }, line, payers] = await Promise.all([
    db.from('job_invoices').select('id, status, invoice_number, funding_line_id').eq('job_id', ctx.jobId).eq('funding_line_id', lineId).neq('status', 'void').maybeSingle(),
    db.from('production_jobs').select('status').eq('id', ctx.jobId).maybeSingle(),
    db.from('job_funding_lines').select('payer_id, short_payer_id').eq('id', lineId).eq('job_id', ctx.jobId).maybeSingle(),
    db.from('job_funding_payers').select('id, kind, pays').eq('job_id', ctx.jobId),
  ])
  if (error || jobError || line.error || payers.error) return fail(500, 'Could not read the invoice. Nothing was saved. Try again.')
  if ((job as { status?: string } | null)?.status === 'cancelled') return fail(409, WORDS.job_cancelled[1], 'job_cancelled')
  const inv = data as { id: string; status: string; invoice_number: string } | null
  if (!inv) return fail(409, WORDS.not_billed[1], 'not_billed')
  if (inv.status === 'paid') return { ok: true, duplicate: true, lineId, invoiceId: inv.id }
  // Only money from whoever owes this line: the buyer's deposit never pays the bank's draw.
  const owes = line.data as { payer_id: string; short_payer_id: string | null } | null
  const payer = ((payers.data ?? []) as Array<{ id: string; kind: string; pays: string }>).find((p) => p.id === (owes?.short_payer_id ?? owes?.payer_id))
  if (!payer) return fail(404, WORDS.line_not_found[1], 'line_not_found')
  const free = (await unusedPayments(ctx.admin, ctx.jobId)).filter((p) => p.payer === paymentPayerOf(payer))
  const have = free.reduce((t, p) => t + p.left, 0)
  if (have <= 0 || have !== input.cents) {
    // The other tap finished between the two reads above: the same answer, not a failure.
    const { data: now } = await db.from('job_invoices').select('status').eq('id', inv.id).maybeSingle()
    if ((now as { status?: string } | null)?.status === 'paid') return { ok: true, duplicate: true, lineId, invoiceId: inv.id }
    return fail(409, 'The money on this job just changed. Nothing was saved. Look again.', 'money_changed')
  }
  if (inv.status === 'draft') {
    try {
      await finalizeAndSendInvoice(ctx.admin, inv.id, null)
    } catch (e) {
      // A second tap: the first one issued it. Anything else (voided, sent to nobody) stops here.
      const { data: now } = await db.from('job_invoices').select('status').eq('id', inv.id).maybeSingle()
      const status = (now as { status?: string } | null)?.status
      if (status === 'paid') return { ok: true, duplicate: true, lineId, invoiceId: inv.id }
      if (status !== 'sent' && status !== 'partially_paid') {
        console.error('[funding plan] not issued', inv.id, (e as Error).message)
        return fail(409, 'This invoice just changed. Nothing was saved. Look again.')
      }
    }
  }
  let applied = 0
  for (const p of free) applied += await applyJobPaymentToOpenInvoices(ctx.admin, ctx.orgId, ctx.jobId, p, ctx.userId, [inv.id])
  if (applied <= 0) {
    // The other tap put it on: the same answer, not a failure.
    const { data: now } = await db.from('job_invoices').select('status').eq('id', inv.id).maybeSingle()
    if (['paid', 'partially_paid'].includes(String((now as { status?: string } | null)?.status))) return { ok: true, duplicate: true, lineId, invoiceId: inv.id }
    return fail(409, 'The invoice is ready, but the money could not be put on it. Tap Record payment and use the money already on the job.')
  }
  await recordJobChanges(ctx.admin, ctx.orgId, ctx.jobId, ctx.userId, 'billing', [{ field: 'funding_plan', label: `Funding: invoice ${inv.invoice_number}`, old: null, new: `${formatCurrency(applied)} already on the job was put on it` }])
  return { ok: true, lineId, invoiceId: inv.id }
}

export async function lowerHeld(ctx: FundingCtx, input: { payer_id?: unknown; amount_cents?: unknown; over_cents?: unknown }): Promise<FundingResult> {
  const payerId = id(input.payer_id)
  const amount = centsOf(input.amount_cents)
  const over = centsOf(input.over_cents)
  if (!payerId) return fail(404, 'Payer not found')
  if (!over) return fail(409, WORDS.line_changed[1], 'line_changed')
  return amount ? run(ctx, 'funding_lower_held', { p_payer: payerId, p_amount: amount, p_over: over }) : fail(400, 'Enter an amount above zero')
}

/** Every action by name: the job page's route calls these, and so can the AI connector (after a person approves). */
export const FUNDING_ACTIONS = {
  start: startPlan,
  save_payer: savePayer,
  remove_payer: removePayer,
  add_lines: addLines,
  edit_line: editLine,
  remove_line: removeLine,
  ask: askForLine,
  pull_back: pullBackLine,
  approve: approveLine,
  bill: billLine,
  release_held: releaseHeld,
  adopt_invoice: adoptInvoice,
  mark_short: markShort,
  match_invoice: matchInvoice,
  use_job_money: applyJobMoney,
  lower_held: lowerHeld,
} as const
export type FundingAction = keyof typeof FUNDING_ACTIONS
export const isFundingAction = (v: unknown): v is FundingAction => typeof v === 'string' && has(FUNDING_ACTIONS, v)

/** One action, with the gate asked first. */
export async function doFundingAction(admin: SupabaseClient, profile: Profile, jobId: string, action: unknown, input: Record<string, unknown>): Promise<FundingResult> {
  if (!isFundingAction(action)) return fail(400, 'Unknown action')
  const access = await fundingAccess(admin, profile, jobId)
  if (!access.ok) return access
  return (FUNDING_ACTIONS[action] as (c: FundingCtx, i: Record<string, unknown>) => Promise<FundingResult>)(access.ctx, input)
}

/**
 * A change order was signed: its amount goes on the plan under the payer picked on it, once. Nobody picked = nothing is written and
 * the plan asks. Never throws and never blocks the signature: a miss shows as "Not placed" with a button.
 */
export async function placeSignedChangeOrder(admin: SupabaseClient, orgId: string, changeOrderId: string): Promise<void> {
  try {
    if (!(await isOrgFeatureOn(orgId, 'fundingPlan'))) return
    const db = orgDb(admin, orgId)
    const { data, error } = await db.from('job_change_orders').select('id, co_number, job_id, project_id, status, original_amount, updated_total, funding_payer_id').eq('id', changeOrderId).maybeSingle()
    if (error) {
      if (!isMissingColumn(error, 'funding_payer_id')) console.error('[funding plan] change order not read', changeOrderId, error.message)
      return
    }
    const co = data as { co_number: string; job_id: string | null; project_id: string | null; status: string; original_amount: number; updated_total: number; funding_payer_id: string | null } | null
    if (!co?.funding_payer_id || co.status !== 'completed') return
    const amount = Math.round(Number(co.updated_total) * 100) - Math.round(Number(co.original_amount) * 100)
    if (amount <= 0) return
    const { data: payer } = await db.from('job_funding_payers').select('job_id').eq('id', co.funding_payer_id).is('removed_at', null).maybeSingle()
    const jobId = (payer as { job_id: string } | null)?.job_id
    if (!jobId) return
    const { error: addError } = await admin.rpc('funding_add_lines', {
      p_org: orgId, p_job: jobId, p_user: null, p_key: null, p_first_for_co: true,
      p_lines: [{ payer_id: co.funding_payer_id, kind: 'change_order', label: `Change order ${co.co_number}`, amount_cents: amount, change_order_id: changeOrderId }],
    })
    if (addError) console.error('[funding plan] change order not placed', changeOrderId, addError.message)
  } catch (e) {
    console.error('[funding plan] change order not placed', changeOrderId, (e as Error).message)
  }
}

/**
 * Who pays each invoice that bills a line of a funding plan (whoever was marked for the rest, once it was paid short). Invoices off a
 * plan are absent. Off, or before the migration: none, without asking for the new column. A failed read throws.
 */
export async function fundedInvoicePayers(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, PaymentPayer>> {
  const out = new Map<string, PaymentPayer>()
  if (invoiceIds.length === 0 || !(await isOrgFeatureOn(orgId, 'fundingPlan'))) return out
  const db = orgDb(admin, orgId)
  const { data: invs, error } = await db.from('job_invoices').select('id, funding_line_id').in('id', [...invoiceIds]).not('funding_line_id', 'is', null)
  if (isMissingColumn(error, 'funding_line_id')) return out
  if (error) throw new Error(`who pays an invoice: ${error.message}`)
  const links = (invs ?? []) as Array<{ id: string; funding_line_id: string }>
  if (links.length === 0) return out
  const { data: lines, error: lineError } = await db.from('job_funding_lines').select('id, payer_id, short_payer_id').in('id', links.map((l) => l.funding_line_id))
  if (lineError) throw new Error(`who pays an invoice: ${lineError.message}`)
  const payerOf = new Map(((lines ?? []) as Array<{ id: string; payer_id: string; short_payer_id: string | null }>).map((l) => [l.id, l.short_payer_id ?? l.payer_id]))
  const { data: payers, error: payerError } = await db.from('job_funding_payers').select('id, kind, pays').in('id', Array.from(new Set(payerOf.values())))
  if (payerError) throw new Error(`who pays an invoice: ${payerError.message}`)
  const word = new Map(((payers ?? []) as Array<{ id: string; kind: string; pays: string }>).map((p) => [p.id, paymentPayerOf(p)]))
  for (const l of links) { const w = word.get(payerOf.get(l.funding_line_id) ?? ''); if (w) out.set(l.id, w) }
  return out
}
