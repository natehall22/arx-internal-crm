/**
 * Entering one supplier bill on one job, with or without a purchase order (Supplier bills page). Server only. Rules: lib/bill-entry.ts.
 *
 * It asks before it saves: already entered? is there a cost on the job this bill is for? over its order? Then one database function
 * (`enter_vendor_bill`, migration 202612290520) saves the bill and its cost together, or ties the bill to the cost that was there; it checks
 * everything again under its locks, so two people at once never count a cost twice. The cost's row comes from THE cost writer (`costLineRow`).
 * QuickBooks hears of it the way it hears of every bill (`bill.recorded`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { alreadyOnJob, type BillsGoTo, type EnteredBill, type EntryAsk, type EntrySupplier } from '@/lib/bill-entry'
import { loadBillsGoTo } from '@/lib/bills-go-to'
import { recordScopeOf } from '@/lib/category-scope'
import { cleanQuery, runSearch } from '@/lib/global-search'
import { enqueueRecordEvent } from '@/lib/integrations'
import { costLineRow, isDealerFeeCostLine, loadJobCostLedger, normalizeJobCostType, resolveVendorId } from '@/lib/job-cost-ledger'
import { ownScopeOfProfile } from '@/lib/closer-scope'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { billCostDescription, centsToDollars, checkBillAgainstPo, dollarsToCents, isUuid } from '@/lib/purchase-orders'
import { listPurchaseOrders, refreshPoStatus, type PurchaseOrder } from '@/lib/purchase-orders-db'
import { addDaysYmd, isYmd } from '@/lib/service-plans'
import { isMissingFunctionNamed } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'
import { billsAccess, billsDoor, type BillsProfile } from '@/lib/trade-bills-db'
import { billsPageReady, newBillExtras } from '@/lib/trade-bills-ready'
import type { User } from '@/lib/types/database'

type Row = Record<string, unknown>
type Fail = { ok: false; status: number; error: string; /** What the form asks next; the same bill is sent again with the answer. */ ask?: EntryAsk }
const fail = (status: number, error: string, more: Partial<Fail> = {}): Fail => ({ ok: false, status, error, ...more })
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const cents = (v: unknown): number => Math.round((Number(v) || 0) * 100)
const NOT_READY = 'Supplier bills are not ready yet (database update pending).'
const AGAIN = 'That did not save. Try again.'

/** The door of the page's own actions: may see bills, may change them, and the database update has run. */
async function mayEnter(admin: SupabaseClient, profile: BillsProfile): Promise<{ ok: true } | Fail> {
  const door = await billsDoor(admin, profile)
  if (!door.ok) return door
  if (!door.canEdit) return fail(403, 'Forbidden')
  return (await billsPageReady(admin, profile.org_id)) ? { ok: true } : fail(503, NOT_READY)
}

/* ---- What the form needs ----------------------------------------------------------------------------------------------------------- */

export type JobPick = { id: string; number: string | null; customer: string | null; address: string | null; cancelled: boolean }
export type EntryForm = { today: string; suppliers: EntrySupplier[]; goesTo: BillsGoTo; job: JobPick | null }

export async function loadEntryForm(admin: SupabaseClient, profile: BillsProfile, jobId: string | null): Promise<{ ok: true; form: EntryForm } | Fail> {
  const may = await mayEnter(admin, profile)
  if (!may.ok) return may
  const orgId = profile.org_id
  const [today, goesTo, rows, job] = await Promise.all([
    orgTodayYmd(admin, orgId),
    loadBillsGoTo(admin, orgId),
    fetchSupabaseAllPages<Row>((from, to) => orgDb(admin, orgId).from('vendors').select('id, name, vendor_type, bill_due_days, bill_due_day').eq('active', true).is('deleted_at', null).order('name').order('id').range(from, to)),
    jobId ? billsAccess(admin, profile, jobId).then(async (a) => (a.ok ? (await jobPicks(admin, orgId, [jobId]))[0] ?? null : null)) : null,
  ])
  const suppliers = rows.map((r): EntrySupplier => ({
    id: String(r.id), name: String(r.name ?? 'Supplier'), type: r.vendor_type === 'sub' ? 'sub' : r.vendor_type === 'both' ? 'both' : 'supplier',
    terms: { days: r.bill_due_days === null ? null : Number(r.bill_due_days), day: r.bill_due_day === null ? null : Number(r.bill_due_day) },
  }))
  return { ok: true, form: { today, suppliers, goesTo, job } }
}

async function jobPicks(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<JobPick[]> {
  const rows = await selectIn<Row>(ids, (chunk) => orgDb(admin, orgId).from('production_jobs').select('id, job_number, address_text, status, customer:customers(name)').in('id', chunk))
  const by = new Map(rows.map((r) => [String(r.id), r]))
  return ids.flatMap((id) => {
    const r = by.get(id)
    const c = r && ((Array.isArray(r.customer) ? r.customer[0] : r.customer) as { name?: string } | null)
    return r ? [{ id, number: str(r.job_number), customer: str(c?.name), address: str(r.address_text), cancelled: r.status === 'cancelled' }] : []
  })
}

/** Jobs by customer, address or number: the app's one search, jobs only, inside this person's work categories. */
export async function searchBillJobs(admin: SupabaseClient, profile: BillsProfile, typed: unknown): Promise<{ ok: true; jobs: JobPick[] } | Fail> {
  const may = await mayEnter(admin, profile)
  if (!may.ok) return may
  const q = cleanQuery(typed)
  if (!q) return { ok: true, jobs: [] }
  const hits = await runSearch(admin, profile.org_id, q, [{ kinds: ['job'], owner: null }], 8, undefined, recordScopeOf(profile as User), undefined, ownScopeOfProfile(profile as User))
  return { ok: true, jobs: await jobPicks(admin, profile.org_id, hits.filter((h) => h.kind === 'job').map((h) => h.id)) }
}

/** { vendor_id, days | day | neither }: when this supplier's bills are due. It only fills in a due date. */
export async function saveTerms(admin: SupabaseClient, profile: BillsProfile, i: Row): Promise<{ ok: true } | Fail> {
  const may = await mayEnter(admin, profile)
  if (!may.ok) return may
  const whole = (v: unknown, min: number, max: number) => (v === null || v === undefined || v === '' ? null : /^\d{1,3}$/.test(String(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : NaN)
  const [days, day] = [whole(i.days, 0, 365), whole(i.day, 1, 31)]
  if (Number.isNaN(days)) return fail(400, 'Enter a number of days from 0 to 365.')
  if (Number.isNaN(day)) return fail(400, 'Enter a day of the month from 1 to 31.')
  if (days !== null && day !== null) return fail(400, 'Pick one: days after the bill, or a day of the next month.')
  if (!isUuid(i.vendor_id)) return fail(404, 'Supplier not found.')
  const { error } = await admin.rpc('set_vendor_bill_terms', { p_org: profile.org_id, p_user: profile.id, p_vendor: i.vendor_id, p_days: days, p_day: day })
  if (!error) return { ok: true }
  if (/supplier_gone/.test(error.message)) return fail(404, 'Supplier not found.')
  console.error('[supplier bills] terms', error.message)
  return fail(503, AGAIN)
}

/* ---- Entering one ------------------------------------------------------------------------------------------------------------------ */

/** The order this bill goes on: one sent to this supplier for this job, the one still waiting for its bill first. */
const orderFor = (orders: readonly PurchaseOrder[], vendorId: string): PurchaseOrder | null => {
  const sent = orders.filter((o) => o.kind === 'general' && o.vendorId === vendorId && o.status !== 'draft' && o.status !== 'cancelled')
  return sent.find((o) => o.status !== 'billed') ?? sent[0] ?? null
}

const SAID: Record<string, [number, string]> = {
  bill_taken_off: [409, 'This bill was saved and then voided. Close this and start a new one.'],
  bill_differs: [409, 'This form already saved a bill with other details. Close it and look at that bill.'],
  supplier_gone: [409, 'That supplier is no longer on your list. Pick another.'],
  job_gone: [409, 'That job is no longer there. Pick another.'],
  order_changed: [409, 'Someone changed this supplier’s order just now. Save again.'],
  cost_gone: [409, 'That cost is no longer on the job. Save again.'],
  cost_taken: [409, 'Someone just matched another bill to that cost. Save again.'],
  cost_changed: [409, 'Someone just changed that cost. Save again.'],
}

export type Entered = { ok: true; /** True = nothing left to ask; not saved (a check before the file is sent). */ checked?: true; billId?: string; costLineId?: string | null; jobId?: string; again?: boolean; goesTo?: BillsGoTo }

/**
 * { key, vendor_id | vendor_name, bill_number?, bill_date, due_date?, amount, job_id, cost_type, check_only?,
 *   tie? + tie_cents? (yes, this is the bill for that cost; part = only part of it), not? (costs and bills the person said it is not), over_billed_cents? (yes, over the order) }
 */
export async function enterBill(admin: SupabaseClient, profile: BillsProfile, i: Row, /** It is looking a second time. */ looked = false): Promise<Entered | Fail> {
  const may = await mayEnter(admin, profile)
  if (!may.ok) return may
  const orgId = profile.org_id
  const db = orgDb(admin, orgId)

  if (typeof i.key !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(i.key)) return fail(400, 'Close this and open it again.')
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '').slice(0, max) || null
  const newName = i.vendor_id ? null : text(i.vendor_name, 120)
  if (!isUuid(i.vendor_id) && !newName) return fail(400, 'Pick the supplier.')
  const number = text(i.bill_number, 60)
  const amountCents = dollarsToCents(i.amount)
  if (amountCents === null || amountCents <= 0) return fail(400, 'Enter the total on the bill (more than $0).')
  if (!isYmd(i.bill_date) || i.bill_date < '2000-01-01') return fail(400, 'Pick the date on the bill.')
  if (i.bill_date > addDaysYmd(await orgTodayYmd(admin, orgId), 60)) return fail(400, 'That bill date is far in the future. Check it.')
  const due = i.due_date || null
  if (due && (!isYmd(due) || due > '2100-12-31')) return fail(400, 'Pick a real due date.')
  if (due && (due as string) < i.bill_date) return fail(400, 'The due date is before the bill date. Check both.')
  if (!isUuid(i.job_id)) return fail(400, 'Pick the job.')
  const jobId = i.job_id
  const job = await billsAccess(admin, profile, jobId)
  if (!job.ok) return job

  let vendor: { id: string | null; name: string } = { id: null, name: newName ?? '' }
  if (isUuid(i.vendor_id)) {
    const { data, error } = await db.from('vendors').select('id, name').eq('id', i.vendor_id).is('deleted_at', null).maybeSingle()
    if (error) return fail(503, AGAIN)
    if (!data) return fail(...SAID.supplier_gone)
    vendor = data as { id: string; name: string }
  }

  const costType = normalizeJobCostType(i.cost_type, 'material')
  const part = i.part === true
  const tie = isUuid(i.tie) ? i.tie : null
  const not = (Array.isArray(i.not) ? i.not : []).filter(isUuid).slice(0, 200)
  /** Exactly what is on the form. The same form again must say the same, or it is not "saved". */
  const enteredAs = { supplier: vendor.id ?? vendor.name.toLowerCase(), number, date: i.bill_date, due, cents: amountCents, job: jobId, kind: costType }

  // The same form again (a double tap, a lost answer): the bill it saved, before any question, and never a second one.
  const prior = await db.from('purchase_order_bills').select('id, status, cost_line_id, supplier_order_id, entered_as, tied_cost').eq('client_key', i.key).limit(1)
  if (prior.error) return fail(503, AGAIN)
  const was = ((prior.data ?? []) as Row[])[0]
  if (was) {
    if (was.status !== 'active') return fail(...SAID.bill_taken_off)
    const before = (was.entered_as ?? {}) as Row
    if (Object.entries(enteredAs).some(([k, v]) => (before[k] ?? null) !== v)) return fail(...SAID.bill_differs)
    // Another answer to "is it for that cost?" is another bill. No answer at all (the form was not asked again) stands by the one it was saved with.
    const tied = was.tied_cost as Row | null
    if (tie ? tied?.line_id !== tie || !!tied.part !== part : !!tied && not.includes(String(tied.line_id))) return fail(...SAID.bill_differs)
    return finish(admin, orgId, jobId, { id: String(was.id), cost_line_id: str(was.cost_line_id), order_id: str(was.supplier_order_id), again: true })
  }

  const [orders, zone] = await Promise.all([listPurchaseOrders(admin, orgId, { jobId }, { showMoney: true }), loadOrgTimeZone(admin, orgId)])
  const po = vendor.id ? orderFor(orders, vendor.id) : null
  if (number && vendor.id) {
    const same = await admin.rpc('find_vendor_bill', { p_org: orgId, p_vendor: vendor.id, p_number: number, p_not: not })
    if (same.error) return fail(503, AGAIN)
    const hit = ((same.data ?? []) as Array<{ id: string; exact: boolean }>)[0]
    if (hit) return entered(admin, profile, hit.id, hit.exact)
  }
  const [ledger, bills] = await Promise.all([
    loadJobCostLedger(admin, orgId, [jobId]),
    fetchSupabaseAllPages<Row>((from, to) => db.from('purchase_order_bills').select('id, vendor_id, bill_number, amount, is_credit, bill_date, cost_line_id, supplier_order_id').eq('job_id', jobId).eq('status', 'active').order('id').range(from, to)),
  ])
  const choices = alreadyOnJob(
    { vendorId: vendor.id, vendorName: vendor.name, billNumber: number, amountCents },
    (ledger.get(jobId)?.lines ?? []).filter((l) => !isDealerFeeCostLine(l)).map((l) => ({ id: l.id, description: l.description, amountCents: cents(l.amount), vendorId: l.vendor_id, vendorName: l.vendor_name, source: l.source, approved: l.approved, day: l.created_at ? ymdInZone(new Date(l.created_at), zone) : null })),
    bills.map((b) => ({ id: String(b.id), vendorId: String(b.vendor_id), vendorName: vendor.name, billNumber: str(b.bill_number), amountCents: cents(b.amount), isCredit: b.is_credit === true, billDate: str(b.bill_date), costLineId: str(b.cost_line_id), order: orders.find((o) => o.id === b.supplier_order_id)?.poNumber ?? null }))
  )
  if (tie) {
    const cost = choices.find((c) => c.kind === 'cost' && c.id === tie)
    if (!cost) return fail(...SAID.cost_gone)
    if (cost.amountCents !== i.tie_cents) return fail(...SAID.cost_changed)
    if (part && amountCents >= cost.amountCents) return fail(400, 'This bill is not less than that cost, so it is the whole of it.')
    if (cost.approved && cost.amountCents !== amountCents) return fail(409, 'Payroll already approved this cost.', { ask: { kind: 'approved', costCents: cost.amountCents } })
  } else {
    const no = new Set(not)
    const left = choices.filter((c) => !no.has(c.id))
    if (left.length) return fail(409, 'Is this the bill for it?', { ask: { kind: 'cost', choices } })
  }
  if (po) {
    const over = checkBillAgainstPo(po.totalCents, po.billedCents, amountCents)
    if (over.message && i.over_billed_cents !== po.billedCents) return fail(409, over.message, { ask: { kind: 'over', message: over.message, billedCents: po.billedCents } })
  }

  const extras = await newBillExtras(admin, orgId, { dueDate: due }, po?.lines ?? [])
  if (!extras.ok) return fail(400, extras.message)
  if (i.check_only === true) return { ok: true, checked: true }

  if (!vendor.id) {
    // A name already on the list (any capitals) is that supplier, never a second one; a new one is made here, the way typed costs make them.
    vendor = { id: await resolveVendorId(admin, orgId, vendor.name, profile.id), name: vendor.name }
    if (!vendor.id) return fail(400, 'Pick the supplier.')
  }
  const costCode = extras.extra?.cost_code ?? null
  const amount = centsToDollars(amountCents)
  const cost = await costLineRow(admin, { orgId, jobId, userId: profile.id, description: billCostDescription(po?.poNumber ?? null, vendor.name, number), amount, costType, vendorId: vendor.id, source: 'vendor_bill', incurredOn: i.bill_date, costCode })
  const { data, error } = await admin.rpc('enter_vendor_bill', {
    p_org: orgId, p_user: profile.id, p_key: i.key,
    p_bill: { vendor_id: vendor.id, job_id: jobId, supplier_order_id: po?.id ?? null, bill_number: number, bill_date: i.bill_date, due_date: due, amount, cost_type: costType, cost_code: costCode, entered_as: enteredAs },
    p_cost: cost, p_tie: tie, p_tie_amount: tie ? centsToDollars(Number(i.tie_cents) || 0) : null, p_part: part, p_not: not, p_po_billed: po ? centsToDollars(po.billedCents) : null,
  })
  if (error) {
    if (isMissingFunctionNamed(error, 'enter_vendor_bill')) return fail(503, NOT_READY)
    const detail = (error as { details?: string }).details ?? ''
    // Somebody saved a bill like it in the meantime: look again, which asks about it. Once: what still stands in the way is said, never a loop.
    if (/look_again/.test(error.message) || error.code === '23505') return looked ? fail(409, 'A bill like this one was just saved. Look at the list, then save again.') : enterBill(admin, profile, i, true)
    if (/cost_approved/.test(error.message)) return fail(409, 'Payroll already approved this cost.', { ask: { kind: 'approved', costCents: cents(detail) } })
    const key = Object.keys(SAID).find((k) => error.message.includes(k))
    if (key) return fail(...SAID[key])
    console.error('[supplier bills] enter', error.code, error.message)
    return fail(503, AGAIN)
  }
  // The first try of this very form got in while this one was on its way: checked above like any other repeat, its answers too.
  if ((data as Saved).again) return enterBill(admin, profile, i, true)
  return finish(admin, orgId, jobId, data as Saved)
}

type Saved = { id: string; cost_line_id: string | null; order_id: string | null; again: boolean }
/** After the save. Both steps are safe to repeat, so a retry also finishes what a lost first try may have left. */
async function finish(admin: SupabaseClient, orgId: string, jobId: string, saved: Saved): Promise<Entered> {
  await enqueueRecordEvent(admin, orgId, { eventType: 'bill.recorded', table: 'purchase_order_bills', id: saved.id })
  if (saved.order_id) await refreshPoStatus(admin, orgId, saved.order_id).catch((e) => console.error('[supplier bills] order status', saved.order_id, e))
  return { ok: true, billId: saved.id, costLineId: saved.cost_line_id, jobId, again: saved.again }
}

/** "Already entered" (or nearly the same number): which bill, and whether this person may open it. */
async function entered(admin: SupabaseClient, profile: BillsProfile, billId: string, exact: boolean): Promise<Fail> {
  const said = exact ? 'This bill is already entered.' : 'A bill with nearly the same number is already entered.'
  const ask = (bill: EnteredBill): EntryAsk => (exact ? { kind: 'entered', bill } : { kind: 'near', bill, notId: billId })
  const access = await billsAccess(admin, profile, { billId })
  if (!access.ok) return fail(409, said, { ask: ask({ id: null, number: null, amountCents: 0, dueDate: null, job: null, credit: false }) })
  const { data, error } = await orgDb(admin, profile.org_id).from('purchase_order_bills').select('bill_number, amount, due_date, is_credit').eq('id', billId).maybeSingle()
  if (error) return fail(503, AGAIN)
  const b = (data ?? {}) as Row
  const job = access.ctx.jobId ? (await jobPicks(admin, profile.org_id, [access.ctx.jobId]))[0] : null
  return fail(409, said, { ask: ask({ id: billId, number: str(b.bill_number), amountCents: cents(b.amount), dueDate: str(b.due_date), job: job ? [job.number, job.customer].filter(Boolean).join(', ') : null, credit: b.is_credit === true }) })
}
