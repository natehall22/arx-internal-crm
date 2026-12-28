import { CHANGE_ORDER_SALE_TYPE } from '@/lib/reporting/sale-rows'
/**
 * What can be reported on. Every dataset is a SQL view (supabase/migrations/202610220010_reporting_views.sql) —
 * the view is where a metric is DEFINED; this file only names it for people and says who may see it.
 * Plain names for the owner, not table names.
 */
/** 'percent' is only the type of a computed ratio column (`Dataset.ratios`); no stored column uses it. */
export type ColumnType = 'text' | 'number' | 'money' | 'date' | 'bool' | 'percent'

export type DatasetColumn = {
  key: string
  label: string
  type: ColumnType
  /** Money / margin / pay / cost: needs reports:financials. Hidden from everyone else, in rows, filters, grouping and exports. Every 'money' column is sensitive. */
  sensitive?: boolean
  /** A sale PRICE on the viewer's own deals: visible without reports:financials when the viewer's scope is 'own'. */
  own?: boolean
  /** Added to the view by a later migration (its file name): until it is applied the runner reads the rest and this column is blank. */
  pendingMigration?: string
  /** Worked out by the runner, not read from the view (lib/reporting/job-profit.ts): filtered and totalled in code, blank when unknown. */
  computed?: boolean
  /** Used by ratios and ready-made reports only: never offered in a list, a filter or "Group by". */
  hidden?: boolean
}

export type DatasetRatio = { key: string; label: string; numerator: string; denominator: string }

export type Dataset = {
  key: DatasetKey
  label: string
  description: string
  view: string
  columns: DatasetColumn[]
  /** Date used by the date-range filter and by "by month/week" grouping. */
  dateColumn: string
  /** The date column holds a calendar DATE (no time of day), not a timestamp: a caller passing exact bounds gives YYYY-MM-DD. */
  dateColumnIsDay?: boolean
  /** Column holding the user a row "belongs to"; used to scope own/team/region viewers. null = company-level data. */
  ownerColumn: string | null
  /** Unique id column; keeps paging stable. */
  idColumn: string
  /** Whole dataset is finance-only (pay, costs). */
  financeOnly?: boolean
  /** Ratios of two summed columns (e.g. margin = profit / revenue), offered beside a sum metric as `spec.alsoRatio`. Blank, never 0, when the denominator totals 0. */
  ratios?: DatasetRatio[]
  /** Column whose smallest value in a group orders the groups when a summary asks for sortBy '@group' (default: the group name). */
  groupSortColumn?: string
  /** The view is written (supabase/migrations) but not applied yet: the dataset is not offered and cannot be run. Remove the flag when the migration is applied. */
  viewPending?: boolean
  /**
   * Rows that adjust DOLLARS but are not an item of their own (a signed change order in Sales): they add to sums (and summed
   * extras / ratios) but never to a count, an average's count or a rate, and a group made only of them is not a count group.
   * Matched on `column` = `value` (a column every row has, so it works before the migration that adds such rows). `flagColumn`
   * (a `pendingMigration` column) is always read, so the runner warns loudly while that migration is not applied.
   */
  adjustment?: { column: string; value: string; flagColumn?: string }
}

export const DATASET_KEYS = [
  'jobs', 'sales', 'payments', 'invoices', 'revenue', 'job_costs', 'payroll_lines', 'canvass_doors', 'appointments', 'leads',
  'opportunities', 'referral_partners', 'inspection_sets', 'sits', 'instant_estimate_accuracy', 'recurring_sales', 'visits', 'time', 'division_pnl', 'insurance_claims', 'insurance_stage_history',
] as const
export type DatasetKey = (typeof DATASET_KEYS)[number]

const c = (key: string, label: string, type: ColumnType = 'text', sensitive = false, own = false): DatasetColumn => ({ key, label, type, ...(sensitive || type === 'money' ? { sensitive: true } : {}), ...(own ? { own: true } : {}) })

export const DATASETS: Record<DatasetKey, Dataset> = {
  jobs: {
    idColumn: 'job_id', key: 'jobs', label: 'Jobs', description: 'Every sold job with its cost, money collected and profit before commission.',
    view: 'rpt_jobs', dateColumn: 'sale_date', dateColumnIsDay: true, ownerColumn: 'salesperson_id',
    columns: [
      c('job_number', 'Job #'), c('status', 'Status'), c('job_type', 'Job type'), c('address', 'Address'),
      c('job_source', 'Lead source'), c('sale_date', 'Sale date', 'date'), c('completed_at', 'Completed', 'date'),
      c('scheduled_date', 'Install date', 'date'), c('materials_status', 'Materials'), c('permit_status', 'Permit'),
      c('salesperson', 'Salesperson'), c('sale_amount', 'Sale amount', 'money', false, true), c('collected', 'Collected', 'money'),
      c('balance_due', 'Balance due', 'money'), c('aging_bucket', 'Age of the sale', 'text', true), c('days_since_sale', 'Days since sale', 'number'),
      // Costs and profit follow the ONE rule for known costs (lib/job-cost-state.ts): blank until costs are entered, and work still
      // running is "Profit so far". Both are before commission.
      c('dealer_fee', 'Lender fee', 'money', true), { ...c('cost_total', 'Total cost', 'money', true), computed: true },
      { ...c('profit_before_commission', 'Profit before commission', 'money', true), computed: true }, { ...c('profit_so_far', 'Profit before commission so far', 'money', true), computed: true },
      { ...c('cost_state', 'Cost status', 'text', true), computed: true }, c('category', 'Category'),
      { ...c('customer', 'Customer'), pendingMigration: '202612160130_rpt_jobs_customer' },
      // Not money: the Jobs board's own group, and the builder's lot (lib/reporting/job-place.ts).
      { ...c('stage', 'Stage'), computed: true }, { ...c('development', 'Development'), computed: true }, { ...c('lot', 'Lot'), computed: true }, { ...c('is_builder', 'Builder account', 'bool'), computed: true },
      // What the job sold for plus what was billed on top (lot work) or by the hour: the profit tracker's revenue figure.
      { ...c('job_price', 'Sold', 'money', true), computed: true }, { ...c('price_finished', 'Sold, finished jobs', 'money', true), computed: true, hidden: true },
      { ...c('no_costs', 'Jobs without costs', 'number', true), computed: true, hidden: true },
    ],
    // Margin = profit before commission / price, FINISHED jobs with costs only (the dashboard's Profit and margin card; blank, never 0, with none).
    ratios: [{ key: 'margin', label: 'Margin %', numerator: 'profit_before_commission', denominator: 'price_finished' }],
  },
  sales: {
    idColumn: 'contract_id', key: 'sales', label: 'Sales', description: 'Signed sale agreements and door soft wash sales, credited to the closer (and setter), plus signed change orders (their dollar change, on the day signed; never counted as a sale). Filter or group by "Soft wash sale" or "Change order" to split them.',
    view: 'rpt_sales', dateColumn: 'signed_at', ownerColumn: 'closer_user_id',
    // "Sold" includes signed change orders (owner, Nathan 2026-12-22): their rows add dollars, never a sale to a count.
    adjustment: { column: 'agreement_type', value: CHANGE_ORDER_SALE_TYPE, flagColumn: 'is_change_order' },
    columns: [
      c('signed_at', 'Signed', 'date'), c('address', 'Address'), c('amount', 'Sale amount', 'money', false, true), c('agreement_type', 'Type'),
      c('payment_method', 'Payment method'), c('closer', 'Closer'), c('setter', 'Setter'), c('job_source', 'Lead source'),
      c('is_self_generated', 'Self-generated', 'bool'),
      // Door soft wash sales count as full sales; this ONE field splits them out (filter Yes / No, group by it, CSV).
      { ...c('is_soft_wash', 'Soft wash sale', 'bool'), pendingMigration: '202612210100_heat_metric_prize' },
      { ...c('is_change_order', 'Change order', 'bool'), pendingMigration: '202612220700_rpt_sales_change_orders' },
    ],
  },
  recurring_sales: {
    idColumn: 'approval_id', key: 'recurring_sales', label: 'Recurring sales (est.)',
    description: 'Approved recurring service (an estimate, not signed contract money: first season for plans, the term total for membership packages), credited to the salesperson. Never part of Sales.',
    view: 'rpt_recurring_sales', dateColumn: 'signed_at', ownerColumn: 'closer_user_id',
    columns: [
      c('signed_at', 'Approved', 'date'), c('address', 'Address'), c('amount', 'Estimate (first season / package term)', 'money', false, true), c('agreement_type', 'Type'),
      c('closer', 'Salesperson'), c('setter', 'Lead found by'), c('job_source', 'Lead source'), c('is_self_generated', 'Self-generated', 'bool'),
    ],
  },
  payments: {
    idColumn: 'payment_id', key: 'payments', label: 'Payments', description: 'Money received on jobs.',
    view: 'rpt_payments', dateColumn: 'paid_at', dateColumnIsDay: true, ownerColumn: null, financeOnly: true,
    columns: [
      c('job_number', 'Job #'), c('paid_at', 'Paid', 'date'), c('amount', 'Amount', 'money'), c('payment_type', 'Type'),
      c('method', 'Method'), c('funding_status', 'Funding'),
    ],
  },
  invoices: {
    idColumn: 'invoice_id', key: 'invoices', label: 'Service invoices', description: 'Issued invoices for recurring and one-off service (not job invoices): billed, paid, owed, how late.',
    view: 'rpt_invoices', dateColumn: 'invoice_date', dateColumnIsDay: true, ownerColumn: null, financeOnly: true,
    columns: [
      c('invoice_number', 'Invoice #'), c('customer', 'Customer'), c('property', 'Property'), c('status', 'Status'), c('invoice_date', 'Invoice date', 'date'),
      c('due_at', 'Due', 'date'), c('subtotal', 'Subtotal', 'money'), c('tax', 'Sales tax', 'money'), c('total', 'Total', 'money'), c('paid', 'Paid', 'money'),
      c('balance_due', 'Unpaid invoices', 'money'), c('days_overdue', 'Days late', 'number'), c('aging_bucket', 'How late'), c('category', 'Category'),
    ],
  },
  revenue: {
    idColumn: 'revenue_id', key: 'revenue', label: 'Revenue', description: 'Gross revenue: what was billed (job contracts including sales tax charged in the price, and service invoices with their sales tax on its own line) and what was collected (every payment, refunds taken off). A dollar is never counted twice.',
    view: 'rpt_revenue', dateColumn: 'event_date', dateColumnIsDay: true, ownerColumn: null, financeOnly: true,
    columns: [
      c('event_date', 'Date', 'date'), c('work_type', 'Kind of work'), c('entry', 'Billed or collected'), c('service', 'Service'), c('trade', 'Trade'),
      c('reference', 'Job / invoice #'), c('customer', 'Customer'), c('billed', 'Billed', 'money'), c('collected', 'Collected', 'money'),
      c('billed_jobs', 'Billed: jobs', 'money'), c('billed_service', 'Billed: service', 'money'),
      c('collected_jobs', 'Collected: jobs', 'money'), c('collected_service', 'Collected: service', 'money'), c('category', 'Category'),
    ],
  },
  visits: {
    idColumn: 'visit_id', key: 'visits', label: 'Service visits', description: 'Every service-plan visit on the day it sits on: done, skipped and billed, per crew and plan.',
    view: 'rpt_visits', dateColumn: 'visit_date', dateColumnIsDay: true, ownerColumn: null,
    columns: [
      c('visit_date', 'Day', 'date'), c('status', 'Status'), c('is_done', 'Done', 'bool'), c('is_skipped', 'Skipped', 'bool'), c('skip_reason', 'Skip reason'),
      c('trade', 'Trade'), c('crew', 'Crew'), c('plan', 'Plan'), c('customer', 'Customer'), c('is_billed', 'Billed', 'bool'), c('rolls', 'Times rolled', 'number'),
    ],
  },
  time: {
    idColumn: 'entry_id', key: 'time', label: 'Clocked time', description: 'Finished work time on the crew clock, per person, crew, job and day (a clock still running is not counted yet).',
    // Near-pay data (who worked how long): finance-only, like payroll lines.
    view: 'rpt_time', dateColumn: 'work_date', dateColumnIsDay: true, ownerColumn: null, financeOnly: true,
    columns: [
      c('work_date', 'Day', 'date'), c('person', 'Person'), c('crew', 'Crew'), c('job_number', 'Job #'), c('visit_number', 'Visit #'), c('hours', 'Hours', 'number'),
    ],
  },
  division_pnl: {
    idColumn: 'pnl_id', key: 'division_pnl', label: 'Profit by division',
    description: 'Revenue (billed: issued invoices without the sales tax added on them, and signed prices including sales tax charged in the price) and cost (live job cost lines by cost code, plus clocked crew time on visits with no job) for each division, which is the trade of the job or visit. Anything not tied to a trade is under No division. Clocked hours of people with no pay rate cost nothing and are counted in Hours with no pay rate. Crew time not on work (No division) is the hourly pay the time clock sent to payroll less the crew time costed to jobs and visits, dated the pay week\'s last day, so a pay week that crosses a quarter end puts it in the next quarter. A week with crew labor costed but no clock pay yet shows a negative Crew time not on work. Revenue is booked on the sale or invoice date and cost on the day it is spent.',
    view: 'rpt_division_pnl', dateColumn: 'entry_date', dateColumnIsDay: true, ownerColumn: null, financeOnly: true, groupSortColumn: 'sort_key',
    columns: [
      c('entry_date', 'Date', 'date'), c('division', 'Division'), c('line', 'Line (Revenue or cost code)'), c('division_line', 'Division and line'), c('sort_key', 'Sort order'),
      c('revenue', 'Revenue', 'money'), c('cost', 'Cost', 'money'), c('profit', 'Profit before commission', 'money'),
      // Added by migration 202612050111: until it is applied the report runs without it (blank = 0 hours).
      { ...c('uncosted_hours', 'Hours with no pay rate', 'number'), pendingMigration: '202612050111_rpt_division_pnl_crew_labor' },
    ],
    ratios: [{ key: 'margin', label: 'Margin %', numerator: 'profit', denominator: 'revenue' }],
  },
  // Insurance claims (migration 202612010131, NOT applied: viewPending). Stage counts and days are open to anyone who can run reports;
  // the money columns are 'money' type, so only people with reports:financials see them. Offered only when the insurance switch is on.
  insurance_claims: {
    idColumn: 'job_id', key: 'insurance_claims', label: 'Insurance claims', // roofing-ok: insurance-gated
    description: 'One row per insurance job: its stage, days in the stage, the insurance company, what the carrier and the homeowner still owe, and supplements requested and approved.', // roofing-ok: insurance-gated
    view: 'rpt_insurance_claims', dateColumn: 'stage_entered_on', dateColumnIsDay: true, ownerColumn: null, groupSortColumn: 'stage_sort', viewPending: true,
    columns: [
      c('job_number', 'Job #'), c('job_status', 'Job status'), c('stage', 'Claim stage'), c('stage_sort', 'Stage order', 'number'), c('insurer', 'Insurance company'), // roofing-ok: insurance-gated
      c('stage_entered_on', 'In this stage since', 'date'), c('days_in_stage', 'Days in stage', 'number'), c('is_tracked', 'Stage date tracked', 'bool'),
      c('acv', 'ACV', 'money'), c('depreciation', 'Depreciation', 'money'), c('supplement_approved', 'Supplement approved', 'money'), c('supplement_requested', 'Supplement requested', 'money'),
      c('carrier_outstanding', 'Owed by the carrier', 'money'), c('homeowner_outstanding', 'Owed by the homeowner', 'money'), c('mortgage_check', 'Mortgage check'), // roofing-ok: insurance-gated
    ],
  },
  insurance_stage_history: {
    idColumn: 'stay_id', key: 'insurance_stage_history', label: 'Claim stage history', // roofing-ok: insurance-gated
    description: 'Every stay in a claim stage, with the days it lasted. A stay with no end is the current one. History starts the day tracking began.', // roofing-ok: insurance-gated
    view: 'rpt_insurance_stage_history', dateColumn: 'entered_on', dateColumnIsDay: true, ownerColumn: null, groupSortColumn: 'stage_sort', viewPending: true,
    columns: [
      c('job_number', 'Job #'), c('insurer', 'Insurance company'), c('stage', 'Claim stage'), c('stage_sort', 'Stage order', 'number'), c('entered_on', 'Entered', 'date'), // roofing-ok: insurance-gated
      c('left_on', 'Left', 'date'), c('days_in_stage', 'Days in stage', 'number'), c('is_current', 'Current stage', 'bool'), c('is_tracked', 'Tracked', 'bool'),
    ],
  },
  job_costs: {
    idColumn: 'cost_line_id', key: 'job_costs', label: 'Job costs', description: 'Every cost line on every job.',
    view: 'rpt_job_costs', dateColumn: 'incurred_on', dateColumnIsDay: true, ownerColumn: null, financeOnly: true,
    columns: [
      c('job_number', 'Job #'), c('description', 'Description'), c('cost_type', 'Cost type'), c('amount', 'Amount', 'money'),
      c('incurred_on', 'Date', 'date'), c('vendor', 'Vendor'), c('approved', 'Approved', 'bool'), c('source', 'Entered how'),
    ],
  },
  payroll_lines: {
    idColumn: 'payout_line_id', key: 'payroll_lines', label: 'Payroll lines', description: 'What each person is paid on each job.',
    view: 'rpt_payroll_lines', dateColumn: 'scheduled_pay_date', dateColumnIsDay: true, ownerColumn: null, financeOnly: true,
    columns: [
      c('period_label', 'Pay period'), c('period_status', 'Period status'), c('scheduled_pay_date', 'Pay date', 'date'),
      c('person', 'Person'), c('participant_role', 'Role on the job'), c('job_number', 'Job #'),
      c('gross_amount', 'Gross', 'money'), c('net_amount', 'Net', 'money'),
    ],
  },
  canvass_doors: {
    idColumn: 'knock_id', key: 'canvass_doors', label: 'Canvass doors', description: 'Every door knocked.',
    view: 'rpt_canvass_doors', dateColumn: 'knocked_at', ownerColumn: 'user_id',
    columns: [c('knocked_at', 'Knocked', 'date'), c('rep', 'Rep'), c('disposition', 'Result'), c('source', 'Source')],
  },
  appointments: {
    idColumn: 'appointment_id', key: 'appointments', label: 'Appointments', description: 'Inspections and other appointments.',
    view: 'rpt_appointments', dateColumn: 'scheduled_for', ownerColumn: 'closer_user_id',
    columns: [
      c('scheduled_for', 'When', 'date'), c('appointment_type', 'Type'), c('status', 'Status'), c('closer', 'Closer'),
      c('setter', 'Setter'), c('was_completed', 'Completed', 'bool'), c('was_cancelled', 'Cancelled', 'bool'),
    ],
  },
  leads: {
    idColumn: 'lead_id', key: 'leads', label: 'Leads', description: 'Leads and pins (bulk solar import excluded).',
    view: 'rpt_leads', dateColumn: 'created_at', ownerColumn: 'owner_user_id',
    columns: [c('created_at', 'Created', 'date'), c('status', 'Status'), c('source', 'Source'), c('canvass_disposition', 'Door result'), c('owner', 'Owner')],
  },
  opportunities: {
    idColumn: 'opportunity_id', key: 'opportunities', label: 'Opportunities', description: 'Inspected homes in the pipeline, and whether they sold.',
    view: 'rpt_opportunities', dateColumn: 'created_at', ownerColumn: 'closer_user_id',
    columns: [
      c('created_at', 'Created', 'date'), c('status', 'Status'), c('pipeline_stage', 'Stage'), c('inspection_outcome', 'Inspection result'),
      c('job_source', 'Lead source'), c('closer', 'Closer'), c('setter', 'Setter'), c('estimated_value', 'Estimated value', 'money', false, true), c('is_sold', 'Sold', 'bool'),
    ],
  },
  inspection_sets: {
    idColumn: 'appointment_id', key: 'inspection_sets', label: 'Inspections set', description: 'Inspections booked (not cancelled) — the count the dashboard and goals use.',
    view: 'rpt_inspection_sets', dateColumn: 'set_at', ownerColumn: 'setter_user_id',
    columns: [c('set_at', 'Booked', 'date'), c('scheduled_for', 'Inspection date', 'date'), c('setter', 'Setter'), c('closer', 'Closer')],
  },
  sits: {
    idColumn: 'opportunity_id', key: 'sits', label: 'Sits', description: 'Inspections that happened (latest outcome counts as a sit) — the count the dashboard and goals use.',
    view: 'rpt_sits', dateColumn: 'sat_at', ownerColumn: 'closer_user_id',
    columns: [c('sat_at', 'Sat', 'date'), c('outcome', 'Result'), c('closer', 'Closer'), c('setter', 'Setter')],
  },
  referral_partners: {
    idColumn: 'partner_id', key: 'referral_partners', label: 'Referral partners', description: 'Partners, who owns them, and what they referred.',
    view: 'rpt_referral_partners', dateColumn: 'assigned_at', ownerColumn: 'owner_user_id',
    columns: [
      c('name', 'Partner'), c('company', 'Company'), c('status', 'Status'), c('owner', 'Owner'), c('assigned_at', 'Assigned', 'date'),
      c('last_touched_at', 'Last touched', 'date'), c('referred_opportunities', 'Referrals', 'number'),
    ],
  },
  instant_estimate_accuracy: {
    idColumn: 'check_id', key: 'instant_estimate_accuracy', label: 'Instant Estimate accuracy',
    description: 'Website Instant Estimate vs trusted roof squares on real jobs (positive error = estimate read high).',
    view: 'rpt_instant_estimate_accuracy', dateColumn: 'checked_at', ownerColumn: null,
    columns: [
      c('checked_at', 'Checked', 'date'), c('address', 'Address'), c('measure_source', 'Estimate source'), c('confidence', 'Confidence'),
      c('flags', 'Flags'), c('truth_source', 'Truth source'), c('est_base_squares', 'Estimate squares (no waste)', 'number'),
      c('truth_base_squares', 'Measured squares (no waste)', 'number'), c('error_pct', 'Error %', 'number'), c('abs_error_pct', 'Abs error %', 'number'),
      c('est_squares_with_waste', 'Estimate squares (with waste)', 'number'), c('truth_squares_with_waste', 'Sold squares', 'number'),
      c('sold_error_pct', 'Error vs sold %', 'number'), c('ordered_squares', 'Ordered squares', 'number'), c('estimate_version', 'Estimate version'),
    ],
  },
}

/** Date columns that hold a plain calendar day in the views; every other date column is an instant, read in the company's time zone. */
const DAY_COLUMNS = new Set(['sale_date', 'scheduled_date', 'paid_at', 'invoice_date', 'due_at', 'event_date', 'visit_date', 'work_date', 'entry_date', 'incurred_on', 'scheduled_pay_date', 'stage_entered_on', 'entered_on', 'left_on'])
export const isDayColumn = (key: string): boolean => DAY_COLUMNS.has(key)

export function columnOf(dataset: Dataset, key: string): DatasetColumn | undefined {
  return dataset.columns.find((col) => col.key === key)
}
