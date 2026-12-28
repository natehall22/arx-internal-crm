import { DATASETS, columnOf, type DatasetKey } from '@/lib/reporting/catalog'
import type { ReportSpec } from '@/lib/reporting/report-spec'

export type ReportTemplate = {
  key: string
  title: string
  group: 'Sales' | 'Money' | 'Field' | 'Pipeline' | 'Payroll' | 'Jobs'
  blurb: string
  /** The line under the title when `blurb` is too long to show whole; `blurb` then sits under "How this is counted". */
  short?: string
  chart: 'bar' | 'line' | 'none'
  /** Finance-only: needs cost, margin or pay. Hidden from everyone else. */
  finance?: boolean
  spec: ReportSpec
}

const base = (dataset: DatasetKey, over: Partial<ReportSpec>): ReportSpec => ({
  dataset, mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: '90d' }, filters: [], sortDesc: true, ...over,
})

/** Every column a spec reads: grouping, figures, sorting, filters and the two halves of its ratios. */
export function specColumns(spec: ReportSpec): string[] {
  const ds = DATASETS[spec.dataset]
  return [
    spec.groupBy && !spec.groupBy.startsWith('@') ? spec.groupBy : null,
    'column' in spec.metric ? spec.metric.column : null,
    ...(spec.alsoSum ?? []),
    spec.sortBy ?? null,
    ...spec.filters.map((f) => f.column),
    ...(spec.alsoRatio ?? []).flatMap((k) => { const r = (ds.ratios ?? []).find((x) => x.key === k); return r ? [r.numerator, r.denominator] : [] }),
  ].filter(Boolean) as string[]
}

/** True when the spec reads a finance-only dataset or any sensitive (money / cost / margin / pay) column. */
export function specTouchesFinancials(spec: ReportSpec, scope?: 'own' | 'team' | 'region' | 'all'): boolean {
  const ds = DATASETS[spec.dataset]
  if (ds.financeOnly) return true
  const used = specColumns(spec)
  // With scope 'own', a sale price on the viewer's own deals does not count (see DatasetColumn.own).
  return used.some((k) => { const col = columnOf(ds, k); return !!col?.sensitive && !(col.own && scope === 'own') })
}

const PROFIT_BY_NAME = 'jobs, sold, costs, profit before commission and what is still owed. Profit and margin are finished jobs only; jobs still running are profit so far. A job with no costs entered is counted, never shown as profit. Margin is profit ÷ sale price. Includes sales tax charged in the price.'
const PROFIT_SHORT = 'Finished jobs show profit. Open jobs show profit so far. Both use recorded costs only, before commission.'
const profitByName = (filters: ReportSpec['filters']): ReportSpec =>
  base('jobs', { groupBy: 'customer', metric: { kind: 'sum', column: 'job_price' }, alsoSum: ['cost_total', 'profit_before_commission', 'profit_so_far', 'balance_due', 'no_costs'], alsoRatio: ['margin'], date: { preset: 'all' }, filters: [{ column: 'status', op: 'neq', value: 'cancelled' }, ...filters] })

const RAW_TEMPLATES: ReportTemplate[] = [
  { key: 'sales-by-closer', title: 'Sales by closer', group: 'Sales', blurb: 'Signed sales per closer.', chart: 'bar',
    spec: base('sales', { groupBy: 'closer', metric: { kind: 'sum', column: 'amount' } }) },
  { key: 'sales-by-setter', title: 'Sales by setter', group: 'Sales', blurb: 'Signed sales per setter.', chart: 'bar',
    spec: base('sales', { groupBy: 'setter', metric: { kind: 'sum', column: 'amount' } }) },
  { key: 'sales-by-month', title: 'Sales by month', group: 'Sales', blurb: 'Signed sales over time.', chart: 'line',
    spec: base('sales', { groupBy: '@month', metric: { kind: 'sum', column: 'amount' }, date: { preset: 'ytd' }, sortDesc: false }) },
  { key: 'sales-by-source', title: 'Sales by lead source', group: 'Sales', blurb: 'Where sold jobs came from.', chart: 'bar',
    spec: base('sales', { groupBy: 'job_source', metric: { kind: 'sum', column: 'amount' } }) },
  { key: 'recurring-sales-by-closer', title: 'Recurring sales (est.) by salesperson', group: 'Sales', short: 'Estimated value of approved recurring service, by salesperson.', blurb: 'Approved recurring service per salesperson: first-season estimate for plans, term total for membership packages. Not included in Sales.', chart: 'bar',
    spec: base('recurring_sales', { groupBy: 'closer', metric: { kind: 'sum', column: 'amount' } }) },
  { key: 'self-gen-sales', title: 'Self-generated vs set sales', group: 'Sales', blurb: 'Sales the closer found themself vs got from a setter.', chart: 'bar',
    spec: base('sales', { groupBy: 'is_self_generated', metric: { kind: 'sum', column: 'amount' } }) },
  { key: 'sold-rate-by-closer', title: 'Sold % by closer', group: 'Pipeline', blurb: 'Share of inspected homes that sold, per closer.', chart: 'bar',
    spec: base('opportunities', { groupBy: 'closer', metric: { kind: 'rate', column: 'is_sold' } }) },
  { key: 'sold-rate-by-setter', title: 'Close rate by setter', group: 'Pipeline', blurb: 'Share of a setter’s inspected homes that sold.', chart: 'bar',
    spec: base('opportunities', { groupBy: 'setter', metric: { kind: 'rate', column: 'is_sold' } }) },
  { key: 'pipeline-by-stage', title: 'Pipeline by stage', group: 'Pipeline', blurb: 'Opportunities in each stage.', chart: 'bar',
    spec: base('opportunities', { groupBy: 'pipeline_stage', date: { preset: 'all' } }) },
  { key: 'sits-by-closer', title: 'Sits by closer', group: 'Field', blurb: 'Inspections that happened, per closer (same count as the dashboard).', chart: 'bar',
    spec: base('sits', { groupBy: 'closer' }) },
  { key: 'sets-by-setter', title: 'Inspections set by setter', group: 'Field', blurb: 'Inspections booked, per setter (same count as the dashboard).', chart: 'bar',
    spec: base('inspection_sets', { groupBy: 'setter' }) },
  { key: 'completed-rate-by-closer', title: 'Appointments completed % by closer', group: 'Field', blurb: 'Share of appointments marked completed (cancelled ones left out). Not the goals-scorecard sit count.', chart: 'bar',
    spec: base('appointments', { groupBy: 'closer', metric: { kind: 'rate', column: 'was_completed' }, filters: [{ column: 'was_cancelled', op: 'is_false' }] }) },
  { key: 'appointments-by-type', title: 'Appointments by type', group: 'Field', blurb: 'What kinds of appointments are being run.', chart: 'bar',
    spec: base('appointments', { groupBy: 'appointment_type' }) },
  { key: 'doors-by-rep', title: 'Doors knocked by rep', group: 'Field', blurb: 'Doors per canvasser.', chart: 'bar',
    spec: base('canvass_doors', { groupBy: 'rep', date: { preset: '7d' } }) },
  { key: 'doors-by-result', title: 'Door results', group: 'Field', blurb: 'What happened at the door.', chart: 'bar',
    spec: base('canvass_doors', { groupBy: 'disposition', date: { preset: '30d' } }) },
  { key: 'doors-by-week', title: 'Doors by week', group: 'Field', blurb: 'Door volume over time.', chart: 'line',
    spec: base('canvass_doors', { groupBy: '@week', sortDesc: false }) },
  { key: 'leads-by-source', title: 'Leads by source', group: 'Pipeline', blurb: 'Where leads come from.', chart: 'bar',
    spec: base('leads', { groupBy: 'source' }) },
  { key: 'payments-by-month', title: 'Money collected by month', group: 'Money', blurb: 'Payments received (pending ones included).', chart: 'line',
    spec: base('payments', { groupBy: '@month', metric: { kind: 'sum', column: 'amount' }, date: { preset: 'ytd' }, sortDesc: false }) },
  { key: 'revenue-by-month', title: 'Revenue by month', group: 'Money', blurb: 'Billed and collected each month, jobs and service work together, with each kind split out. No dollar is counted twice.', chart: 'line',
    spec: base('revenue', { groupBy: '@month', metric: { kind: 'sum', column: 'billed' }, alsoSum: ['collected', 'billed_jobs', 'billed_service', 'collected_jobs', 'collected_service'], date: { preset: 'ytd' }, sortDesc: false }) },
  { key: 'revenue-by-service', title: 'Revenue by service', group: 'Money', blurb: 'What was billed, by service (plan type, trade or job type). Sales tax added on an invoice shows as its own line; a signed price includes sales tax charged in it.', chart: 'bar',
    spec: base('revenue', { groupBy: 'service', metric: { kind: 'sum', column: 'billed' }, date: { preset: 'ytd' }, filters: [{ column: 'entry', op: 'eq', value: 'Billed' }] }) },
  { key: 'revenue-by-category', title: 'Revenue by category', group: 'Money', short: 'What was billed, by customer or job category.', blurb: 'What was billed for Residential, Commercial, New build and your other categories (a customer’s category, or the job’s own when it differs). Blank = no category set yet.', chart: 'bar',
    spec: base('revenue', { groupBy: 'category', metric: { kind: 'sum', column: 'billed' }, date: { preset: 'ytd' }, filters: [{ column: 'entry', op: 'eq', value: 'Billed' }] }) },
  { key: 'ar-aging', title: 'Balance on sold jobs, by age', group: 'Money', blurb: 'What is still unpaid on sold jobs (billed or not yet), by how long ago the sale was made.', chart: 'bar',
    spec: base('jobs', { groupBy: 'aging_bucket', metric: { kind: 'sum', column: 'balance_due' }, date: { preset: 'all' }, filters: [{ column: 'balance_due', op: 'gt', value: 0 }] }) },
  { key: 'jobs-by-category', title: 'Jobs by category', group: 'Jobs', blurb: 'Sold jobs for each category. Blank = no category set yet.', chart: 'bar',
    spec: base('jobs', { groupBy: 'category', date: { preset: 'all' } }) },
  { key: 'jobs-by-status', title: 'Jobs by status', group: 'Jobs', short: 'Where every job stands, in the same stages as the Jobs board.', blurb: 'Where every job stands, in the same stages as the Jobs board: a job with an install date is Scheduled even if nobody changed its status, and a paused job is in the stage it goes back to.', chart: 'bar',
    spec: base('jobs', { groupBy: 'stage', date: { preset: 'all' } }) },
  { key: 'materials-status', title: 'Materials ordered vs not', group: 'Jobs', blurb: 'Jobs by materials status.', chart: 'bar',
    spec: base('jobs', { groupBy: 'materials_status', date: { preset: 'all' }, filters: [{ column: 'status', op: 'neq', value: 'cancelled' }] }) },
  { key: 'profit-by-job', title: 'Profit by job', group: 'Money', short: PROFIT_SHORT, blurb: 'Profit before commission, job by job. Finished jobs show profit, jobs still running show profit so far, and a job with no costs entered shows no profit. Includes sales tax charged in the price.', chart: 'bar', finance: true,
    spec: base('jobs', { groupBy: 'job_number', metric: { kind: 'sum', column: 'profit_before_commission' }, alsoSum: ['profit_so_far', 'job_price', 'cost_total'], date: { preset: '90d' }, filters: [{ column: 'status', op: 'neq', value: 'cancelled' }] }) },
  // One line per customer, or per builder account (offered only when the company has some). Sold less costs = profit + profit so far, once the jobs without costs are set aside.
  { key: 'profit-by-builder', title: 'Profit by builder', group: 'Money', short: PROFIT_SHORT, blurb: `Your builder accounts: ${PROFIT_BY_NAME} Tap a builder for its developments, then the jobs.`, chart: 'bar', finance: true,
    spec: profitByName([{ column: 'is_builder', op: 'is_true' }]) },
  { key: 'profit-by-customer', title: 'Profit by customer', group: 'Money', short: PROFIT_SHORT, blurb: `Every customer: ${PROFIT_BY_NAME} Tap a name to see its jobs.`, chart: 'bar', finance: true,
    spec: profitByName([]) },
  { key: 'profit-by-month', title: 'Profit by month', group: 'Money', short: PROFIT_SHORT, blurb: 'Profit before commission by the month each job sold. Jobs still running are profit so far; jobs with no costs entered are left out. Includes sales tax charged in the price.', chart: 'line', finance: true,
    spec: base('jobs', { groupBy: '@month', metric: { kind: 'sum', column: 'profit_before_commission' }, alsoSum: ['profit_so_far'], date: { preset: 'ytd' }, sortDesc: false, filters: [{ column: 'status', op: 'neq', value: 'cancelled' }] }) },
  { key: 'cost-overruns', title: 'Costliest jobs', group: 'Money', blurb: 'Jobs with the highest total cost — spot overruns.', chart: 'none', finance: true,
    spec: base('jobs', { mode: 'rows', sortBy: 'cost_total', date: { preset: '90d' }, limit: 50 }) },
  { key: 'costs-by-type', title: 'Costs by type', group: 'Money', blurb: 'Materials, labor and other costs.', chart: 'bar', finance: true,
    spec: base('job_costs', { groupBy: 'cost_type', metric: { kind: 'sum', column: 'amount' }, date: { preset: '90d' } }) },
  { key: 'profit-by-division', title: 'Profit by division', group: 'Money', short: 'Revenue billed, cost and profit for each division.', blurb: 'Revenue (billed), cost and profit for each division, with margin % (profit as a share of revenue; blank when nothing was billed). Includes sales tax charged in the price; sales tax added on an invoice is left out. Costs with no division show under No division. Revenue is booked on the sale or invoice date and cost on the day it is spent. Clocked crew time is a labor cost on its job or visit; Crew time not on work (No division) is the rest of the hourly pay the clock sent to payroll — shop and drive time and the overtime premium — dated the pay week\'s last day, so a pay week that crosses a quarter end puts it in the next quarter. Hours with no pay rate cost nothing here and are counted, so check them before trusting a margin.', chart: 'none', finance: true,
    spec: base('division_pnl', { groupBy: 'division', metric: { kind: 'sum', column: 'revenue' }, alsoSum: ['cost', 'profit', 'uncosted_hours'], alsoRatio: ['margin'], date: { preset: 'ytd' }, sortBy: '@group', sortDesc: false }) },
  { key: 'profit-by-division-and-code', title: 'Profit by division and cost code', group: 'Money', short: 'Each division’s revenue, and its cost by cost code.', blurb: 'Each division: its revenue line, then its cost by cost code. Profit adds up per division (revenue less each cost line). Includes sales tax charged in the price; sales tax added on an invoice is left out. Revenue is booked on the sale or invoice date and cost on the day it is spent. Clocked crew time is the Labor line of its job or visit; Crew time not on work (No division) is the rest of the clock\'s hourly pay, dated the pay week\'s last day, so a pay week that crosses a quarter end puts it in the next quarter. Crew hours not costed — no pay rate shows hours that cost nothing because the person has no pay rate.', chart: 'none', finance: true,
    spec: base('division_pnl', { groupBy: 'division_line', metric: { kind: 'sum', column: 'revenue' }, alsoSum: ['cost', 'profit', 'uncosted_hours'], date: { preset: 'ytd' }, sortBy: '@group', sortDesc: false }) },
  // Insurance claims (the datasets are offered only with the insurance switch on and migration 202612010131 applied).
  { key: 'claims-by-stage', title: 'Claims by stage', group: 'Pipeline', blurb: 'How many insurance claims sit in each stage right now, in claim order.', chart: 'bar', // roofing-ok: insurance-gated
    spec: base('insurance_claims', { groupBy: 'stage', date: { preset: 'all' }, sortBy: '@group', sortDesc: false }) },
  { key: 'insurer-money-outstanding', title: 'Insurer money outstanding', group: 'Money', blurb: 'What each insurance company still owes, and what homeowners still owe on those claims.', chart: 'bar', finance: true, // roofing-ok: insurance-gated
    spec: base('insurance_claims', { groupBy: 'insurer', metric: { kind: 'sum', column: 'carrier_outstanding' }, alsoSum: ['homeowner_outstanding'], date: { preset: 'all' } }) },
  { key: 'days-in-claim-stage', title: 'Days in each claim stage', group: 'Pipeline', blurb: 'Average days claims stayed in each stage, finished stays and current ones (history starts the day tracking began).', chart: 'bar', // roofing-ok: insurance-gated
    spec: base('insurance_stage_history', { groupBy: 'stage', metric: { kind: 'avg', column: 'days_in_stage' }, date: { preset: 'all' }, sortBy: '@group', sortDesc: false }) },
  { key: 'supplements-requested-vs-approved', title: 'Supplements: requested vs approved', group: 'Money', blurb: 'Extra items asked of each insurance company against what they approved.', chart: 'bar', finance: true, // roofing-ok: insurance-gated
    spec: base('insurance_claims', { groupBy: 'insurer', metric: { kind: 'sum', column: 'supplement_requested' }, alsoSum: ['supplement_approved'], date: { preset: 'all' } }) },
  { key: 'payroll-by-week', title: 'Payroll by pay date', group: 'Payroll', blurb: 'Gross pay per pay period.', chart: 'bar', finance: true,
    spec: base('payroll_lines', { groupBy: 'period_label', metric: { kind: 'sum', column: 'gross_amount' }, date: { preset: 'all' } }) },
  { key: 'payroll-by-person', title: 'Pay by person', group: 'Payroll', blurb: 'Gross pay per person.', chart: 'bar', finance: true,
    spec: base('payroll_lines', { groupBy: 'person', metric: { kind: 'sum', column: 'gross_amount' }, date: { preset: 'all' } }) },
  { key: 'referrals-by-partner', title: 'Referrals by partner', group: 'Pipeline', blurb: 'Opportunities each referral partner sent.', chart: 'bar',
    spec: base('referral_partners', { groupBy: 'name', metric: { kind: 'sum', column: 'referred_opportunities' }, date: { preset: 'all' } }) },
]

/** The `finance` flag is DERIVED from what the template reads, so a new template can never forget it. */
export const REPORT_TEMPLATES: ReportTemplate[] = RAW_TEMPLATES.map((t) => ({ ...t, finance: t.finance || specTouchesFinancials(t.spec) }))

export function templateByKey(key: string): ReportTemplate | undefined {
  return REPORT_TEMPLATES.find((t) => t.key === key)
}
