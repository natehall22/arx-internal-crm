import { statusPillClass } from '@/lib/status'
export type InvoiceStatus = 'draft' | 'sent' | 'partially_paid' | 'paid' | 'void'
/** 'service' = recurring service billed to a customer without a job (migration 202611110060). */
export type InvoiceKind = 'deposit' | 'final' | 'standard' | 'service'

export interface JobInvoice {
  /** Imported invoices only: paid in the old system before the import (not a payment row). See paidCents(). */
  paid_outside_cents?: number | null
  id: string
  /** NULL = an invoice without a job (recurring service): customer_id is set instead (migration 202611110060). */
  job_id: string | null
  /** Set by trigger from the job (job invoices) or by the writer (invoices without a job); NULL before migration 202611100040. */
  org_id?: string | null
  customer_id?: string | null
  property_id?: string | null
  invoice_number: string
  invoice_kind: InvoiceKind
  status: InvoiceStatus
  issued_at: string | null
  due_at: string | null
  sent_at: string | null
  sent_to_email: string | null
  subtotal_cents: number
  /** Sales tax (lib/sales-tax.ts); null before migration 202611110040 or on invoices never recalculated since. */
  taxable_subtotal_cents?: number | null
  tax_cents?: number | null
  tax_lines?: unknown
  total_cents: number
  notes: string | null
  public_note: string | null
  internal_note: string | null
  created_at: string
  created_by: string | null
  voided_at: string | null
  void_reason: string | null
  pdf_path: string | null
  /** The customer's PO number printed on the invoice (migration 202611300180); defaults from the job. */
  customer_po?: string | null
  /** The master invoice (invoice_batches) this job invoice is grouped under, if any. */
  batch_id?: string | null
  /** The funding plan line this invoice bills (migration 202612290100), if any. */
  funding_line_id?: string | null
}

export const INVOICE_NOTE_TEMPLATES = {
  deposit: 'Remaining balance due at installation.',
  final: 'Payment due upon completion.',
  net7: 'Payment due within 7 days of invoice date.',
  net14: 'Payment due within 14 days of invoice date.',
  due_upon_completion: 'Payment due upon completion of work.',
} as const

export type InvoiceNoteTemplate = keyof typeof INVOICE_NOTE_TEMPLATES

export interface JobInvoiceItem {
  id: string
  invoice_id: string
  description: string
  qty: number
  unit_price_cents: number
  line_total_cents: number
  sort_order: number
  /** Sales tax: true = taxed at the company's rates; null/false = not taxed. */
  taxable?: boolean | null
  /** Service lines (migration 202611110060): the visit billed, the day of the work, a monthly plan's month. */
  work_order_id?: string | null
  service_date?: string | null
  service_plan_id?: string | null
  billing_month?: string | null
  /** null = each; 'hour' = time & materials (qty = hours, unit_price_cents = hourly rate). */
  unit?: InvoiceItemUnit | null
  /** A builder's lot: the work line this item bills (read-only on the draft; change it on the lot's work list). */
  lot_work_line_id?: string | null
  created_at: string
}

export type InvoiceItemUnit = 'hour'

export interface InvoicePayment {
  id: string
  invoice_id: string
  job_payment_id: string
  applied_cents: number
  created_at: string
  created_by: string | null
}

export interface InvoiceWithItems extends JobInvoice {
  items: JobInvoiceItem[]
  payments: InvoicePayment[]
  applied_cents: number
  balance_cents: number
}

export interface InvoiceItemInput {
  description: string
  qty?: number
  unit_price_cents: number
  sort_order?: number
  taxable?: boolean
  /** Hours line: qty = hours, unit_price_cents = rate; service_date = the day worked. */
  unit?: InvoiceItemUnit | null
  service_date?: string | null
  /** The lot work line this item bills (lib/lot-work.ts). Such an item is read-only on the invoice: change it on the lot's work list. */
  lot_work_line_id?: string | null
}

export interface InvoiceBalance {
  total_cents: number
  applied_cents: number
  balance_cents: number
  is_paid: boolean
}

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  void: 'Void',
}

/**
 * The status words to show. A sent / partly paid invoice that owes $0 by THE balance rule (lib/invoice-balance.ts: its job is
 * paid in full, the money was recorded on the job) reads "Paid (job collected)", never "Sent" beside $0 owed.
 * `balanceCents` = that rule's owed figure; leave it out where it is not known.
 * `emailedTo` = the invoice's sent_to_email: 'sent' is stamped on every issue, so with no address nothing was emailed.
 * Words only; leave it out where the address was not read.
 */
export function invoiceStatusLabel(status: InvoiceStatus, balanceCents?: number | null, emailedTo?: string | null): string {
  if ((status === 'sent' || status === 'partially_paid') && balanceCents != null && balanceCents <= 0) return 'Paid (job collected)'
  if (status === 'sent' && emailedTo !== undefined && !emailedTo?.trim()) return 'Ready, not emailed'
  return INVOICE_STATUS_LABELS[status] ?? status
}

/** Colour to match invoiceStatusLabel (paid-by-the-job reads as paid). */
export function invoiceStatusColor(status: InvoiceStatus, balanceCents?: number | null): string {
  if ((status === 'sent' || status === 'partially_paid') && balanceCents != null && balanceCents <= 0) return INVOICE_STATUS_COLORS.paid
  return INVOICE_STATUS_COLORS[status]
}

export const INVOICE_STATUS_COLORS = Object.fromEntries(
  (['draft', 'sent', 'partially_paid', 'paid', 'void'] as const).map((s) => [s, statusPillClass('invoice', s)])
) as Record<InvoiceStatus, string>

export const INVOICE_KIND_LABELS: Record<InvoiceKind, string> = {
  deposit: 'Deposit',
  final: 'Final',
  standard: 'Standard',
  service: 'Service',
}

export interface DepositInfo {
  hasDeposit: boolean
  depositPayments: Array<{ id: string; amount_cents: number }>
  totalDepositCents: number
  saleAmountCents: number
  requiredDepositCents: number
  hasActiveDepositInvoice: boolean
  appliedDepositCents: number
}
