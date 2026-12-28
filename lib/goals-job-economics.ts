import { roundMoney } from '@/lib/money'
import { EMPTY_JOB_COST_SUMMARY, jobDirectCost, type JobCostSummary } from '@/lib/job-cost-ledger'
import { costsEntered } from '@/lib/job-cost-state'

export type JobEconomicsRow = {
  id: string
  sale_amount: number | string | null
  sale_date: string | null
  created_at: string
  dealer_fee_amount?: number | string | null
  commission_comp_base?: number | string | null
  commission_pre_tax_subtotal?: number | string | null
}

export type JobEconomicsSummary = {
  totalSale: number
  totalCosts: number
  totalCommissions: number
  netProfit: number
  jobsInMonth: number
  /** Jobs with no costs entered yet: LEFT OUT of sale, costs and net profit above (their commission still counts in `totalCommissions`). */
  jobsMissingCostData: number
  /** Jobs payroll could not price (no base / nobody credited): LEFT OUT of every total above, never counted as $0 commission. */
  jobsMissingCommission: number
}

function money(value: number | string | null | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

/**
 * Direct cost = the job cost ledger + the financing dealer fee, once (lib/job-cost-ledger.ts).
 * Before 2026-10-21 this preferred the stale production_jobs.material_cost / labor_cost columns
 * and then added misc cost lines on top, which double-counted 26-0041 and 26-0013.
 */
function jobDirectCosts(job: JobEconomicsRow, costs: JobCostSummary): number {
  return jobDirectCost(costs, job.dealer_fee_amount)
}

/** Commission cost = what payroll paid / computes (lib/job-commission-actual.ts), never the 18% pool cap. Unpriced = 0 and counted. */
function jobCommissions(job: JobEconomicsRow, commissions: ReadonlyMap<string, { cents: number | null } | null>): number {
  const c = commissions.get(job.id)
  return c?.cents != null ? c.cents / 100 : 0
}

export function summarizeJobEconomics(
  jobs: JobEconomicsRow[],
  costsByJob: Map<string, JobCostSummary>,
  commissionByJob: ReadonlyMap<string, { cents: number | null } | null> = new Map(),
  /** Money given up on jobs closed short, in cents (lib/job-collection-db.ts loadNotCollectedCents): off net profit only. */
  notCollectedByJob: ReadonlyMap<string, number> = new Map()
): JobEconomicsSummary {
  let totalSale = 0
  let totalCosts = 0
  let totalCommissions = 0
  let totalNotCollected = 0
  let jobsMissingCostData = 0
  let jobsMissingCommission = 0

  for (const job of jobs) {
    const sale = money(job.sale_amount)
    const costs = costsByJob.get(job.id) ?? EMPTY_JOB_COST_SUMMARY
    // No costs entered = no profit yet (lib/job-cost-state.ts): left out of the totals and counted, never read as pure profit.
    const noCosts = !costsEntered(costs.total)
    if (noCosts) jobsMissingCostData += 1
    // A job payroll can't price is "missing", not $0 commission: it stays out of the profit totals and is counted. So is a job
    // paid outside the CRM with no amount recorded (cents null).
    const unpriced = commissionByJob.get(job.id)?.cents == null
    if (unpriced) jobsMissingCommission += 1
    // What payroll pays on the job is real either way: only costs and net profit wait for the job's costs.
    if (!unpriced) totalCommissions += jobCommissions(job, commissionByJob)
    if (noCosts || unpriced) continue

    const direct = jobDirectCosts(job, costs)
    const commissions = jobCommissions(job, commissionByJob)
    totalSale += sale
    totalCosts += direct + commissions
    totalNotCollected += (notCollectedByJob.get(job.id) ?? 0) / 100
  }

  return {
    totalSale: roundMoney(totalSale),
    totalCosts: roundMoney(totalCosts),
    totalCommissions: roundMoney(totalCommissions),
    netProfit: roundMoney(totalSale - totalCosts - totalNotCollected),
    jobsInMonth: jobs.length,
    jobsMissingCostData,
    jobsMissingCommission,
  }
}

export function jobMonthKey(job: JobEconomicsRow): string {
  const raw = job.sale_date || job.created_at
  return raw.slice(0, 7)
}
