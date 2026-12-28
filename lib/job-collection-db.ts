/**
 * Which jobs are paid in full — THE answer for every list that must not call a collected job "owed" (the unpaid card,
 * Billing, the morning email, Undo payment). One loader over the one rule (lib/job-collection.ts): payments in hand,
 * invoice tax, time & materials and a super admin's force all counted. Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { closedWithNoPayments, evaluateJobCollection, JOB_COLLECTION_COLUMNS, notCollectedCents, outstandingCents, PAID_IN_FULL_TOLERANCE_CENTS, type JobCollection } from '@/lib/job-collection'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'

type PaymentRow = { id: string; job_id: string; amount_cents: number; funding_status: string | null; idempotency_key: string | null }

const ID_CHUNK = 200
function chunks<T>(list: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

export async function jobsPaidInFull(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const [id, c] of Array.from(await jobCollections(admin, orgId, jobIds))) if (c.paidInFull) out.add(id)
  return out
}

/** The one collection answer (paid in full, remaining) for each job, by the one rule. Jobs not found in the company are absent. */
export async function jobCollections(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Map<string, JobCollection>> {
  const out = new Map<string, JobCollection>()
  if (jobIds.length === 0) return out
  const facts = await loadJobInvoiceFacts(admin, jobIds)
  for (const part of chunks(jobIds)) {
    const { data: jobs, error } = await orgDb(admin, orgId).from('production_jobs').select(`id, ${JOB_COLLECTION_COLUMNS}`).in('id', part)
    if (error) throw new Error(`billing: read jobs for the paid rule: ${error.message}`)
    // Every payment, past the database's 1,000-row stop: a short list would read as money never collected.
    const pays = await selectIn<PaymentRow>(part, (ids, from, to) =>
      admin.from('job_payments').select('id, job_id, amount_cents, funding_status, idempotency_key').in('job_id', ids).order('id').range(from, to) // org-scope-ok: job ids were just read company-scoped
    ).catch((e) => { throw new Error(`billing: read job payments: ${(e as Error).message}`) })
    const byJob = new Map<string, PaymentRow[]>()
    for (const p of pays) byJob.set(p.job_id, [...(byJob.get(p.job_id) ?? []), p])
    for (const j of (jobs ?? []) as Array<{ id: string; sale_amount: number | null; allow_close_with_balance: boolean | null; close_balance_by: string | null }>) {
      out.set(j.id, evaluateJobCollection({ saleAmount: j.sale_amount, ...collectionInvoiceFields(facts.get(j.id)), payments: byJob.get(j.id) ?? [], allowCloseWithBalance: j.allow_close_with_balance, closeBalanceBy: j.close_balance_by }))
    }
  }
  return out
}

/**
 * The jobs report's "Balance due" by the one rule (`outstandingCents`): a job the view still shows owing owes nothing when an owner
 * closed it short, or what is left is within the paid-in-full tolerance. Blanks those rows' balance to 0 in place. Only those two
 * cases are read: the flagged jobs are few, and every other row already is the view's own figure.
 */
export async function applyOutstandingBalance(admin: SupabaseClient, orgId: string, rows: Record<string, unknown>[]): Promise<void> {
  const owing = rows.filter((r) => Number(r.balance_due) > 0)
  if (owing.length === 0) return
  const flagged = await fetchSupabaseAllPages<{ id: string }>((from, to) =>
    orgDb(admin, orgId).from('production_jobs').select('id').eq('allow_close_with_balance', true).order('id').range(from, to)
  )
  const ask = new Set(flagged.map((j) => j.id))
  for (const r of owing) if (Math.round(Number(r.balance_due) * 100) <= PAID_IN_FULL_TOLERANCE_CENTS) ask.add(String(r.job_id))
  const answers = await jobCollections(admin, orgId, owing.map((r) => String(r.job_id)).filter((id) => ask.has(id)))
  for (const r of owing) {
    const c = answers.get(String(r.job_id))
    if (c && outstandingCents(c) === 0) r.balance_due = 0
  }
}

/** `cents` = money given up (`notCollectedCents`). `noPayments` = closed with nothing recorded: unknown, `cents` 0. `byInvoice` = billed by its invoices, not a contract. */
export type ClosedShortJob = { cents: number; noPayments: boolean; byInvoice: boolean }

/**
 * The jobs an owner closed short that lost money or have no payments recorded; every other job is absent. `jobIds` left out = the whole
 * company. Few jobs are ever closed short, so those are found first and only they are worked out. A failed read throws: a profit that
 * quietly forgets a loss is a wrong profit.
 */
export async function loadClosedShort(admin: SupabaseClient, orgId: string, jobIds?: readonly string[]): Promise<Map<string, ClosedShortJob>> {
  const out = new Map<string, ClosedShortJob>()
  if (jobIds && jobIds.length === 0) return out
  const closed = await fetchSupabaseAllPages<{ id: string; dealer_fee_amount: number | string | null }>((from, to) =>
    orgDb(admin, orgId).from('production_jobs').select('id, dealer_fee_amount').eq('status', 'collected').eq('allow_close_with_balance', true).order('id').range(from, to)
  )
  const asked = jobIds ? new Set(jobIds) : null
  const fees = new Map(closed.filter((j) => !asked || asked.has(j.id)).map((j) => [j.id, j.dealer_fee_amount]))
  for (const [id, c] of Array.from(await jobCollections(admin, orgId, Array.from(fees.keys())))) {
    const cents = notCollectedCents('collected', c, fees.get(id))
    const noPayments = closedWithNoPayments('collected', c)
    if (cents > 0 || noPayments) out.set(id, { cents, noPayments, byInvoice: c.timeAndMaterials })
  }
  return out
}

/** Only the money given up, in cents per job. */
export async function loadNotCollectedCents(admin: SupabaseClient, orgId: string, jobIds?: readonly string[]): Promise<Map<string, number>> {
  return new Map(Array.from(await loadClosedShort(admin, orgId, jobIds)).filter(([, j]) => j.cents > 0).map(([id, j]) => [id, j.cents]))
}
