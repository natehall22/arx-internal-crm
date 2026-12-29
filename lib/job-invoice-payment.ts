/**
 * "Mark paid" on a JOB invoice in one step: the job payment (recordJobPayment, the one writer) and its application to this
 * invoice (applyPaymentToInvoice, the locked SQL apply) together, like a service invoice. Not a third writer — it only calls
 * the two that exist. Never more than the invoice balance; the payment's type follows the invoice (deposit / final).
 * If the apply fails after the payment was saved, the money stays recorded and shows as available on the invoice.
 */
import { paymentTypeForInvoice } from '@/lib/online-payments/record'
import type { SupabaseClient } from '@supabase/supabase-js'

import { applyPaymentToInvoice, computeInvoiceBalance, CUSTOMER_PAYMENT_METHODS, type CustomerPaymentMethod } from '@/lib/invoices'
import { sendPaymentReceipt } from '@/lib/payment-receipt'
import { recordJobPayment } from '@/lib/job-payment-record'
import type { PaymentPayer } from '@/lib/types/job-payments'

export type JobInvoicePaymentInput = {
  amountCents: number
  paidAt: string
  method: CustomerPaymentMethod
  /** Who really paid. Only the customer ('homeowner') is ever sent a receipt. */
  payer: PaymentPayer
  note?: string | null
  createdBy: string | null
  idempotencyKey?: string | null
  /** False when the caller sends the receipt (a split collection). Default true. */
  sendReceipt?: boolean
}

export type JobInvoicePaymentResult =
  | { ok: true; paymentId: string; balanceCents: number }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string }

export async function recordJobInvoicePayment(
  admin: SupabaseClient,
  orgId: string,
  invoice: { id: string; job_id: string; status: string },
  p: JobInvoicePaymentInput
): Promise<JobInvoicePaymentResult> {
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) return { ok: false, status: 400, error: 'Enter an amount above zero' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.paidAt) || Number.isNaN(Date.parse(`${p.paidAt}T12:00:00Z`))) return { ok: false, status: 400, error: 'Pick the day it was paid' }
  if (!(CUSTOMER_PAYMENT_METHODS as readonly string[]).includes(p.method)) return { ok: false, status: 400, error: 'Pick how it was paid' }
  if (invoice.status === 'draft') return { ok: false, status: 409, error: 'Email the invoice (or mark it sent) before recording a payment' }
  if (invoice.status === 'void') return { ok: false, status: 409, error: 'This invoice is void' }

  // The same tap again (answer lost, double tap): the payment is already saved, so finish it instead of refusing it as "more
  // than the balance". The apply does nothing when it is already on the invoice.
  const key = p.idempotencyKey?.trim()
  if (key) {
    // org-scope-ok: invoice.job_id is the job of an invoice the caller found in this company (findOrgInvoice)
    const { data: first, error } = await admin.from('job_payments').select('id, amount_cents').eq('job_id', invoice.job_id).eq('idempotency_key', key).maybeSingle()
    if (error) return { ok: false, status: 500, error: 'Could not check the payment. Nothing was saved. Try again.' }
    const saved = first as { id: string; amount_cents: number } | null
    if (saved) return finish(admin, orgId, invoice.id, saved.id, saved.amount_cents, p.createdBy)
  }

  const before = await computeInvoiceBalance(admin, invoice.id)
  if (before.balance_cents <= 0) return { ok: false, status: 409, error: 'This invoice is already paid' }
  if (p.amountCents > before.balance_cents) return { ok: false, status: 400, error: 'That is more than the invoice balance' }

  // org-scope-ok: the invoice was verified in this company by findOrgInvoice in the caller (app/api/invoices/[invoiceId]); this reads its own row
  const { data: kindRow } = await admin.from('job_invoices').select('invoice_kind').eq('id', invoice.id).maybeSingle()
  const paymentType = paymentTypeForInvoice((kindRow as { invoice_kind?: string } | null)?.invoice_kind)

  const rec = await recordJobPayment(admin, {
    orgId,
    jobId: invoice.job_id,
    paidAt: p.paidAt,
    amountCents: p.amountCents,
    paymentType,
    method: p.method,
    payer: p.payer,
    note: p.note?.trim().slice(0, 500) || null,
    createdBy: p.createdBy,
    idempotencyKey: p.idempotencyKey ?? null,
    sendReceipt: false, // sent below, once the payment is on the invoice, so it can name the invoice and what is left
    applyToInvoices: false, // applied to THIS invoice just below
  })
  if (!rec.ok) return { ok: false, status: rec.status, error: rec.error }
  const done = await finish(admin, orgId, invoice.id, rec.payment.id, p.amountCents, p.createdBy)
  if (!done.ok) return done
  if (!rec.duplicate && p.sendReceipt !== false) await sendPaymentReceipt(admin, orgId, { paymentId: rec.payment.id, payer: p.payer, amountCents: p.amountCents, paidAt: p.paidAt, method: p.method, invoiceId: invoice.id })
  return done
}

/** Put a saved payment on the invoice (nothing when it already is) and read what is left. */
async function finish(admin: SupabaseClient, orgId: string, invoiceId: string, paymentId: string, cents: number, createdBy: string | null): Promise<JobInvoicePaymentResult> {
  try {
    await applyPaymentToInvoice(admin, orgId, invoiceId, paymentId, cents, createdBy)
  } catch (e) {
    console.error('job invoice payment: saved but not applied', invoiceId, (e as Error).message)
    return { ok: false, status: 500, error: 'The payment was saved on the job but could not be applied to this invoice. Apply it from the invoice.' }
  }
  const after = await computeInvoiceBalance(admin, invoiceId)
  return { ok: true, paymentId, balanceCents: after.balance_cents }
}
