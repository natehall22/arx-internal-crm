/**
 * THE answer to "what does this invoice still owe" for everything a customer or the office READS (portal, printed /
 * emailed invoice, reminders, receipts, statement, All invoices, the Today unpaid card, master invoices, the AI tools,
 * the online checkout amount). Server only.
 *
 * Why not just total − applied: money recorded on the JOB (Add payment on the job page, lender / insurance checks) was
 * never applied to an invoice before 2026-12-23, so an invoice's own ledger reads "owed" on a job that is paid in full.
 * So a JOB invoice that is open (sent / partially paid) owes at most what its JOB still owes by the one paid-in-full rule
 * (lib/job-collection.ts via jobCollections): paid in full (or forced by a super admin) → $0; otherwise the job's
 * remaining is shared out across its open invoices oldest due first (the order every collection splits in), each never
 * more than its own ledger balance. An invoice without a job, a draft, a paid or a void invoice keeps its own ledger
 * (invoicePaidCents). A job with no sale amount on file (nothing to cap against) keeps its own ledger too.
 *
 * Money is APPLIED to invoices only through `computeInvoiceBalance` / `apply_job_invoice_payment` (the invoice's own
 * ledger: what a new application may still take). Never use this owed figure to size an application, and never use the
 * ledger to tell a customer what they owe.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { invoicePaidCents, isOpenInvoiceStatus, oldestDueFirst } from '@/lib/invoice-lines'
import type { JobCollection } from '@/lib/job-collection'
import { jobCollections } from '@/lib/job-collection-db'
import { orgDb } from '@/lib/supabase/org-db'

export { isOpenInvoiceStatus, oldestDueFirst }

export const OPEN_INVOICE_STATUSES = ['sent', 'partially_paid'] as const

/** The fields the rule needs from a job_invoices row. */
export type OwedInvoiceRow = {
  id: string
  job_id?: string | null
  status: string
  total_cents: number
  paid_outside_cents?: number | null
  due_at?: string | null
  created_at: string
}

export type InvoiceOwed = { paidCents: number; balanceCents: number }

/**
 * Pure: what each invoice owes. `rows` must hold EVERY open invoice of each job involved (a job's share is split across
 * all of them); `applied` = net cents applied per invoice; `collections` = jobCollections for those jobs (a job missing
 * from it keeps its invoices' own ledger).
 */
export function computeInvoiceOwed(rows: readonly OwedInvoiceRow[], applied: ReadonlyMap<string, number>, collections: ReadonlyMap<string, JobCollection>): Map<string, InvoiceOwed> {
  const out = new Map<string, InvoiceOwed>()
  const own = (r: OwedInvoiceRow) => r.total_cents - invoicePaidCents(r, applied.get(r.id) ?? 0)
  const left = new Map<string, number>()
  for (const r of [...rows].sort(oldestDueFirst)) {
    if (out.has(r.id)) continue
    const ledger = own(r)
    const c = r.job_id ? collections.get(r.job_id) : undefined
    if (!isOpenInvoiceStatus(r.status) || !r.job_id || !c || (c.missingSaleAmount && !c.paidInFull)) {
      out.set(r.id, { paidCents: invoicePaidCents(r, applied.get(r.id) ?? 0), balanceCents: Math.max(0, ledger) })
      continue
    }
    const budget = c.paidInFull ? 0 : left.get(r.job_id) ?? Math.max(0, c.remainingCents)
    const take = Math.max(0, Math.min(ledger, budget))
    left.set(r.job_id, budget - take)
    out.set(r.id, { paidCents: Math.max(0, r.total_cents - take), balanceCents: take })
  }
  return out
}

const CHUNK = 200
function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK))
  return out
}

/** Net cents applied per invoice. invoice_payments has no org_id: callers pass invoice ids they loaded company-scoped. */
export async function loadAppliedCents(admin: SupabaseClient, invoiceIds: string[]): Promise<Map<string, number>> {
  const applied = new Map<string, number>()
  for (const ids of chunks(Array.from(new Set(invoiceIds)))) {
    const { data: apps, error } = await admin.from('invoice_payments').select('invoice_id, applied_cents').in('invoice_id', ids)
    if (error) throw new Error(`billing: read invoice payments: ${error.message}`)
    for (const a of (apps ?? []) as Array<{ invoice_id: string; applied_cents: number }>) applied.set(a.invoice_id, (applied.get(a.invoice_id) ?? 0) + a.applied_cents)
  }
  return applied
}

/**
 * What each of `invoices` owes (rows already loaded in `orgId`). Reads the other open invoices of the same jobs, their
 * applications and the jobs' collection answer, so one invoice read alone gets the same answer as the whole list.
 */
export async function loadInvoiceOwed(admin: SupabaseClient, orgId: string, invoices: readonly OwedInvoiceRow[]): Promise<Map<string, InvoiceOwed>> {
  if (invoices.length === 0) return new Map()
  const jobIds = Array.from(new Set(invoices.filter((i) => i.job_id && isOpenInvoiceStatus(i.status)).map((i) => i.job_id as string)))
  const rows: OwedInvoiceRow[] = [...invoices]
  for (const part of chunks(jobIds)) {
    // `*` so paid_outside_cents is read the same before migration 202611120040.
    const { data, error } = await orgDb(admin, orgId).from('job_invoices').select('*').in('job_id', part).in('status', [...OPEN_INVOICE_STATUSES])
    if (error) throw new Error(`billing: read open job invoices: ${error.message}`)
    const have = new Set(rows.map((r) => r.id))
    for (const r of (data ?? []) as OwedInvoiceRow[]) if (!have.has(r.id)) rows.push(r)
  }
  const [applied, collections] = await Promise.all([loadAppliedCents(admin, rows.map((r) => r.id)), jobCollections(admin, orgId, jobIds)])
  const all = computeInvoiceOwed(rows, applied, collections)
  return new Map(invoices.map((i) => [i.id, all.get(i.id) ?? { paidCents: 0, balanceCents: 0 }]))
}

/** One invoice (already found in `orgId`). */
export async function invoiceOwed(admin: SupabaseClient, orgId: string, invoice: OwedInvoiceRow): Promise<InvoiceOwed> {
  return (await loadInvoiceOwed(admin, orgId, [invoice])).get(invoice.id) ?? { paidCents: 0, balanceCents: 0 }
}

/**
 * What Add Payment starts with: the job's unpaid invoice due soonest (the header's), with what it still owes by the rule
 * above. Null = none waiting, or it could not be read (the form then starts blank).
 */
export async function loadInvoiceDue(admin: SupabaseClient, orgId: string, jobId: string): Promise<{ cents: number; kind: string | null } | null> {
  try {
    const { data, error } = await orgDb(admin, orgId).from('job_invoices').select('*').eq('job_id', jobId).in('status', ['sent', 'partially_paid'])
    if (error) throw new Error(error.message)
    const rows = ((data ?? []) as Array<OwedInvoiceRow & { invoice_kind?: string | null; due_at?: string | null; created_at: string }>).slice().sort(oldestDueFirst)
    if (rows.length === 0) return null
    const owed = await loadInvoiceOwed(admin, orgId, rows)
    for (const row of rows) {
      const cents = owed.get(row.id)?.balanceCents ?? 0
      if (cents > 0) return { cents, kind: row.invoice_kind ?? null }
    }
    return null
  } catch (e) {
    console.error('[invoice due] not read', jobId, e instanceof Error ? e.message : e)
    return null
  }
}
