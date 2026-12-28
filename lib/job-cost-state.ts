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

export type CostCoverage = { jobs: number; noCosts: number; noCostsSold: number; /** Lender fees on jobs with no other cost: they are in the cost total. */ noCostsFees: number; noPrice: number; noPriceSpent: number; running: number; /** Cancelled jobs money was spent on; never part of `jobs`. */ cancelled: number; cancelledSpent: number; /** Jobs an owner closed short, and the money given up on them (dollars): already off profit. */ short: number; notCollected: number; /** Closed short with no payments recorded: what was lost is unknown, nothing is off profit. */ noPayments: number }

/** Counts a set of jobs by the rule above. `costs` includes the lender fee (`fee`), like every cost total. */
export function costCoverage(jobs: Iterable<{ state: JobCostState; price: number; costs: number; fee?: number; notCollected?: number; noPayments?: boolean }>): CostCoverage {
  const t: CostCoverage = { jobs: 0, noCosts: 0, noCostsSold: 0, noCostsFees: 0, noPrice: 0, noPriceSpent: 0, running: 0, cancelled: 0, cancelledSpent: 0, short: 0, notCollected: 0, noPayments: 0 }
  for (const j of Array.from(jobs)) {
    if (j.state === 'cancelled') {
      if (cents(j.costs) !== 0) { t.cancelled += 1; t.cancelledSpent += j.costs }
      continue
    }
    t.jobs += 1
    if (j.state === 'no_costs') { t.noCosts += 1; t.noCostsSold += j.price; t.noCostsFees += j.fee ?? 0 }
    if (j.state === 'no_price') { t.noPrice += 1; t.noPriceSpent += j.costs }
    if (j.state === 'running') t.running += 1
    if (j.state === 'finished' && j.notCollected) { t.short += 1; t.notCollected += j.notCollected }
    if (j.state === 'finished' && j.noPayments) t.noPayments += 1
  }
  return t
}

const cancelledText = (t: CostCoverage, one: string, many: string): string =>
  t.cancelled === 0 ? '' : ` ${t.cancelled.toLocaleString('en-US')} cancelled ${t.cancelled === 1 ? 'job' : 'jobs'} with ${usd(t.cancelledSpent)} of costs ${t.cancelled === 1 ? one : many}.`

/** " $700.00 was not collected on 1 job closed short: it is taken off profit." Blank when nothing was given up. */
export const notCollectedText = (t: Pick<CostCoverage, 'short' | 'notCollected'>): string =>
  t.short === 0 ? '' : ` ${t.notCollected.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} was not collected on ${t.short.toLocaleString('en-US')} ${t.short === 1 ? 'job' : 'jobs'} closed short: it is taken off profit.`

/**
 * The one plain sentence about what a profit number leaves out: "12 jobs, 4 without costs yet ($18,000 sold)." `leftOut` = jobs the
 * report's filter took away: money spent on a cancelled one is named, never lost silently.
 */
export function coverageText(t: CostCoverage, leftOut?: CostCoverage): string {
  const gone = `${cancelledText(t, 'is in costs, not in profit', 'are in costs, not in profit')}${leftOut ? cancelledText(leftOut, 'is not included', 'are not included') : ''}`
  if (t.jobs === 0) return gone.trim()
  const jobs = `${t.jobs.toLocaleString('en-US')} ${t.jobs === 1 ? 'job' : 'jobs'}`
  const out: string[] = []
  if (t.noCosts > 0) out.push(`${t.noCosts.toLocaleString('en-US')} without costs yet (${usd(t.noCostsSold)} sold)`)
  if (t.noPrice > 0) out.push(`${t.noPrice.toLocaleString('en-US')} with costs but no price yet (${usd(t.noPriceSpent)} spent)`)
  const left = t.noCosts + t.noPrice
  const first = out.length ? `${jobs}, ${out.join(', ')}. ${left === 1 ? 'That job is' : 'Those jobs are'} left out of profit and margin.` : `${jobs}, all with costs entered.`
  const fees = cents(t.noCostsFees) !== 0 ? ` Costs include ${usd(t.noCostsFees)} of lender fees on jobs without costs yet.` : ''
  return `${first}${fees}${t.running > 0 ? ` ${t.running.toLocaleString('en-US')} still running: that is profit so far, not final.` : ''}${notCollectedText(t)}${t.noPayments > 0 ? ` ${t.noPayments.toLocaleString('en-US')} closed with a balance and no payments recorded, so profit still counts the whole price.` : ''}${gone}`
}
