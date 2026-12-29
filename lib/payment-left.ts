/**
 * How much of a job payment can still go on an invoice. Server only. A payment is never deleted, so its own row still reads
 * the full amount after "Undo payment" (a second row, key `undo:<id>`) or a Stripe refund / lost dispute (counted on its
 * online_payments row). Money given back must never be offered or applied, or an invoice reads paid with nothing behind it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { undoKey } from '@/lib/job-payment-undo-rules'
import { isMissingTable } from '@/lib/supabase/errors'

/** Cents of each payment that were given back (undone, refunded, dispute lost). Payments must be of ONE job the caller checked. Throws when unreadable. */
export async function loadGivenBackCents(admin: SupabaseClient, jobId: string, paymentIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (paymentIds.length === 0) return out
  const byKey = new Map(paymentIds.map((id) => [undoKey(id), id]))
  const [undone, online] = await Promise.all([
    // org-scope-ok: jobId was checked in the caller's company; job payments hang off the job
    admin.from('job_payments').select('amount_cents, idempotency_key').eq('job_id', jobId).in('idempotency_key', Array.from(byKey.keys())),
    // org-scope-ok: keyed on that job's own payment ids
    admin.from('online_payments').select('job_payment_id, refunded_cents, disputed_cents').in('job_payment_id', [...paymentIds]),
  ])
  if (undone.error) throw new Error(`payments given back: ${undone.error.message}`)
  if (online.error && !isMissingTable(online.error)) throw new Error(`payments refunded: ${online.error.message}`)
  const add = (id: string | undefined, cents: number) => id && cents > 0 && out.set(id, (out.get(id) ?? 0) + cents)
  for (const r of (undone.data ?? []) as Array<{ amount_cents: number; idempotency_key: string }>) add(byKey.get(r.idempotency_key), -Number(r.amount_cents))
  for (const r of (online.data ?? []) as Array<{ job_payment_id: string; refunded_cents: number | null; disputed_cents: number | null }>) add(r.job_payment_id, Number(r.refunded_cents ?? 0) + Number(r.disputed_cents ?? 0))
  return out
}

/** Pure: what is left to put on an invoice. `appliedCents` = what the payment has already put on invoices. */
export function leftToApply(amountCents: number, appliedCents: number, givenBackCents: number): number {
  return Math.max(0, amountCents - appliedCents - givenBackCents)
}
