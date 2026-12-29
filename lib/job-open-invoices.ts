/**
 * The job's invoices a payment can go on, and who each one says pays it. Server only.
 *
 * Add Payment offers this list: with two or more the person picks where the money goes (it is never guessed), with one the
 * payment goes there as always. `openCents` is the invoice's OWN ledger (what it can still take), because this list only
 * sizes a payment; what a customer is told they owe stays THE balance rule (lib/invoice-balance.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { CLAIM_INVOICE_INFO, isClaimInvoiceKind } from '@/lib/insurance-claims/rules'
import { loadAppliedCents, OPEN_INVOICE_STATUSES, type OwedInvoiceRow } from '@/lib/invoice-balance'
import { invoicePaidCents, oldestDueFirst } from '@/lib/invoice-lines'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { OpenJobInvoice, PaymentPayer } from '@/lib/types/job-payments'

/**
 * Who pays each invoice, from what it already knows: an insurance step the carrier pays = insurance, anything else = the
 * customer. A failed read throws: "the customer paid" would be a guess, and a receipt could go to the wrong person.
 */
export async function loadInvoicePayers(admin: SupabaseClient, orgId: string, invoiceIds: string[]): Promise<Map<string, PaymentPayer>> {
  const out = new Map<string, PaymentPayer>(invoiceIds.map((id) => [id, 'homeowner']))
  if (invoiceIds.length === 0) return out
  const { data, error } = await orgDb(admin, orgId).from('job_claim_invoices').select('invoice_id, kind').in('invoice_id', invoiceIds)
  if (error) {
    if (isMissingTable(error)) return out
    throw new Error(`who pays an invoice: ${error.message}`)
  }
  for (const r of (data ?? []) as Array<{ invoice_id: string; kind: string }>) {
    if (isClaimInvoiceKind(r.kind) && CLAIM_INVOICE_INFO[r.kind].payer === 'carrier') out.set(r.invoice_id, 'insurance')
  }
  return out
}

/** Sent, not fully paid invoices of this company's job, oldest due first. Throws when they can't be read. */
export async function loadOpenJobInvoices(admin: SupabaseClient, orgId: string, jobId: string): Promise<OpenJobInvoice[]> {
  // `*` so paid_outside_cents is read the same before migration 202611120040.
  const { data, error } = await orgDb(admin, orgId).from('job_invoices').select('*').eq('job_id', jobId).in('status', [...OPEN_INVOICE_STATUSES])
  if (error) throw new Error(`open job invoices: ${error.message}`)
  const rows = ((data ?? []) as Array<OwedInvoiceRow & { invoice_number?: string | null; invoice_kind?: string | null }>).slice().sort(oldestDueFirst)
  if (rows.length === 0) return []
  const applied = await loadAppliedCents(admin, rows.map((r) => r.id))
  const open = rows
    .map((r) => ({ row: r, openCents: r.total_cents - invoicePaidCents(r, applied.get(r.id) ?? 0) }))
    .filter((o) => o.openCents > 0)
  if (open.length === 0) return []
  const ids = open.map((o) => o.row.id)
  const [payers, lines] = await Promise.all([
    loadInvoicePayers(admin, orgId, ids),
    // Only a word to tell the invoices apart, so an unread line leaves the invoice number alone on its row.
    admin.from('job_invoice_items').select('invoice_id, description, sort_order').in('invoice_id', ids).order('sort_order', { ascending: true }),
  ])
  const what = new Map<string, string>()
  for (const l of (lines.data ?? []) as Array<{ invoice_id: string; description: string | null }>) {
    if (!what.has(l.invoice_id) && l.description?.trim()) what.set(l.invoice_id, l.description.trim())
  }
  return open.map(({ row, openCents }) => ({
    id: row.id,
    number: row.invoice_number ?? '',
    kind: row.invoice_kind ?? null,
    what: what.get(row.id) ?? null,
    dueAt: row.due_at ? String(row.due_at).slice(0, 10) : null,
    openCents,
    payer: payers.get(row.id) ?? 'homeowner',
  }))
}
