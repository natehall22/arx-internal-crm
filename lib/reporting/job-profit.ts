/**
 * The Jobs report's cost and profit figures, worked out in code from the view's own columns (rpt_jobs) by the ONE rule for known
 * costs (lib/job-cost-state.ts). The view shows a job with no costs as pure profit; nothing reads that column any more.
 * Server only (called by lib/reporting/run.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadNotCollectedCents } from '@/lib/job-collection-db'
import { COST_STATE_LABEL, costCoverage, coverageText, jobCostState, notCollectedText, type JobCostState } from '@/lib/job-cost-state'
import { jobRevenueDollars, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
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
const SHORT = Symbol('not collected')
type Priced = Row & { [STATE]?: JobCostState; [FEE]?: number; [SHORT]?: number }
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
  const [facts, givenUp] = await Promise.all([loadBilledFacts(admin, orgId, rows), rows.some((r) => r.status === 'collected') ? loadNotCollectedCents(admin, orgId) : new Map<string, number>()])
  for (const r of rows) {
    const cost = num(r.cost_total) // the cost list plus the lender fee
    const fee = num(r.dealer_fee)
    const price = r.status === 'cancelled' ? 0 : jobRevenueDollars(num(r.sale_amount), facts.get(String(r.job_id)))
    const state = jobCostState({ status: r.status as string, costs: roundMoney(cost - fee), price })
    const short = (givenUp.get(String(r.job_id)) ?? 0) / 100
    const profit = roundMoney(price - cost - short)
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

const counted = (rows: readonly Row[]) => rows.map((r) => ({ state: stateOf(r), price: num(r.job_price), costs: num(r.cost_total), fee: (r as Priced)[FEE] ?? 0, notCollected: (r as Priced)[SHORT] ?? 0 }))

/** "12 jobs, 4 without costs yet ($18,000 sold)." `leftOut` = cancelled jobs the report's own filter took away. */
export const jobProfitNote = (rows: readonly Row[], leftOut: readonly Row[] = []): string => coverageText(costCoverage(counted(rows)), costCoverage(counted(leftOut)))

/** How many jobs have no profit to show, by cost status (none = nothing left out). */
export const leftOutOfProfit = (rows: readonly Row[]): { state: string; count: number }[] =>
  (['no_costs', 'no_price'] as const).map((k) => ({ state: COST_STATE_LABEL[k], count: rows.filter((r) => stateOf(r) === k).length })).filter((m) => m.count > 0)

export function divisionProfitNote(rows: readonly Row[]): string {
  const t = costCoverage(counted(rows))
  const gone = notCollectedText(t)
  if (t.noCosts === 0) return gone.trim()
  return `${t.noCosts} of ${t.jobs} ${t.jobs === 1 ? 'job' : 'jobs'} sold in these dates ${t.noCosts === 1 ? 'has' : 'have'} no costs entered yet (${t.noCostsSold.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })} sold), so profit here reads high.${gone}`
}

/**
 * Profit by division: its revenue is the whole signed price (rpt_division_pnl), so a job closed short needs a line that takes the rest
 * back: "Not collected", a cost with no revenue, in the job's division, on the day its price was booked (the lender fee's rule in the view).
 * Made here so the view needs no change. `start` / `end` = the report's own days; `keep` = its filters.
 */
export async function divisionNotCollectedRows(admin: SupabaseClient, orgId: string, start: string | null, end: string | null, keep: (row: Row) => boolean): Promise<Row[]> {
  const givenUp = await loadNotCollectedCents(admin, orgId)
  if (givenUp.size === 0) return []
  const db = orgDb(admin, orgId)
  const [jobs, trades, timeZone] = await Promise.all([
    selectIn<{ id: string; sale_date: string | null; created_at: string; job_type: string | null }>(Array.from(givenUp.keys()), (chunk) => db.from('production_jobs').select('id, sale_date, created_at, job_type').in('id', chunk)),
    fetchSupabaseAllPages<{ slug: string; label: string }>((from, to) => db.from('org_trades').select('slug, label').order('slug').range(from, to)),
    loadOrgTimeZone(admin, orgId),
  ])
  const labels = new Map(trades.map((t) => [t.slug, t.label]))
  return jobs.map((j): Row => {
    const label = labels.get(j.job_type ?? '')
    const division = label === undefined ? 'No division' : label === 'No division' ? 'No division (trade)' : label
    const line = 'Not collected'
    const amount = givenUp.get(j.id)! / 100
    return {
      pnl_id: `not_collected|${j.id}`, entry_date: j.sale_date ?? ymdInZone(new Date(j.created_at), timeZone), division, line, division_line: `${division} · ${line}`,
      sort_key: `${label === undefined ? 1 : 0}|${division.toLowerCase()}|1|${line.toLowerCase()}`, revenue: 0, cost: amount, profit: -amount, uncosted_hours: 0,
    }
  }).filter((r) => (!start || String(r.entry_date) >= start.slice(0, 10)) && (!end || String(r.entry_date) <= end.slice(0, 10)) && keep(r))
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
