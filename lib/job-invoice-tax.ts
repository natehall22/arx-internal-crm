import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import { mapLimit } from '@/lib/map-limit'
import { IN_AT_ONCE, IN_CHUNK, fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgTimeZone } from '@/lib/timezone'

/**
 * What a job's invoices add to "paid in full" (lib/job-collection.ts) — the ONE loader, per job:
 *  - `taxCents`: sales tax billed on its non-void invoices (sum of `job_invoices.tax_cents`). Invoice tax is owed ON TOP of
 *    `sale_amount`, so it is added to what must be collected — a taxed invoice paid in full never reads as overpaid, and the
 *    contract alone never reads as paid. Jobs with no invoice tax (the original company) get 0. Before migration 202611110040
 *    there is no `tax_cents` column: 0.
 *  - `timeAndMaterials` + `invoicedTotalCents`: a job billed by the hour (`production_jobs.billing_mode = 'time_materials'`,
 *    migration 202611120030; before it, no job is) owes what its ISSUED invoices total (sent / partly paid / paid — not
 *    drafts, not void), tax included — not the estimate. `pending` = it is not finished being billed: a draft invoice, or
 *    clocked time on a day not yet approved on Hours to bill. A pending job is never paid in full (payroll waits).
 *
 * Callers pass job ids they already loaded company-scoped. Dependency-free on purpose (client-reachable modules such as
 * lib/job-payments.ts import it). Spread `collectionInvoiceFields(facts)` into evaluateJobCollection.
 */
export type JobInvoiceFacts = {
  /** Owed on top of `sale_amount`: invoice sales tax, plus (a priced builder's lot) the issued lot-work invoices before tax. */
  taxCents: number
  /** Non-void invoices' total_cents (tax included). */
  invoicedTotalCents: number
  /** Non-void invoices' total − tax (what a time & materials job's commission base is). */
  invoicedPreTaxCents: number
  timeAndMaterials: boolean
  /** T&M only: issued invoices (not draft, not void) — what is owed (tax incl.) and the commission base (tax out). */
  issuedTotalCents: number
  issuedPreTaxCents: number
  /** T&M only: a draft invoice or clocked time not yet billed — the job is still being billed. */
  pending: boolean
  /** A priced builder's lot: the issued lot-work invoices before tax (extras on top of the contract; ALSO inside `taxCents` for what is owed). Revenue / profit read this one. */
  lotExtrasPreTaxCents: number
}

/** THE "issued" rule for a job invoice: billed once it is not a draft and not void (a missing status counts as issued). Pure. */
export const invoiceIsIssued = (status: string | null | undefined): boolean => status !== 'draft' && status !== 'void'

/** THE "invoiced minus tax" rule: each row's total − its tax, summed (rows already filtered by the caller). Pure. */
export function invoicedPreTaxCents(rows: ReadonlyArray<{ total_cents: number | null; tax_cents?: number | null }>): number {
  return rows.reduce((sum, r) => sum + (Number(r.total_cents) || 0) - (Number(r.tax_cents) || 0), 0)
}

export const NO_INVOICE_FACTS: Readonly<JobInvoiceFacts> = Object.freeze({ taxCents: 0, invoicedTotalCents: 0, invoicedPreTaxCents: 0, timeAndMaterials: false, issuedTotalCents: 0, issuedPreTaxCents: 0, pending: false, lotExtrasPreTaxCents: 0 })

/**
 * THE job revenue figure for profit (dollars): a time & materials job's issued invoices before tax; otherwise the contract
 * (`sale_amount`) plus a priced builder's issued lot-work invoices before tax. Read by the job profit tracker and the labor report. Pure.
 */
export function jobRevenueDollars(saleAmount: number | string | null | undefined, facts: JobInvoiceFacts | null | undefined): number {
  if (facts?.timeAndMaterials) return facts.issuedPreTaxCents / 100
  const sale = Number(saleAmount)
  return (Number.isFinite(sale) ? sale : 0) + (facts?.lotExtrasPreTaxCents ?? 0) / 100
}

const missingColumn = (error: { code?: string; message?: string }, column: string) =>
  (error.code === '42703' || error.code === 'PGRST204') && String(error.message ?? '').includes(column)

export async function loadJobInvoiceFacts(
  client: SupabaseClient,
  jobIds: readonly string[],
  /** Rows the caller has already read for these jobs (every invoice of each, and the jobs themselves): used instead of reading again. */
  preread?: { invoices: ReadonlyArray<{ job_id?: string | null }>; jobs: ReadonlyArray<{ id: string }> }
): Promise<Map<string, JobInvoiceFacts>> {
  const out = new Map<string, JobInvoiceFacts>()
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  const facts = (id: string) => {
    let f = out.get(id)
    if (!f) out.set(id, (f = { ...NO_INVOICE_FACTS }))
    return f
  }
  // Each chunk writes only its own jobs' facts, so several run at once. Its reads depend on each other (and on which migrations are
  // in), so the chunk is the unit here, not one read.
  await mapLimit(chunks(ids, IN_CHUNK), IN_AT_ONCE, async (chunk) => {
    // Filters are applied here, not in SQL, so the query is the simplest shape (select + in) every caller's client supports.
    // org-scope-ok: job ids were loaded company-scoped by every caller; job_invoices.org_id only after migration 202611100040
    let res: { data: unknown[] | null; error: { code?: string; message?: string } | null } = preread
      ? { data: preread.invoices.filter((r) => !!r.job_id && chunk.includes(r.job_id)), error: null }
      : await client.from('job_invoices').select('id, job_id, status, tax_cents, total_cents').in('job_id', chunk)
    let taxReady = true
    if (res.error && missingColumn(res.error, 'tax_cents')) {
      taxReady = false
      // org-scope-ok: same company-scoped job ids; before migration 202611110040 there is no invoice tax
      res = await client.from('job_invoices').select('id, job_id, status, total_cents').in('job_id', chunk)
    }
    if (res.error) throw new Error(`invoice facts: ${res.error.message}`)
    // A full page means there may be more (the database stops at 1,000 rows): what is owed must come from all of them.
    if (!preread && (res.data?.length ?? 0) >= 1000) {
      const columns = taxReady ? 'id, job_id, status, tax_cents, total_cents' : 'id, job_id, status, total_cents'
      // org-scope-ok: same company-scoped job ids
      res = { data: await fetchSupabaseAllPages((from, to) => client.from('job_invoices').select(columns).in('job_id', chunk).order('id').range(from, to)), error: null }
    }
    const drafts = new Set<string>()
    const invoiceRows: Array<{ id: string; job_id: string; draft: boolean; total: number; tax: number }> = []
    for (const r of (res.data ?? []) as Array<{ id: string; job_id: string; status: string | null; tax_cents?: number | null; total_cents: number | null }>) {
      if (r.status === 'void') continue
      const f = facts(r.job_id)
      const row = { total_cents: Number(r.total_cents) || 0, tax_cents: taxReady && Number(r.tax_cents) > 0 ? Number(r.tax_cents) : 0 }
      f.invoicedTotalCents += row.total_cents
      f.invoicedPreTaxCents += invoicedPreTaxCents([row])
      invoiceRows.push({ id: r.id, job_id: r.job_id, draft: r.status === 'draft', total: row.total_cents, tax: row.tax_cents })
      if (!invoiceIsIssued(r.status)) {
        drafts.add(r.job_id) // void rows were skipped above, so this is a draft
        continue
      }
      // Tax counts toward what must be collected only once the invoice is issued: a taxed DRAFT must not hold a job open.
      f.taxCents += row.tax_cents
      f.issuedTotalCents += row.total_cents
      f.issuedPreTaxCents += invoicedPreTaxCents([row])
    }
    // org-scope-ok: same company-scoped job ids (the caller loaded them for its own company)
    let jobs: { data: unknown[] | null; error: { code?: string; message?: string } | null } = preread
      ? { data: preread.jobs.filter((j) => chunk.includes(j.id)), error: null }
      : await client.from('production_jobs').select('id, billing_mode, property_id, sale_amount').in('id', chunk)
    // Without property_id (migration 202611110010 not applied) only the lot part goes: hourly marking still works.
    let lotsReady = true
    if (jobs.error && missingColumn(jobs.error, 'property_id')) {
      lotsReady = false
      // org-scope-ok: same company-scoped job ids
      jobs = await client.from('production_jobs').select('id, billing_mode, sale_amount').in('id', chunk)
    }
    if (jobs.error) {
      if (missingColumn(jobs.error, 'billing_mode')) return // migration 202611120030 not applied: no job is billed by the hour
      throw new Error(`invoice facts: ${jobs.error.message}`)
    }
    const tm: string[] = []
    const rows = (jobs.data ?? []) as unknown as Array<{ id: string; billing_mode: string | null; property_id?: string | null; sale_amount?: number | null }>
    for (const j of rows) {
      if (j.billing_mode !== 'time_materials') continue
      tm.push(j.id)
      const f = facts(j.id)
      f.timeAndMaterials = true
      if (drafts.has(j.id)) f.pending = true
    }
    // A builder's LOT job (its property is in a development), lib/lot-jobs.ts:
    //  - NO contract price: billed by invoices like a T&M job — owes its issued invoices' total; a draft or un-invoiced lot work = still being billed.
    //  - Contract price: the contract is owed as always, PLUS the issued invoices that bill lot work (extras on top, tax is already in
    //    `taxCents`); un-invoiced lot work or a draft lot-work invoice = still being billed. A priced job with no lot work is unchanged.
    const lotJobs = lotsReady ? await lotJobIds(client, rows.filter((j) => j.billing_mode !== 'time_materials' && j.property_id)) : null
    if (lotJobs) {
      for (const id of lotJobs.noPrice) {
        const f = facts(id)
        f.timeAndMaterials = true
        if (drafts.has(id) || lotJobs.unbilled.has(id)) f.pending = true
      }
      for (const id of lotJobs.priced) {
        const f = facts(id)
        if (lotJobs.unbilled.has(id)) f.pending = true
        for (const inv of invoiceRows) {
          if (inv.job_id !== id || !lotJobs.lotInvoiceIds.has(inv.id)) continue
          if (inv.draft) f.pending = true
          else {
            f.taxCents += inv.total - inv.tax // owed on top of the contract (its tax is already in taxCents)
            f.lotExtrasPreTaxCents += inv.total - inv.tax
          }
        }
      }
    }
    if (tm.length) for (const id of Array.from(await jobsWithUnbilledClockTime(client, tm))) facts(id).pending = true
  })
  return out
}

/** The jobs whose property is in a development (a builder's lot). A read that fails = none. */
async function developmentJobs<J extends { property_id?: string | null }>(client: SupabaseClient, jobs: ReadonlyArray<J>): Promise<J[]> {
  const propIds = Array.from(new Set(jobs.map((j) => j.property_id).filter((x): x is string => !!x)))
  if (propIds.length === 0) return []
  // org-scope-ok: property ids come from company-scoped jobs
  const { data: props, error } = await client.from('properties').select('id, community').in('id', propIds)
  if (error) return []
  const inDevelopment = new Set(((props ?? []) as Array<{ id: string; community: string | null }>).filter((p) => (p.community ?? '').trim()).map((p) => p.id))
  return jobs.filter((j) => j.property_id && inDevelopment.has(j.property_id))
}

/**
 * Which of these jobs are billed by invoice (`timeAndMaterials` above: by the hour, or a lot with no contract price), for a
 * caller that needs only that: no invoice, lot-line or clock read. `loadJobInvoiceFacts` is the read for amounts.
 */
export async function loadBilledByInvoice(client: SupabaseClient, jobIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  type Row = { id: string; billing_mode: string | null; property_id?: string | null; sale_amount?: number | null }
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200)
    // org-scope-ok: job ids were loaded company-scoped by the caller
    let res: { data: unknown[] | null; error: { code?: string; message?: string } | null } = await client.from('production_jobs').select('id, billing_mode, property_id, sale_amount').in('id', chunk)
    // org-scope-ok: same company-scoped job ids
    if (res.error && missingColumn(res.error, 'property_id')) res = await client.from('production_jobs').select('id, billing_mode, sale_amount').in('id', chunk)
    if (res.error) {
      if (missingColumn(res.error, 'billing_mode')) return out
      throw new Error(`billed by invoice: ${res.error.message}`)
    }
    const rows = (res.data ?? []) as Row[]
    for (const j of rows) if (j.billing_mode === 'time_materials') out.add(j.id)
    for (const j of await developmentJobs(client, rows.filter((r) => r.billing_mode !== 'time_materials' && r.property_id))) if (!(Number(j.sale_amount) > 0)) out.add(j.id)
  }
  return out
}

/**
 * The lot jobs among `jobs` (property has a community) with work lines or no contract price: `noPrice` (billed by invoices) and
 * `priced` (contract + extras), which still have un-invoiced lot work, and which invoices bill lot work.
 * Reads that fail = no lots (a normal job).
 */
async function lotJobIds(client: SupabaseClient, jobs: ReadonlyArray<{ id: string; property_id?: string | null; sale_amount?: number | null }>): Promise<{ noPrice: string[]; priced: string[]; unbilled: Set<string>; lotInvoiceIds: Set<string> }> {
  const none = { noPrice: [] as string[], priced: [] as string[], unbilled: new Set<string>(), lotInvoiceIds: new Set<string>() }
  const inDev = await developmentJobs(client, jobs)
  if (inDev.length === 0) return none
  // org-scope-ok: lot job ids from the caller's company-scoped list
  const rows = await selectIn<{ job_id: string; invoice_id: string | null }>(inDev.map((j) => j.id), (chunk, from, to) =>
    client.from('lot_work_lines').select('job_id, invoice_id').in('job_id', chunk).is('removed_at', null).order('id').range(from, to)
  ).catch(() => [])
  const withLines = new Set(rows.map((l) => l.job_id))
  const hasPrice = (j: { sale_amount?: number | null }) => Number(j.sale_amount) > 0
  return {
    noPrice: inDev.filter((j) => !hasPrice(j)).map((j) => j.id),
    priced: inDev.filter((j) => hasPrice(j) && withLines.has(j.id)).map((j) => j.id),
    unbilled: new Set(rows.filter((l) => !l.invoice_id).map((l) => l.job_id)),
    lotInvoiceIds: new Set(rows.map((l) => l.invoice_id).filter((x): x is string => !!x)),
  }
}

/**
 * T&M jobs with clocked time on a day that has no approved billing day (Hours to bill, billed_time_days) — still to bill.
 * The day is the company's local day of the time's start (lib/hourly-billing.ts bills a shift on the day it started).
 * Before the time clock / hourly billing migrations: none.
 */
async function jobsWithUnbilledClockTime(client: SupabaseClient, jobIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  // org-scope-ok: T&M job ids from the caller's company-scoped list; time_entries / billed_time_days rows hang off them
  const entries = await selectIn<{ production_job_id: string; org_id: string; started_at: string; kind: string; removed_at: string | null }>(jobIds, (chunk, from, to) =>
    client.from('time_entries').select('production_job_id, org_id, started_at, kind, removed_at').in('production_job_id', chunk).order('id').range(from, to)
  ).catch(() => [])
  if (!entries.length) return out
  const approved = await selectIn<{ production_job_id: string; work_date: string; status: string }>(jobIds, (chunk, from, to) =>
    // org-scope-ok: same company-scoped job ids
    client.from('billed_time_days').select('production_job_id, work_date, status').in('production_job_id', chunk).order('id').range(from, to)
  ).catch(() => [])
  const billed = new Set(approved.filter((b) => b.status === 'approved').map((b) => `${b.production_job_id}|${b.work_date}`))
  const orgIds = Array.from(new Set(entries.map((e) => e.org_id)))
  const zones = new Map<string, string>()
  // org-scope-ok: the orgs of company-scoped rows (one company)
  const { data: orgs } = await client.from('orgs').select('id, timezone').in('id', orgIds)
  for (const o of (orgs ?? []) as Array<{ id: string; timezone: string | null }>) zones.set(o.id, orgTimeZone(o.timezone))
  for (const e of entries) {
    if (e.removed_at || e.kind === 'break') continue
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: zones.get(e.org_id) ?? orgTimeZone(null), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(e.started_at))
    if (!billed.has(`${e.production_job_id}|${day}`)) out.add(e.production_job_id)
  }
  return out
}

/** The evaluateJobCollection inputs from a job's facts (none loaded = a fixed-price job with no invoice tax). */
export function collectionInvoiceFields(f: JobInvoiceFacts | null | undefined): { invoiceTaxCents: number; timeAndMaterialsInvoicedCents: number | null; timeAndMaterialsPending: boolean } {
  return {
    invoiceTaxCents: f?.taxCents ?? 0,
    timeAndMaterialsInvoicedCents: f?.timeAndMaterials ? f.issuedTotalCents : null,
    timeAndMaterialsPending: f?.pending ?? false, // set only for T&M and builder's-lot jobs
  }
}
