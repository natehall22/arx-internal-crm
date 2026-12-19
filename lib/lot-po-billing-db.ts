/**
 * Billing work on another lot's PO — database side (server only; rules in lib/lot-po-billing.ts). Everything company-scoped through
 * orgDb. ONE writer (`billInvoiceToLot`) for `job_invoices.billed_to_job_id`; readers `loadBillToLotOptions` (the picker) and
 * `loadCrossLotLinks` (the lines on both lots' job pages). Before migration 202612190040 every reader answers "not ready" and the
 * screens hide the picker and the lines; nothing crashes.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { UNLIMITED_SCOPE, filterJobsToScope, type CategoryScope } from '@/lib/category-scope'
import { normalizeCustomerPo } from '@/lib/invoice-batch'
import { copyCustomerPo } from '@/lib/invoices'
import { recordJobChanges } from '@/lib/job-changes'
import { loadLotBudgetsSafe } from '@/lib/lot-budget-db'
import { loadPoRequiredBuilders } from '@/lib/lot-jobs'
import { BILL_TO_LOT_NOT_READY, NOT_A_LOT, ONLY_DRAFT, OTHER_BUILDER, TARGET_NEEDS_PO, sortBillToLotOptions, type BillToLotOption, type CrossLotLink } from '@/lib/lot-po-billing'
import { lotLabel } from '@/lib/properties'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type Err = { code?: string; message?: string }
type Fail = { ok: false; status: number; error: string }
const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])
const CHUNK = 100
const MAX_CANDIDATES = 1500

type InvoiceRow = { id: string; job_id: string | null; customer_id: string | null; property_id: string | null; status: string; customer_po: string | null; billed_to_job_id: string | null; invoice_number: string | null; total_cents: number | null; tax_cents: number | null }
type JobRow = { id: string; customer_id: string | null; property_id: string | null; customer_po: string | null; status: string | null; cancelled_at: string | null; job_number: string | null }
type PropRow = { id: string; community: string | null; lot: string | null; address_text: string | null }

const INVOICE_COLS = 'id, job_id, customer_id, property_id, status, customer_po, billed_to_job_id, invoice_number, total_cents, tax_cents'
const JOB_COLS = 'id, customer_id, property_id, customer_po, status, cancelled_at, job_number'
const isLive = (j: Pick<JobRow, 'status' | 'cancelled_at'>) => !j.cancelled_at && j.status !== 'cancelled'

async function readInvoice(admin: SupabaseClient, orgId: string, invoiceId: string): Promise<{ ok: true; inv: InvoiceRow } | Fail> {
  const { data, error } = await orgDb(admin, orgId).from('job_invoices').select(INVOICE_COLS).eq('id', invoiceId).maybeSingle()
  if (error) return isMissingColumn(error as Err, 'billed_to_job_id') ? { ok: false, status: 409, error: BILL_TO_LOT_NOT_READY } : { ok: false, status: 500, error: 'Could not read the invoice' }
  if (!data) return { ok: false, status: 404, error: 'Invoice not found' }
  return { ok: true, inv: data as InvoiceRow }
}

async function readProps(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, PropRow>> {
  const out = new Map<string, PropRow>()
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const { data } = await orgDb(admin, orgId).from('properties').select('id, community, lot, address_text').in('id', uniq.slice(i, i + CHUNK))
    for (const p of asRows<PropRow>(data)) out.set(p.id, p)
  }
  return out
}

const onLot = (p: PropRow | undefined) => !!(p?.community ?? '').trim()
const labelOf = (p: PropRow | undefined) => lotLabel(p) ?? p?.address_text ?? 'another lot'

/** The builder (customer) an invoice bills: its job's customer, else the stand-alone invoice's own customer. */
async function builderOf(admin: SupabaseClient, orgId: string, inv: InvoiceRow): Promise<{ customerId: string | null; ownJob: JobRow | null }> {
  if (!inv.job_id) return { customerId: inv.customer_id, ownJob: null }
  const { data } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).eq('id', inv.job_id).maybeSingle()
  const job = (data as JobRow | null) ?? null
  return { customerId: job?.customer_id ?? null, ownJob: job }
}

/**
 * The lot where the invoice's real work happened, for its history row: its own job, else (a stand-alone visit invoice) this builder's
 * live job on the invoice's property. null when there is none (the target lot still gets its row).
 */
async function sourceLotJob(admin: SupabaseClient, orgId: string, inv: InvoiceRow, customerId: string, ownJob: JobRow | null): Promise<JobRow | null> {
  if (ownJob) return ownJob
  if (!inv.property_id) return null
  const { data } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).eq('customer_id', customerId).eq('property_id', inv.property_id).limit(5)
  return asRows<JobRow>(data).find(isLive) ?? null
}

/** The PO text written on an invoice: the shared PO rule (trimmed, spaces folded, 60 max); anything invalid = none. */
const cleanPo = (v: string | null | undefined): string | null => {
  const r = normalizeCustomerPo(v ?? null)
  return r.ok ? r.value : null
}

/** Does this builder require a PO to invoice? A read failure counts as YES (the PO rule fails closed). */
async function builderNeedsPo(admin: SupabaseClient, orgId: string, customerId: string): Promise<boolean> {
  try {
    return (await loadPoRequiredBuilders(admin, orgId, [customerId])).has(customerId)
  } catch {
    return true
  }
}

/**
 * THE target check (the writer and the invoice copy both ask it): a live lot job (property in a development) of this company AND this
 * builder, with a PO # when the builder requires one. Loaded through orgDb, so another company's job is "not found".
 */
export async function checkLotTarget(admin: SupabaseClient, orgId: string, customerId: string, targetJobId: string): Promise<{ ok: true; job: JobRow; prop: PropRow | undefined; po: string | null } | Fail> {
  const { data } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).eq('id', targetJobId).maybeSingle()
  const job = (data as JobRow | null) ?? null
  if (!job) return { ok: false, status: 404, error: 'That lot was not found' }
  if (!isLive(job)) return { ok: false, status: 409, error: 'That lot’s job is cancelled' }
  if (job.customer_id !== customerId) return { ok: false, status: 409, error: OTHER_BUILDER }
  const prop = job.property_id ? (await readProps(admin, orgId, [job.property_id])).get(job.property_id) : undefined
  if (!onLot(prop)) return { ok: false, status: 409, error: NOT_A_LOT }
  const po = cleanPo(job.customer_po)
  if (!po && (await builderNeedsPo(admin, orgId, customerId))) return { ok: false, status: 409, error: TARGET_NEEDS_PO }
  return { ok: true, job, prop, po }
}

export type BillToLotView =
  | { available: false }
  | { available: true; draft: boolean; current: { jobId: string; lotLabel: string; po: string | null } | null; invoicePreTaxCents: number; options: BillToLotOption[]; /** The builder requires a PO: lots with none cannot be picked. */ poRequired: boolean }

/**
 * The picker: every live lot job of the SAME builder (any development) except the invoice's own job, with PO # and Left. `available`
 * false when the column is missing, the invoice has no builder, or the builder has no other lot. Callers have checked access.
 */
export async function loadBillToLotOptions(admin: SupabaseClient, orgId: string, invoiceId: string, scope: CategoryScope = UNLIMITED_SCOPE): Promise<BillToLotView> {
  const r = await readInvoice(admin, orgId, invoiceId)
  if (!r.ok) return { available: false }
  const inv = r.inv
  const { customerId, ownJob } = await builderOf(admin, orgId, inv)
  if (!customerId) return { available: false }
  // The invoice's own lot is never a target: its job, and any job on the same property (a visit invoice's lot).
  const ownProperty = ownJob?.property_id ?? inv.property_id ?? null
  const { data, error } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).eq('customer_id', customerId).not('property_id', 'is', null).limit(MAX_CANDIDATES)
  if (error) return { available: false }
  let jobs = asRows<JobRow>(data).filter((j) => isLive(j) && j.id !== inv.job_id && j.property_id !== ownProperty)
  // Category-limited staff see only the lots in their work categories (a failed scope read hides the picker: fail closed).
  try {
    jobs = await filterJobsToScope(admin, orgId, scope, jobs)
  } catch {
    return { available: false }
  }
  const props = await readProps(admin, orgId, jobs.map((j) => j.property_id as string))
  const lots = jobs.filter((j) => onLot(props.get(j.property_id as string)))
  // The current target may be cancelled since; still name it.
  let current: { jobId: string; lotLabel: string; po: string | null } | null = null
  if (inv.billed_to_job_id) {
    const { data: t } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).eq('id', inv.billed_to_job_id).maybeSingle()
    const tj = t as JobRow | null
    if (tj) current = { jobId: tj.id, lotLabel: labelOf((await readProps(admin, orgId, [tj.property_id as string])).get(tj.property_id as string)), po: cleanPo(tj.customer_po) }
  }
  if (lots.length === 0 && !current) return { available: false }
  const budgets = await loadLotBudgetsSafe(admin, orgId, lots.map((j) => j.id))
  const options = sortBillToLotOptions(
    lots.map((j) => {
      const p = props.get(j.property_id as string)
      return { jobId: j.id, jobNumber: j.job_number, lotLabel: labelOf(p), address: p?.address_text ?? '', po: cleanPo(j.customer_po), budget: budgets.ready ? budgets.byJob.get(j.id) ?? null : null }
    })
  )
  const preTax = Math.max(0, Number(inv.total_cents ?? 0) - Math.max(0, Number(inv.tax_cents ?? 0)))
  return { available: true, draft: inv.status === 'draft', current, invoicePreTaxCents: preTax, options, poRequired: await builderNeedsPo(admin, orgId, customerId) }
}

/**
 * THE writer of `job_invoices.billed_to_job_id`. `targetJobId` null (or the invoice's own job) = back on its own PO.
 * Checks, in order: the column exists, the invoice is this company's and a DRAFT (issued invoices never change), the target is this
 * company's live lot job of the SAME builder, not the invoice's own lot, with a PO # when the builder requires one (`checkLotTarget`; PO text
 * through `normalizeCustomerPo`). Sets `customer_po` to the target lot's PO (back: the own job's PO, or the builder's default
 * for a stand-alone invoice). Conditional on status = draft (a send in between wins). History row on both lots. Never refuses on budget.
 * The caller has checked: may make the invoice (job billing) AND the lot money rule (lotMoneyAccess).
 */
export async function billInvoiceToLot(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  a: { invoiceId: string; targetJobId: string | null }
): Promise<{ ok: true; changed: boolean } | Fail> {
  const r = await readInvoice(admin, orgId, a.invoiceId)
  if (!r.ok) return r
  const inv = r.inv
  if (inv.status !== 'draft') return { ok: false, status: 409, error: ONLY_DRAFT }
  const { customerId, ownJob } = await builderOf(admin, orgId, inv)
  if (!customerId) return { ok: false, status: 409, error: 'This invoice has no builder to bill' }
  const db = orgDb(admin, orgId)
  const clearing = !a.targetJobId || a.targetJobId === inv.job_id
  let target: JobRow | null = null
  let targetProp: PropRow | undefined
  let targetPo: string | null = null
  if (!clearing) {
    const t = await checkLotTarget(admin, orgId, customerId, a.targetJobId as string)
    if (!t.ok) return t
    // Its own lot (another job on the same property, e.g. a visit invoice's lot) is not "another lot's PO".
    if (t.job.property_id && t.job.property_id === (ownJob?.property_id ?? inv.property_id)) return { ok: false, status: 409, error: 'That is this invoice’s own lot' }
    target = t.job
    targetProp = t.prop
    targetPo = t.po
  }
  const nextTarget = clearing ? null : (target as JobRow).id
  if ((inv.billed_to_job_id ?? null) === nextTarget) return { ok: true, changed: false }
  const nextPo = clearing ? (ownJob ? cleanPo(ownJob.customer_po) : null) : targetPo
  const { data: done, error } = await db.from('job_invoices').update({ billed_to_job_id: nextTarget, customer_po: nextPo }).eq('id', inv.id).eq('status', 'draft').select('id')
  if (error) {
    if (isMissingColumn(error as Err, 'billed_to_job_id')) return { ok: false, status: 409, error: BILL_TO_LOT_NOT_READY }
    if ((error as Err).code === '23514') return { ok: false, status: 409, error: 'That lot is not in this company' }
    return { ok: false, status: 500, error: 'Could not save' }
  }
  if (asRows(done).length === 0) return { ok: false, status: 409, error: ONLY_DRAFT }
  // A stand-alone invoice going back to its own PO gets the builder's default PO again (the same rule as when it was made).
  if (clearing && !ownJob && inv.customer_id) await copyCustomerPo(admin, orgId, inv.id, inv.customer_id).catch(() => undefined)

  // History on both lots (after the commit: a failed history write warns and carries on, recordJobChanges never throws).
  const number = inv.invoice_number ?? 'Draft invoice'
  const source = await sourceLotJob(admin, orgId, inv, customerId, ownJob).catch(() => null)
  const sourceLabel = source?.property_id ? labelOf((await readProps(admin, orgId, [source.property_id])).get(source.property_id)) : 'another lot'
  let previous: { id: string; label: string } | null = null
  if (inv.billed_to_job_id) {
    const { data: p } = await db.from('production_jobs').select(JOB_COLS).eq('id', inv.billed_to_job_id).maybeSingle()
    const pj = p as JobRow | null
    if (pj) previous = { id: pj.id, label: labelOf((await readProps(admin, orgId, [pj.property_id as string])).get(pj.property_id as string)) }
  }
  const targetText = target ? `${labelOf(targetProp)}${nextPo ? ` (PO ${nextPo})` : ''}` : null
  if (source) await recordJobChanges(admin, orgId, source.id, userId, 'billing', [{ field: 'billed_on_lot_po', label: `${number} billed on`, old: previous ? `${previous.label}’s PO` : 'this lot’s PO', new: targetText ? `${targetText}’s PO` : 'this lot’s PO' }])
  if (target && target.id !== source?.id) await recordJobChanges(admin, orgId, target.id, userId, 'billing', [{ field: 'covers_lot_work', label: `${number} covers work on`, old: null, new: sourceLabel }])
  if (previous && previous.id !== source?.id && previous.id !== target?.id) await recordJobChanges(admin, orgId, previous.id, userId, 'billing', [{ field: 'covers_lot_work', label: `${number} covers work on`, old: sourceLabel, new: null }])
  return { ok: true, changed: true }
}


/**
 * For one lot job: invoices of work done HERE billed on another lot's PO (`out`), and invoices of other lots' work billed on THIS lot's
 * PO (`in`). Void invoices are left out. `ready` false before the migration (the card shows nothing). Never throws.
 */
export async function loadCrossLotLinks(admin: SupabaseClient, orgId: string, jobId: string): Promise<{ ready: boolean; out: CrossLotLink[]; in: CrossLotLink[] }> {
  const none = { ready: false, out: [] as CrossLotLink[], in: [] as CrossLotLink[] }
  try {
    const db = orgDb(admin, orgId)
    const { data: jd } = await db.from('production_jobs').select(JOB_COLS).eq('id', jobId).maybeSingle()
    const job = jd as JobRow | null
    if (!job) return none
    const own = await db.from('job_invoices').select(INVOICE_COLS).eq('job_id', jobId).not('billed_to_job_id', 'is', null).neq('status', 'void')
    if (own.error) return none // missing column (migration not applied) or a read error: show nothing
    const outRows = asRows<InvoiceRow>(own.data)
    // Stand-alone visit invoices of this builder at this lot's property, billed elsewhere.
    if (job.property_id && job.customer_id) {
      const sa = await db.from('job_invoices').select(INVOICE_COLS).is('job_id', null).eq('customer_id', job.customer_id).eq('property_id', job.property_id).not('billed_to_job_id', 'is', null).neq('status', 'void')
      outRows.push(...asRows<InvoiceRow>(sa.data).filter((i) => i.billed_to_job_id !== jobId))
    }
    const incoming = await db.from('job_invoices').select(INVOICE_COLS).eq('billed_to_job_id', jobId).neq('status', 'void')
    const inRows = asRows<InvoiceRow>(incoming.data).filter((i) => i.job_id !== jobId)
    // Name the other lots: targets of `out`, sources of `in` (own job's property, else the invoice's property).
    const jobIds = Array.from(new Set([...outRows.map((i) => i.billed_to_job_id as string), ...inRows.map((i) => i.job_id).filter((x): x is string => !!x)]))
    const jobs = new Map<string, JobRow>()
    for (let i = 0; i < jobIds.length; i += CHUNK) {
      const { data } = await db.from('production_jobs').select(JOB_COLS).in('id', jobIds.slice(i, i + CHUNK))
      for (const j of asRows<JobRow>(data)) jobs.set(j.id, j)
    }
    const props = await readProps(admin, orgId, [...Array.from(jobs.values()).map((j) => j.property_id as string), ...inRows.map((i) => i.property_id as string)])
    const out = outRows.map((i) => {
      const t = jobs.get(i.billed_to_job_id as string)
      return { invoiceId: i.id, invoiceNumber: i.invoice_number, status: i.status, lotLabel: labelOf(props.get(t?.property_id as string)), po: i.customer_po?.trim() || t?.customer_po?.trim() || null }
    })
    const inn = inRows.map((i) => {
      const s = i.job_id ? jobs.get(i.job_id) : null
      return { invoiceId: i.id, invoiceNumber: i.invoice_number, status: i.status, lotLabel: labelOf(props.get((s?.property_id ?? i.property_id) as string)), po: i.customer_po?.trim() || null }
    })
    return { ready: true, out, in: inn }
  } catch (e) {
    console.error('[lot-po-billing] links read failed', e instanceof Error ? e.message : e)
    return none
  }
}

/**
 * A job's PO # changed (job page or the board's bulk PO): the DRAFT invoices that carry the old value (or none, when `oldPo` is null)
 * follow it. Two sets, never more: the job's own drafts that are NOT billed on another lot's PO (those carry that lot's PO), and drafts
 * of other lots billed on THIS job's PO. A PO typed on the invoice itself (any other value) and every issued invoice are never touched.
 * Before migration 202612190040 (no `billed_to_job_id`) it is the old single update. Best effort: logs, never throws.
 */
export async function followJobPoOnDrafts(admin: SupabaseClient, orgId: string, jobIds: readonly string[], oldPo: string | null, newPo: string | null): Promise<void> {
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  if (ids.length === 0) return
  const db = orgDb(admin, orgId)
  const matchOld = <Q extends { is: (c: string, v: null) => Q; eq: (c: string, v: string) => Q }>(q: Q): Q => (oldPo === null ? q.is('customer_po', null) : q.eq('customer_po', oldPo))
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    const own = await matchOld(db.from('job_invoices').update({ customer_po: newPo }).in('job_id', part).eq('status', 'draft').is('billed_to_job_id', null))
    if (own.error && isMissingColumn(own.error as Err, 'billed_to_job_id')) {
      const old = await matchOld(db.from('job_invoices').update({ customer_po: newPo }).in('job_id', part).eq('status', 'draft'))
      if (old.error) console.error('job PO: draft invoices not updated', old.error.message)
      continue
    }
    if (own.error) console.error('job PO: draft invoices not updated', own.error.message)
    const billedHere = await matchOld(db.from('job_invoices').update({ customer_po: newPo }).in('billed_to_job_id', part).eq('status', 'draft'))
    if (billedHere.error) console.error('job PO: drafts billed on this lot not updated', billedHere.error.message)
  }
}

/**
 * A copy of an invoice (`duplicateInvoiceAsDraft`) keeps the original's lot PO: `billed_to_job_id` and `customer_po` travel TOGETHER, so
 * the PO printed and the budget it counts against never disagree. The target is checked again (`checkLotTarget`: same company, same
 * builder, live lot, PO when required); only the new DRAFT is written. If the target is no longer valid the copy is on its own PO (its
 * job's PO, or the builder's default for a stand-alone invoice) and `notice` says so. Never throws.
 */
export async function carryBilledToLot(
  admin: SupabaseClient,
  orgId: string,
  original: { job_id: string | null; customer_id?: string | null; property_id?: string | null; billed_to_job_id?: string | null },
  copyId: string
): Promise<{ notice: string | null }> {
  if (!original.billed_to_job_id) return { notice: null }
  try {
    const db = orgDb(admin, orgId)
    const own = original.job_id ? ((await db.from('production_jobs').select(JOB_COLS).eq('id', original.job_id).maybeSingle()).data as JobRow | null) : null
    const customerId = original.job_id ? own?.customer_id ?? null : original.customer_id ?? null
    const t = customerId ? await checkLotTarget(admin, orgId, customerId, original.billed_to_job_id) : ({ ok: false, status: 409, error: 'This invoice has no builder' } as Fail)
    const ownProperty = own?.property_id ?? original.property_id ?? null
    if (t.ok && t.job.property_id !== ownProperty) {
      const { data, error } = await db.from('job_invoices').update({ billed_to_job_id: t.job.id, customer_po: t.po }).eq('id', copyId).eq('status', 'draft').select('id')
      if (!error && asRows(data).length > 0) return { notice: null }
      if (error && isMissingColumn(error as Err, 'billed_to_job_id')) return { notice: null }
    }
    // Back on its own PO.
    const ownPo = own ? cleanPo(own.customer_po) : null
    await db.from('job_invoices').update({ customer_po: ownPo }).eq('id', copyId).eq('status', 'draft')
    if (!own && original.customer_id) await copyCustomerPo(admin, orgId, copyId, original.customer_id).catch(() => undefined)
    return { notice: `The copy is on its own PO: the lot it was billed on can’t take it now (${t.ok ? 'it is this invoice’s own lot' : t.error}).` }
  } catch (e) {
    console.error('[lot-po-billing] copy could not keep the lot PO', copyId, e instanceof Error ? e.message : e)
    return { notice: 'The copy is on its own PO: the lot PO it was billed on could not be checked.' }
  }
}
