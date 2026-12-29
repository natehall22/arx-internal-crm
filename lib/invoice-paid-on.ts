/**
 * The day an invoice was paid in full: the day of the payment that covered it, from the payments applied to it. `paid_at` is already a
 * calendar day in the company's own time. Not known = absent, never a guess: money paid in an old system before an import, a job marked
 * paid without the money being put on this invoice, a payment that has not cleared, or a failed read.
 *
 * "Undo payment" is a second, negative row dated the day it was undone. The payment and its undo never happened, so both are left out
 * before adding up; a refund did happen and counts on its own day.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { undoKey } from '@/lib/job-payment-undo-rules'

type Applied = { cents: number; day: string; pending: boolean }

/** Pure: the last day the running total went from short to covered (so a refund and a second payment give the second one's day). */
export function paidOnDay(totalCents: number, applied: readonly Applied[]): string | null {
  if (!(totalCents > 0) || applied.some((a) => a.pending || !/^\d{4}-\d{2}-\d{2}$/.test(a.day))) return null
  const byDay = new Map<string, number>()
  for (const a of applied) byDay.set(a.day, (byDay.get(a.day) ?? 0) + a.cents)
  let sum = 0
  let on: string | null = null
  for (const day of Array.from(byDay.keys()).sort()) {
    const before = sum
    sum += byDay.get(day)!
    if (sum < totalCents) on = null
    else if (before < totalCents) on = day
  }
  return on
}

type Application = { invoice_id: string; job_payment_id: string; applied_cents: number }

/**
 * Pure: one invoice's applications without the payments that were undone. `undoOf` = payment id -> the id of its undo row. Null = the two
 * do not cancel out on this invoice (an undo that stopped half-way), so nothing can be said.
 */
export function withoutUndone(apps: readonly Application[], undoOf: ReadonlyMap<string, string>): Application[] | null {
  const net = (id: string) => apps.filter((a) => a.job_payment_id === id).reduce((s, a) => s + a.applied_cents, 0)
  const gone = new Set<string>()
  for (const id of Array.from(new Set(apps.map((a) => a.job_payment_id)))) {
    const undo = undoOf.get(id)
    if (!undo) continue
    if (net(id) + net(undo) !== 0) return null
    gone.add(id).add(undo)
  }
  return apps.filter((a) => !gone.has(a.job_payment_id))
}

/** `invoices` were loaded in the caller's company. An invoice whose day is not known is absent. */
export async function loadPaidOn(admin: SupabaseClient, invoices: ReadonlyArray<{ id: string; job_id?: string | null; total_cents: number; paid_outside_cents?: number | null }>): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ask = invoices.filter((i) => !(Number(i.paid_outside_cents ?? 0) > 0))
  if (ask.length === 0) return out
  try {
    const { data: apps, error } = await admin.from('invoice_payments').select('invoice_id, job_payment_id, applied_cents').in('invoice_id', ask.map((i) => i.id))
    if (error) throw new Error(error.message)
    const rows = (apps ?? []) as Application[]
    const ids = Array.from(new Set(rows.map((r) => r.job_payment_id)))
    if (rows.length === 0) return out
    // org-scope-ok: payment ids come from the applications of invoices the caller loaded in its company
    const { data: pays, error: payError } = await admin.from('job_payments').select('id, paid_at, funding_status').in('id', ids)
    if (payError) throw new Error(payError.message)
    // Asked for by key, not only among the applied rows: an undo saved but not yet taken off the invoice must be seen too.
    // Only a job's payment can be undone, and its undo is on the same job: asking by job uses the (job_id, idempotency_key) index.
    const jobIds = Array.from(new Set(ask.map((i) => i.job_id).filter((j): j is string => !!j)))
    // org-scope-ok: the jobs of invoices the caller loaded in its company
    const undone = jobIds.length > 0 ? await admin.from('job_payments').select('id, idempotency_key').in('job_id', jobIds).in('idempotency_key', ids.map(undoKey)) : { data: [], error: null }
    if (undone.error) throw new Error(undone.error.message)
    const idOfKey = new Map(((undone.data ?? []) as Array<{ id: string; idempotency_key: string }>).map((u) => [u.idempotency_key, u.id]))
    const undoOf = new Map(ids.flatMap((id): Array<[string, string]> => { const u = idOfKey.get(undoKey(id)); return u ? [[id, u]] : [] }))
    const pay = new Map(((pays ?? []) as Array<{ id: string; paid_at: string | null; funding_status: string | null }>).map((p) => [p.id, p]))
    for (const i of ask) {
      const kept = withoutUndone(rows.filter((r) => r.invoice_id === i.id), undoOf)
      const day = kept && paidOnDay(i.total_cents, kept.map((r) => {
        const p = pay.get(r.job_payment_id)
        return { cents: r.applied_cents, day: String(p?.paid_at ?? '').slice(0, 10), pending: p?.funding_status === 'pending' }
      }))
      if (day) out.set(i.id, day)
    }
  } catch (e) {
    console.error('[invoice paid on] not read, so it is left off', e instanceof Error ? e.message : e)
    return new Map()
  }
  return out
}
