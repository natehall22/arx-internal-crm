import type { JobStatus } from '@/lib/job-status'
import type { JobCostSummary } from '@/lib/job-cost-ledger'
import type { JobCatchUpResult } from '@/lib/job-catch-up'

export type { JobStatus }

/** Shape used by /ops board + list (subset of production_jobs + joins). */
export interface OpsBoardJob {
  /** "Rolled N×", all the job's crews together; only where rolls are on and only when above 0. */
  roll_count?: number
  id: string
  project_id: string
  job_number: string
  status: JobStatus
  job_type: string
  /** The trades on the job, with the company's labels (lib/job-trades-db.ts enrichJobsWithTrades). */
  trades?: { slug: string; label: string }[]
  address_text: string
  property_id?: string | null
  /** The job's saved pin, for its Map button. */
  lat?: number | null
  lng?: number | null
  /** Set when the job's property is a lot in a builder's development (lib/lot-jobs-queue.ts enrichJobsWithDevelopment). */
  development?: { name: string; key: string; lot: string | null; /** The property's owner (builder) — what /ops/developments filters by. */ customerId?: string | null } | null
  sale_amount: number | null
  /** Explicit job owner (production_jobs.owner_user_id); undefined = the column is not there yet. The board falls back to the company default (lib/ops-groups.ts effectiveOwnerId). */
  owner_user_id?: string | null
  sold_squares?: number | null
  measured_squares?: number | null
  sold_waste_percent?: number | null
  /** Set when sold_squares came from roof_measurements (proposal + project legacy had nothing). */
  sold_squares_from_measure?: boolean
  dealer_fee_amount?: number | null
  /** Job cost ledger summary (lib/job-cost-ledger.ts); absent when redacted or unavailable. */
  job_costs?: JobCostSummary | null
  /** What the job sold for or has billed (lib/job-invoice-tax.ts jobRevenueDollars): the price its profit is worked out from. Goes with the costs gate. */
  job_price?: number | null
  sale_date: string | null
  cancelled_at?: string | null
  cancellation_reason?: string | null
  cancellation_notes?: string | null
  scheduled_date: string | null
  started_at?: string | null
  completed_at?: string | null
  materials_status: string
  /** false = this job has no materials step (a non-roofing job that sold nothing needing an order); left out = it has one (lib/job-materials-need.ts). */
  needs_materials?: boolean
  permit_status: string
  priority: string
  /** Work category slug that counts for this job (its own override, else the customer's); null = not set (lib/categories.ts). */
  effective_category?: string | null
  assigned_crew?: { id: string; name: string; color: string } | null
  assigned_sub?: { id: string; company_name: string } | null
  customer?: { id: string; name: string; phone: string } | null
  salesperson?: { id: string; full_name: string } | null
  project?: {
    id: string
    opportunity_id?: string | null
    scope_of_work: string | null
    product_summary: string | null
    ops_notes?: string | null
    sold_roof_squares?: number | null
    permits_status?: string | null
    install_date?: string | null
    project_review?: unknown
    customers?: unknown
    leads?: unknown
  } | null
  collected_cents?: number
  /** Inputs of the one paid-in-full rule (lib/job-status.ts BoardJobCollectionFields); set by the /ops page and /api/ops/jobs. */
  allow_close_with_balance?: boolean | null
  close_balance_by?: string | null
  close_balance_at?: string | null
  /** Newest money-in date on the job (job_payments.paid_at, pending ones left out); with close_balance_at it dates a collected job's close-out. */
  last_payment_at?: string | null
  invoice_tax_cents?: number | null
  tm_invoiced_cents?: number | null
  tm_pending?: boolean | null
  /** When set, ops marked this job as sent to payroll */
  payroll_sent_at?: string | null
  /** Job catch-up line (lib/job-catch-up.ts); only present when the org has it switched on. */
  catch_up?: JobCatchUpResult | null
}
