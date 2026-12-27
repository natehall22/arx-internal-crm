/**
 * Invoice line rules shared by the writer (lib/invoices.ts), the printed invoice and the customer email. Client-safe, pure.
 * A line is "each" (qty × price) or "hours" (time & materials: qty = hours, unit_price_cents = the hourly rate), and may
 * carry the day the work was done (service visits, hours worked). Migration 202611110060 adds `unit` / `service_date`.
 */
import { formatInTimeZone } from 'date-fns-tz'

import { formatCurrency } from '@/lib/job-payments'
import type { InvoiceItemUnit, JobInvoiceItem } from '@/lib/types/invoices'

/** How a customer paid an invoice without a job (job_payments.method CHECK allows these and more). */
export const CUSTOMER_PAYMENT_METHODS = ['cash', 'check', 'card', 'ach', 'other'] as const
export type CustomerPaymentMethod = (typeof CUSTOMER_PAYMENT_METHODS)[number]
export const CUSTOMER_PAYMENT_METHOD_LABELS: Record<CustomerPaymentMethod, string> = {
  cash: 'Cash',
  check: 'Check',
  card: 'Card',
  ach: 'Bank transfer',
  other: 'Other',
}

/**
 * THE line amount: qty × unit price in cents, the way Postgres computes it (`round(qty * unit_price_cents)` on numeric —
 * exact, half away from zero; qty is numeric(10,2)). Integer math: qty is taken to the hundredth first, so 0.69 h × $45.50
 * = 3140 (floating point gives 0.69 * 4550 = 3139.4999… → 3139). Every invoice writer, preview and SQL check agrees.
 */
export function lineTotalCents(qty: number | string | null | undefined, unitPriceCents: number | null | undefined): number {
  const hundredths = Math.round(Number(qty ?? 1) * 100)
  const cents = Math.round(Number(unitPriceCents) || 0)
  if (!Number.isFinite(hundredths)) return 0
  const exact = (hundredths * cents) / 100
  // Half away from zero (Postgres numeric round), not JavaScript's half-up toward +∞.
  return Math.sign(exact) * Math.round(Math.abs(exact))
}

/** Most hours one line may carry (a month of full days); qty is numeric(10,2). */
export const MAX_LINE_HOURS = 744

const YMD = /^\d{4}-\d{2}-\d{2}$/

/** At most 2 decimals, read the way people type them: 1.1 and 2.3 pass (1.1 * 100 is 110.00000000000001 in floating point). */
export function hasAtMost2Decimals(n: number): boolean {
  return Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6
}

export function isYmd(v: unknown): v is string {
  return typeof v === 'string' && YMD.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v
}

/** The unit / service-day columns a line write sends (only what is set), or why the line is refused. */
export function invoiceItemLineFields(item: {
  unit?: InvoiceItemUnit | string | null
  service_date?: string | null
  qty?: number | null
}): { value: { unit?: InvoiceItemUnit; service_date?: string } } | { error: string } {
  const value: { unit?: InvoiceItemUnit; service_date?: string } = {}
  if (item.unit != null && item.unit !== '') {
    if (item.unit !== 'hour') return { error: 'Unknown line unit' }
    const qty = Number(item.qty ?? 1)
    if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_LINE_HOURS) return { error: `Hours must be above 0 and at most ${MAX_LINE_HOURS}` }
    if (!hasAtMost2Decimals(qty)) return { error: 'Hours can have at most 2 decimals (e.g. 1.25)' }
    value.unit = 'hour'
  }
  if (item.service_date != null && item.service_date !== '') {
    if (!isYmd(item.service_date)) return { error: 'The work date must be a real day (YYYY-MM-DD)' }
    value.service_date = item.service_date
  }
  return { value }
}

/** "2.5 hrs" for an hours line, else the quantity exactly as stored (job invoices print as they always have). */
export function invoiceItemQtyLabel(item: Pick<JobInvoiceItem, 'qty' | 'unit'>): string {
  if (item.unit === 'hour') return `${Number(item.qty)} ${Number(item.qty) === 1 ? 'hr' : 'hrs'}`
  return String(item.qty)
}

/** "$80.00/hr" for an hours line, else the plain unit price. */
export function invoiceItemPriceLabel(item: Pick<JobInvoiceItem, 'unit_price_cents' | 'unit'>): string {
  return item.unit === 'hour' ? `${formatCurrency(item.unit_price_cents)}/hr` : formatCurrency(item.unit_price_cents)
}

/** "Tue, Nov 3, 2026" for a line's work day (calendar date, no time zone shift), or ''. */
export function invoiceItemDateLabel(serviceDate: string | null | undefined): string {
  if (!isYmd(serviceDate)) return ''
  return formatInTimeZone(new Date(`${serviceDate}T12:00:00Z`), 'UTC', 'EEE, MMM d, yyyy')
}

/**
 * What has been paid on an invoice: payments recorded here + money paid in the old system before an import
 * (`paid_outside_cents`, migration 202611120040 — never a payment row). Balance = total − this. THE rule for every
 * balance reader (computeInvoiceBalance, the invoice document, the Customer File invoices card).
 */
export function invoicePaidCents(invoice: { paid_outside_cents?: number | null }, appliedCents: number): number {
  return appliedCents + Math.max(0, Number(invoice.paid_outside_cents ?? 0) || 0)
}

/** Sent or part paid: money may still be owed on it. */
export function isOpenInvoiceStatus(status: string | null | undefined): boolean {
  return status === 'sent' || status === 'partially_paid'
}

/** Oldest due first, no due day last, then oldest made (sorted here so it never depends on the database's null order). */
export function oldestDueFirst<T extends { due_at?: string | null; created_at: string; id?: string }>(a: T, b: T): number {
  return (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999') || a.created_at.localeCompare(b.created_at) || String(a.id ?? '').localeCompare(String(b.id ?? ''))
}
