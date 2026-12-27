/**
 * The Jobs report's cost and profit figures, worked out in code from the view's own columns (rpt_jobs) by the ONE rule for known
 * costs (lib/job-cost-state.ts). The view shows a job with no costs as pure profit; nothing reads that column any more.
 * Server only (called by lib/reporting/run.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { COST_STATE_LABEL, costCoverage, coverageText, jobCostState, type JobCostState } from '@/lib/job-cost-state'
import { jobRevenueDollars, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { roundMoney } from '@/lib/money'
import { columnOf, type Dataset } from '@/lib/reporting/catalog'
import type { ReportFilter } from '@/lib/reporting/report-spec'
import { isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

type Row = Record<string, unknown>

/** The view columns the computed ones are made from. */
export const JOB_PROFIT_SOURCE = ['status', 'sale_amount', 'cost_total', 'dealer_fee'] as const

const num = (v: unknown) => Number(v) || 0
const STATE = Symbol('cost state')
type Priced = Row & { [STATE]?: JobCostState }
const stateOf = (r: Row): JobCostState => (r as Priced)[STATE] ?? 'no_costs'

/**
 * What jobs billed outside their contract have billed: a job with no contract price (hourly, or a builder's lot) and a priced lot
 * with extra work. Every other job's price is its sale amount, so nothing is read for it. A failed read throws: a guessed price
 * would be a wrong profit.
 */
async function loadBilledFacts(admin: SupabaseClient, orgId: string, rows: readonly Row[]): Promise<Map<string, JobInvoiceFacts>> {
  const live = rows.filter((r) => r.status !== 'cancelled' && typeof r.job_id === 'string')
  if (live.length === 0) return new Map()
  const extras = await fetchSupabaseAllPages<{ job_id: string }>((from, to) => admin.from('lot_work_lines').select('job_id').eq('org_id', orgId).is('removed_at', null).order('id').range(from, to))
    .catch((e: unknown) => {
      if (isMissingTable(e as { code?: string })) return [] as { job_id: string }[]
      throw e
    })
  const withExtras = new Set(extras.map((l) => l.job_id))
  const ids = live.filter((r) => num(r.sale_amount) === 0 || withExtras.has(String(r.job_id))).map((r) => String(r.job_id))
  return ids.length ? loadJobInvoiceFacts(admin, ids) : new Map()
}

/** Replaces the view's cost and profit with the honest ones, in place. */
export async function applyJobProfit(admin: SupabaseClient, orgId: string, rows: Row[]): Promise<void> {
  const facts = await loadBilledFacts(admin, orgId, rows)
  for (const r of rows) {
    const cost = num(r.cost_total) // the cost list plus the lender fee
    const price = r.status === 'cancelled' ? 0 : jobRevenueDollars(num(r.sale_amount), facts.get(String(r.job_id)))
    const state = jobCostState({ status: r.status as string, costs: roundMoney(cost - num(r.dealer_fee)), price })
    const profit = roundMoney(price - cost)
    ;(r as Priced)[STATE] = state
    r.cost_state = COST_STATE_LABEL[state]
    r.job_price = price
    r.cost_total = state === 'no_costs' ? null : cost
    r.profit_before_commission = state === 'finished' ? profit : null
    r.price_finished = state === 'finished' ? price : null
    r.profit_so_far = state === 'running' ? profit : null
    r.no_costs = state === 'no_costs' ? 1 : 0
  }
}

export const hasRunning = (rows: readonly Row[]): boolean => rows.some((r) => stateOf(r) === 'running')

/** "12 jobs, 4 without costs yet ($18,000 sold)." */
export const jobProfitNote = (rows: readonly Row[]): string =>
  coverageText(costCoverage(rows.map((r) => ({ state: stateOf(r), price: num(r.job_price), costs: num(r.cost_total) }))))

export function divisionProfitNote(rows: readonly Row[]): string {
  const t = costCoverage(rows.map((r) => ({ state: stateOf(r), price: num(r.job_price), costs: num(r.cost_total) })))
  if (t.noCosts === 0) return ''
  return `${t.noCosts} of ${t.jobs} ${t.jobs === 1 ? 'job' : 'jobs'} sold in these dates ${t.noCosts === 1 ? 'has' : 'have'} no costs entered yet (${t.noCostsSold.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })} sold), so profit here reads high.`
}

/** A filter on a computed column, with the database's own meaning (a blank matches only "is not set"). */
export function matchesComputed(row: Row, f: ReportFilter, ds: Dataset): boolean {
  const have = row[f.column]
  const want = f.value ?? ''
  const blank = have === null || have === undefined || have === ''
  if (f.op === 'eq' && want === '') return blank
  if (blank) return false
  const numeric = columnOf(ds, f.column)?.type !== 'text'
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
