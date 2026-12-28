/**
 * The Jobs report's cost and profit figures, worked out in code from the view's own columns (rpt_jobs) by the ONE rule for known
 * costs (lib/job-cost-state.ts). The view shows a job with no costs as pure profit; nothing reads that column any more.
 * Server only (called by lib/reporting/run.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadClosedShort, type ClosedShortJob } from '@/lib/job-collection-db'
import { COST_STATE_LABEL, costCoverage, coverageText, jobCostState, notCollectedText, type JobCostState } from '@/lib/job-cost-state'
import { invoiceIsIssued, jobRevenueDollars, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { roundMoney } from '@/lib/money'
import { columnOf, type Dataset } from '@/lib/reporting/catalog'
import type { ReportFilter } from '@/lib/reporting/report-spec'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { ymdInZone } from '@/lib/timezone'

type Row = Record<string, unknown>

/** The view columns the computed ones are made from. */
export const JOB_PROFIT_SOURCE = ['status', 'sale_amount', 'cost_total', 'dealer_fee'] as const

const num = (v: unknown) => Number(v) || 0
const STATE = Symbol('cost state')
const FEE = Symbol('lender fee')
const SHORT = Symbol('closed short')
type Priced = Row & { [STATE]?: JobCostState; [FEE]?: number; [SHORT]?: ClosedShortJob }
const stateOf = (r: Row): JobCostState => (r as Priced)[STATE] ?? 'no_costs'

/** Job ids from one company-scoped list; a table or column an unapplied migration adds means there are none. Any other failure throws. */
async function idsOf(read: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>, column?: string): Promise<string[]> {
  try {
    return (await fetchSupabaseAllPages<{ job_id?: string; id?: string }>(read)).map((r) => String(r.job_id ?? r.id))
  } catch (e) {
    const error = e as { code?: string; message?: string }
    if (isMissingTable(error) || (column && isMissingColumn(error, column))) return []
    throw e
  }
}

/**
 * What jobs billed outside their contract have billed: one billed by the hour (even when it kept a signed price), one with no
 * contract price (a builder's lot), and a priced lot with extra work. Every other job's price is its sale amount, so nothing is
 * read for it. A failed read throws: a guessed price would be a wrong profit.
 */
async function loadBilledFacts(admin: SupabaseClient, orgId: string, rows: readonly Row[]): Promise<Map<string, JobInvoiceFacts>> {
  const live = rows.filter((r) => r.status !== 'cancelled' && typeof r.job_id === 'string')
  if (live.length === 0) return new Map()
  const [extras, hourly] = await Promise.all([
    idsOf((from, to) => admin.from('lot_work_lines').select('job_id').eq('org_id', orgId).is('removed_at', null).order('id').range(from, to)),
    idsOf((from, to) => admin.from('production_jobs').select('id').eq('org_id', orgId).eq('billing_mode', 'time_materials').order('id').range(from, to), 'billing_mode'),
  ])
  const billed = new Set([...extras, ...hourly])
  const ids = live.filter((r) => num(r.sale_amount) === 0 || billed.has(String(r.job_id))).map((r) => String(r.job_id))
  return ids.length ? loadJobInvoiceFacts(admin, ids) : new Map()
}

/** Replaces the view's cost and profit with the honest ones, in place. */
export async function applyJobProfit(admin: SupabaseClient, orgId: string, rows: Row[]): Promise<void> {
  // Money given up on a job an owner closed short comes off profit, never off the price (lib/job-collection.ts).
  const [facts, closed] = await Promise.all([loadBilledFacts(admin, orgId, rows), rows.some((r) => r.status === 'collected') ? loadClosedShort(admin, orgId) : new Map<string, ClosedShortJob>()])
  for (const r of rows) {
    const cost = num(r.cost_total) // the cost list plus the lender fee
    const fee = num(r.dealer_fee)
    const price = r.status === 'cancelled' ? 0 : jobRevenueDollars(num(r.sale_amount), facts.get(String(r.job_id)))
    const state = jobCostState({ status: r.status as string, costs: roundMoney(cost - fee), price })
    const short = closed.get(String(r.job_id))
    const profit = roundMoney(price - cost - (short?.cents ?? 0) / 100)
    Object.assign(r, { [STATE]: state, [FEE]: fee, [SHORT]: short })
    r.cost_state = COST_STATE_LABEL[state]
    r.job_price = price
    // The lender fee is money spent even when no other cost is in yet: it stays in the cost total.
    r.cost_total = state === 'no_costs' && fee === 0 ? null : cost
    r.profit_before_commission = state === 'finished' ? profit : null
    r.price_finished = state === 'finished' ? price : null
    r.profit_so_far = state === 'running' ? profit : null
    r.no_costs = state === 'no_costs' ? 1 : 0
  }
}

export const hasRunning = (rows: readonly Row[]): boolean => rows.some((r) => stateOf(r) === 'running')

const counted = (rows: readonly Row[]) => rows.map((r) => ({ state: stateOf(r), price: num(r.job_price), costs: num(r.cost_total), fee: (r as Priced)[FEE] ?? 0, notCollected: ((r as Priced)[SHORT]?.cents ?? 0) / 100, noPayments: (r as Priced)[SHORT]?.noPayments }))

/** "12 jobs, 4 without costs yet ($18,000 sold)." `leftOut` = cancelled jobs the report's own filter took away. */
export const jobProfitNote = (rows: readonly Row[], leftOut: readonly Row[] = []): string => coverageText(costCoverage(counted(rows)), costCoverage(counted(leftOut)))

/** How many jobs have no profit to show, by cost status (none = nothing left out). */
export const leftOutOfProfit = (rows: readonly Row[]): { state: string; count: number }[] =>
  (['no_costs', 'no_price'] as const).map((k) => ({ state: COST_STATE_LABEL[k], count: rows.filter((r) => stateOf(r) === k).length })).filter((m) => m.count > 0)

export function divisionProfitNote(rows: readonly Row[]): string {
  const t = costCoverage(counted(rows))
  if (t.noCosts === 0) return ''
  return `${t.noCosts} of ${t.jobs} ${t.jobs === 1 ? 'job' : 'jobs'} sold in these dates ${t.noCosts === 1 ? 'has' : 'have'} no costs entered yet (${t.noCostsSold.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })} sold), so profit here reads high.`
}

/**
 * Profit by division: its revenue is the whole billed price (rpt_division_pnl), so a job closed short needs a line that takes the rest
 * back: "Not collected", a cost with no revenue, in the job's division, on the day the price was booked: the sale date, or for a job billed
 * by its invoices each invoice's own date (rpt_revenue's rule). Payments cover the oldest invoices first, so the loss sits on the newest.
 * Made here so the view needs no change. `start` / `end` = the report's own days; `keep` = its filters. `note` names every dollar in `rows`.
 */
export async function divisionNotCollected(admin: SupabaseClient, orgId: string, start: string | null, end: string | null, keep: (row: Row) => boolean): Promise<{ rows: Row[]; note: string }> {
  const lost = new Map(Array.from(await loadClosedShort(admin, orgId)).filter(([, j]) => j.cents > 0))
  if (lost.size === 0) return { rows: [], note: '' }
  const db = orgDb(admin, orgId)
  const [jobs, trades, invoices, timeZone] = await Promise.all([
    selectIn<{ id: string; sale_date: string | null; created_at: string; job_type: string | null }>(Array.from(lost.keys()), (chunk) => db.from('production_jobs').select('id, sale_date, created_at, job_type').in('id', chunk)),
    fetchSupabaseAllPages<{ slug: string; label: string }>((from, to) => db.from('org_trades').select('slug, label').order('slug').range(from, to)),
    selectIn<{ id: string; job_id: string; status: string | null; total_cents: number | null; issued_at: string | null; created_at: string }>(Array.from(lost.keys()).filter((id) => lost.get(id)!.byInvoice), (chunk, from, to) =>
      // org-scope-ok: job ids were just read company-scoped
      admin.from('job_invoices').select('id, job_id, status, total_cents, issued_at, created_at').in('job_id', chunk).order('id').range(from, to)
    ),
    loadOrgTimeZone(admin, orgId),
  ])
  const day = (own: string | null, created: string) => own ?? ymdInZone(new Date(created), timeZone)
  const labels = new Map(trades.map((t) => [t.slug, t.label]))
  const rows = jobs.flatMap((j): Row[] => {
    const label = labels.get(j.job_type ?? '')
    const division = label === undefined ? 'No division' : label === 'No division' ? 'No division (trade)' : label
    const line = 'Not collected'
    let left = lost.get(j.id)!.cents
    const parts: { date: string; cents: number }[] = []
    const billed = invoices.filter((i) => i.job_id === j.id && invoiceIsIssued(i.status)).map((i) => ({ date: day(i.issued_at, i.created_at), cents: Number(i.total_cents) || 0 })).sort((a, b) => b.date.localeCompare(a.date))
    for (const i of billed) {
      const cents = Math.min(left, i.cents)
      if (cents <= 0) continue
      parts.push({ date: i.date, cents })
      left -= cents
    }
    if (left > 0) parts.push({ date: day(j.sale_date, j.created_at), cents: left })
    return parts.map(({ date, cents }, n) => ({
      job_id: j.id, pnl_id: `not_collected|${j.id}|${n}`, entry_date: date, division, line, division_line: `${division} · ${line}`,
      sort_key: `${label === undefined ? 1 : 0}|${division.toLowerCase()}|1|${line.toLowerCase()}`, revenue: 0, cost: cents / 100, profit: -cents / 100, uncosted_hours: 0,
    }))
  }).filter((r) => (!start || String(r.entry_date) >= start.slice(0, 10)) && (!end || String(r.entry_date) <= end.slice(0, 10)) && keep(r))
  return { rows, note: notCollectedText({ short: new Set(rows.map((r) => r.job_id)).size, notCollected: roundMoney(rows.reduce((t, r) => t + num(r.cost), 0)) }) }
}

/** A filter on a computed column, with the database's own meaning (a blank matches only "is not set"). */
export function matchesComputed(row: Row, f: ReportFilter, ds: Dataset): boolean {
  const have = row[f.column]
  const want = f.value ?? ''
  const blank = have === null || have === undefined || have === ''
  if (f.op === 'eq' && want === '') return blank
  if (blank) return false
  if (f.op === 'is_true' || f.op === 'is_false') return have === (f.op === 'is_true')
  const type = columnOf(ds, f.column)?.type
  const numeric = type !== 'text' && type !== 'bool'
  const a = numeric ? Number(have) : String(have)
  const b = numeric ? Number(want) : String(want)
  if (f.op === 'eq') return a === b
  if (f.op === 'neq') return a !== b
  if (f.op === 'gt') return a > b
  if (f.op === 'gte') return a >= b
  if (f.op === 'lte') return a <= b
  if (f.op === 'contains') return String(have).toLowerCase().includes(String(want).toLowerCase())
  return false
}
