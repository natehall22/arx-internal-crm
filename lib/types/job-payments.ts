export type PaymentType = 
  | 'deposit'
  | 'insurance_acv'
  | 'insurance_supplement'
  | 'deductible'
  | 'final'
  | 'other'
  | 'payment'
  | 'draw'

export type PaymentMethod = 
  | 'check'
  | 'cash'
  | 'ach'
  | 'card'
  | 'financing'
  | 'insurance'
  | 'other'

export type PaymentPayer =
  | 'homeowner'
  | 'insurance'
  | 'financing'
  | 'other'
  | 'builder'

/** See `lib/weekly-payroll/explicit-rules.ts` — cleared counts toward fully funded; pending does not. */
export type FundingStatus = 'pending' | 'cleared'

export interface JobPayment {
  id: string
  job_id: string
  paid_at: string
  amount_cents: number
  payment_type: PaymentType
  method: PaymentMethod
  payer: PaymentPayer
  note: string | null
  created_at: string
  created_by: string | null
  funding_status?: FundingStatus
  /** When set, second insert with same (job_id, idempotency_key) is a duplicate and must be rejected. */
  idempotency_key?: string | null
}

/** One sent, not fully paid invoice of a job, as Add Payment offers it (lib/job-open-invoices.ts). */
export type OpenJobInvoice = {
  id: string
  number: string
  kind: string | null
  /** The invoice's first line, to tell two invoices apart. */
  what: string | null
  dueAt: string | null
  /** What this invoice can still take. */
  openCents: number
  /** Who pays it, from what the invoice already knows. Null = it does not say: the person must pick. */
  payer: PaymentPayer | null
  /** The payment type of its insurance step, when it is one. */
  stepType: PaymentType | null
}

export interface JobPaymentSummary {
  payments: JobPayment[]
  collected_cents: number
  collected_dollars: number
  sale_amount_cents: number
  sale_amount_dollars: number
  remaining_cents: number
  remaining_dollars: number
  /** Sales tax billed on the job's invoices; included in sale_amount_cents (what must be collected). */
  invoice_tax_cents?: number
  /** A time & materials job: its invoiced total (tax included) is what it owes; null = fixed price. */
  tm_invoiced_cents?: number | null
  /** A time & materials job still being billed (draft invoice / clocked days not approved): not paid yet. */
  tm_pending?: boolean | null
  payment_count: number
  /** The invoices a payment can go on, oldest due first (the payments API). Two or more = the person picks. */
  open_invoices?: OpenJobInvoice[]
  /** Who pays when no invoice says it: the customer, or null on an insurance job (the carrier or the homeowner could). */
  default_payer?: PaymentPayer | null
  /** The unpaid invoice due soonest, and what it still owes (the payments API). Null = no invoice is waiting. */
  invoice_due?: { cents: number; kind: string | null } | null
  /** The company's Add payment choices (lib/payment-options.ts); the GET handler fills it. */
  payment_options?: { profileId: string; types: PaymentType[]; payers: PaymentPayer[]; defaultType: PaymentType }
  /** lib/job-collection.ts: payments within $0.05 of the sale amount, or super-admin forced. */
  paid_in_full?: boolean
  paid_by_payments?: boolean
  forced_paid_in_full?: boolean
  /** Old "close with balance" flag with no super admin on record — does not count as paid. */
  legacy_close_with_balance?: boolean
}

export const PAYMENT_TYPE_LABELS: Record<PaymentType, string> = {
  deposit: 'Deposit',
  insurance_acv: 'Insurance ACV',
  insurance_supplement: 'Insurance Supplement',
  deductible: 'Deductible',
  final: 'Final Payment',
  other: 'Other',
  payment: 'Payment',
  draw: 'Draw',
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  check: 'Check',
  cash: 'Cash',
  ach: 'ACH/Bank Transfer',
  card: 'Credit/Debit Card',
  financing: 'Financing',
  insurance: 'Insurance',
  other: 'Other',
}

export const PAYMENT_PAYER_LABELS: Record<PaymentPayer, string> = {
  homeowner: 'Homeowner',
  insurance: 'Insurance',
  financing: 'Financing',
  other: 'Other',
  builder: 'Builder',
}
