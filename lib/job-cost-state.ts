/**
 * THE rule for whether a job's costs are known, and so whether it has a profit to show (2026-12-27, Nathan: costs nobody has
 * entered are not zero). One definition for reports, the job board, the job page, the profit tracker, goals and the dashboard.
 *
 *  - Costs are ENTERED when the job's cost list (lib/job-cost-ledger.ts, lender fee left out) adds up to something. A $0 line is
 *    not a known cost: it is a cost saved without its amount, or clocked hours of a person with no pay rate. The lender fee alone is
 *    not a job cost either (it comes from the financing, before any work is done).
 *  - A job with costs but nothing sold or billed yet (billed by the hour, no invoice sent) has no profit either: its price is unknown.
 *  - Finished = Complete or Collected. Anything else is still running: its number is "Profit so far", never "Profit".
 *
 * NOT used by payroll: its gate ("done, no costs entered", lib/data-health.ts) counts cost LINES and is unchanged on purpose.
 * Pure and client-safe.
 */
import { CANCELLED_JOB_STATUS, FINISHED_JOB_STATUSES } from '@/lib/job-status'

export type JobCostState = 'no_costs' | 'no_price' | 'running' | 'finished' | 'cancelled'

/** The words every screen, file and email uses. They are also the stored value of the reports' "Cost status" column. */
export const COST_STATE_LABEL: Record<JobCostState, string> = {
  no_costs: 'Costs not entered',
  no_price: 'No price yet',
  running: 'Still running',
  finished: 'Finished',
  cancelled: 'Cancelled',
}

const cents = (n: number | null | undefined) => Math.round((Number(n) || 0) * 100)

/** `total` = the cost list's total, lender fee left out (`JobCostSummary.total`). */
export const costsEntered = (total: number | null | undefined): boolean => cents(total) !== 0

export const jobIsFinished = (status: string | null | undefined): boolean => FINISHED_JOB_STATUSES.includes(status ?? '')

/** `price` = what the job sold for or has billed (lib/job-invoice-tax.ts `jobRevenueDollars`). */
export function jobCostState(job: { status: string | null | undefined; costs: number | null | undefined; price: number | null | undefined }): JobCostState {
  if (job.status === CANCELLED_JOB_STATUS) return 'cancelled'
  if (!costsEntered(job.costs)) return 'no_costs'
  if (cents(job.price) === 0) return 'no_price'
  return jobIsFinished(job.status) ? 'finished' : 'running'
}

/** Only these two have a profit; every other state is left out of profit and margin totals and rankings. */
export const hasProfit = (s: JobCostState): boolean => s === 'running' || s === 'finished'

/** "Profit" only once the work is finished. */
export const profitLabel = (s: JobCostState): string => (s === 'running' ? 'Profit so far' : 'Profit')

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

export type CostCoverage = { jobs: number; noCosts: number; noCostsSold: number; noPrice: number; noPriceSpent: number; running: number }

/** Counts a set of jobs by the rule above (cancelled jobs are not counted). */
export function costCoverage(jobs: Iterable<{ state: JobCostState; price: number; costs: number }>): CostCoverage {
  const t: CostCoverage = { jobs: 0, noCosts: 0, noCostsSold: 0, noPrice: 0, noPriceSpent: 0, running: 0 }
  for (const j of Array.from(jobs)) {
    if (j.state === 'cancelled') continue
    t.jobs += 1
    if (j.state === 'no_costs') { t.noCosts += 1; t.noCostsSold += j.price }
    if (j.state === 'no_price') { t.noPrice += 1; t.noPriceSpent += j.costs }
    if (j.state === 'running') t.running += 1
  }
  return t
}

/** The one plain sentence about what a profit number leaves out: "12 jobs, 4 without costs yet ($18,000 sold)." */
export function coverageText(t: CostCoverage): string {
  const jobs = `${t.jobs.toLocaleString('en-US')} ${t.jobs === 1 ? 'job' : 'jobs'}`
  if (t.jobs === 0) return ''
  const out: string[] = []
  if (t.noCosts > 0) out.push(`${t.noCosts.toLocaleString('en-US')} without costs yet (${usd(t.noCostsSold)} sold)`)
  if (t.noPrice > 0) out.push(`${t.noPrice.toLocaleString('en-US')} with costs but no price yet (${usd(t.noPriceSpent)} spent)`)
  const left = t.noCosts + t.noPrice
  const first = out.length ? `${jobs}, ${out.join(', ')}. ${left === 1 ? 'That job is' : 'Those jobs are'} left out of profit and margin.` : `${jobs}, all with costs entered.`
  return `${first}${t.running > 0 ? ` ${t.running.toLocaleString('en-US')} still running: that is profit so far, not final.` : ''}`
}
