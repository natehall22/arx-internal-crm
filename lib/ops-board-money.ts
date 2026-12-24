import type { SupabaseClient } from '@supabase/supabase-js'

import { sumCollectedCents } from '@/lib/job-collection'
import { IN_CHUNK, fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

export type BoardPayments = { collected: Record<string, number>; lastPayment: Record<string, string> }

/**
 * What has come in on each job of the Jobs page (page load and refresh share it). Every row is read (chunked and paged), because
 * the column totals and "To collect" add them up. null = the read failed: the screen shows a dash, never a short total.
 * "Collected" is lib/job-collection.ts's rule (a pending payment is not money in hand). `jobIds` must be company-scoped.
 */
export async function loadBoardPayments(db: SupabaseClient, jobIds: readonly string[]): Promise<BoardPayments | null> {
  const out: BoardPayments = { collected: {}, lastPayment: {} }
  try {
    for (let i = 0; i < jobIds.length; i += IN_CHUNK) {
      const chunk = jobIds.slice(i, i + IN_CHUNK)
      const rows = await fetchSupabaseAllPages<{ job_id: string; amount_cents: number; funding_status?: string | null; paid_at?: string | null }>((from, to) =>
        // org-scope-ok: job ids come from the caller's company-scoped board read
        db.from('job_payments').select('job_id, amount_cents, funding_status, paid_at').in('job_id', chunk).order('id').range(from, to)
      )
      for (const row of rows) {
        const cents = sumCollectedCents([row])
        out.collected[row.job_id] = (out.collected[row.job_id] || 0) + cents
        if (cents > 0 && row.paid_at && (!out.lastPayment[row.job_id] || row.paid_at > out.lastPayment[row.job_id])) out.lastPayment[row.job_id] = row.paid_at
      }
    }
    return out
  } catch (error) {
    console.error('[ops board] could not read payments', error)
    return null
  }
}
