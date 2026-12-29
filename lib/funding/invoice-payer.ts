/**
 * Who owes an invoice of a funding plan, and so whose name it carries. THE one answer for the payments list, the Bill To block, the
 * client portal, pay links, reminders, receipts and statements.
 *
 * A bank or investor that pays us directly is billed by its own name, and the client never sees that invoice. A bank that pays the client
 * (`pays` = client) leaves the client as the one who owes us. When a draw is paid short, whoever was marked for the rest owes it.
 *
 * Off, or before migration 202612290100: nobody, without asking for the new column, so every other company is exactly as before. A failed
 * read THROWS: a reader that shows something to a client must then show or send nothing, never guess that the client owes it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { PaymentPayer } from '@/lib/types/job-payments'

type PayerRow = { id: string; kind: string; pays: string; name: string; loan_number: string | null; contact_name: string | null; contact_email: string | null; contact_phone: string | null }
/** The bank or investor an invoice is billed to instead of the client. */
export type OutsidePayer = { name: string; loanNumber: string | null; contactName: string | null; email: string | null; phone: string | null }

// Loaded when asked, as the other shared senders do: the module needs a server runtime (`next/server`) that plain readers of this file do not.
const planOn = async (orgId: string): Promise<boolean> => (await import('@/lib/org-features-server')).isOrgFeatureOn(orgId, 'fundingPlan')

const CHUNK = 150
const chunks = (ids: readonly string[]): string[][] => {
  const all = Array.from(new Set(ids))
  return Array.from({ length: Math.ceil(all.length / CHUNK) }, (_, i) => all.slice(i * CHUNK, (i + 1) * CHUNK))
}

/** Who the payments list means by each payer of a plan. The bank paying the client = the client pays us. */
export function paymentPayerOf(p: { kind: string; pays: string }): PaymentPayer {
  if (p.pays === 'client' || p.kind === 'buyer') return 'homeowner'
  return p.kind === 'bank' ? 'financing' : 'other'
}

async function payersOfInvoices(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, PayerRow>> {
  const out = new Map<string, PayerRow>()
  if (invoiceIds.length === 0 || !(await planOn(orgId))) return out
  const db = orgDb(admin, orgId)
  for (const part of chunks(invoiceIds)) {
    const { data: invs, error } = await db.from('job_invoices').select('id, funding_line_id').in('id', part).not('funding_line_id', 'is', null)
    if (isMissingColumn(error, 'funding_line_id')) return out
    if (error) throw new Error(`who pays an invoice: ${error.message}`)
    const links = (invs ?? []) as Array<{ id: string; funding_line_id: string }>
    if (links.length === 0) continue
    const { data: lines, error: lineError } = await db.from('job_funding_lines').select('id, payer_id, short_payer_id').in('id', links.map((l) => l.funding_line_id))
    if (lineError) throw new Error(`who pays an invoice: ${lineError.message}`)
    const payerOf = new Map(((lines ?? []) as Array<{ id: string; payer_id: string; short_payer_id: string | null }>).map((l) => [l.id, l.short_payer_id ?? l.payer_id]))
    const { data: payers, error: payerError } = await db.from('job_funding_payers').select('id, kind, pays, name, loan_number, contact_name, contact_email, contact_phone').in('id', Array.from(new Set(payerOf.values())))
    if (payerError) throw new Error(`who pays an invoice: ${payerError.message}`)
    const rows = new Map(((payers ?? []) as PayerRow[]).map((p) => [p.id, p]))
    for (const l of links) {
      const p = rows.get(payerOf.get(l.funding_line_id) ?? '')
      if (!p) throw new Error(`who pays an invoice: no payer for ${l.id}`)
      out.set(l.id, p)
    }
  }
  return out
}

/** Who pays each invoice that bills a line of a funding plan. Invoices off a plan are absent. */
export async function fundedInvoicePayers(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, PaymentPayer>> {
  return new Map(Array.from(await payersOfInvoices(admin, orgId, invoiceIds), ([id, p]) => [id, paymentPayerOf(p)] as const))
}

/** The invoices of a list billed to a bank or an investor, not the client: who it is. Every other invoice is absent. */
export async function outsidePayers(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, OutsidePayer>> {
  const out = new Map<string, OutsidePayer>()
  for (const [id, p] of Array.from(await payersOfInvoices(admin, orgId, invoiceIds))) {
    if (paymentPayerOf(p) === 'homeowner') continue
    out.set(id, { name: p.name, loanNumber: p.loan_number, contactName: p.contact_name, email: p.contact_email, phone: p.contact_phone })
  }
  return out
}

export async function outsidePayerOf(admin: SupabaseClient, orgId: string, invoiceId: string): Promise<OutsidePayer | null> {
  return (await outsidePayers(admin, orgId, [invoiceId])).get(invoiceId) ?? null
}

/** The words for a pay link asked for on such an invoice. */
export const billedToRefusal = (p: OutsidePayer): string => `This invoice is billed to ${p.name}, not the client, so it has no pay link.`

/** Jobs of a list where a bank or an investor pays us part of the price: what the job still owes is then not what the CLIENT owes. */
export async function jobsPaidByOthers(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (jobIds.length === 0 || !(await planOn(orgId))) return out
  for (const part of chunks(jobIds)) {
    const { data, error } = await orgDb(admin, orgId).from('job_funding_payers').select('job_id, kind, pays').in('job_id', part).is('removed_at', null)
    if (isMissingTable(error)) return out
    if (error) throw new Error(`who pays on a job: ${error.message}`)
    for (const p of (data ?? []) as Array<{ job_id: string; kind: string; pays: string }>) if (paymentPayerOf(p) !== 'homeowner') out.add(p.job_id)
  }
  return out
}
