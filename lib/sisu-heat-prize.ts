/**
 * Heat prizes (owner, 2026-12-20): a heat whose reward is a PRIZE (a store item or a typed name, e.g. a company hat).
 * Winning it puts ONE request into the prize store's existing queue (`sisu_prize_redemptions`, requested → approved →
 * handed out, owner only, lib/sisu-store-db.ts `actOnRedemption` / the AI connector's `approve_prize_request`). It costs no
 * points (points = 0, so hand-out writes no ledger row) and never touches payroll. Once per (heat, person): source_key
 * `sisu:heat-prize:<heat>:<person>`, backed by a partial unique index (migration 202612210100); a 23505 is "already done".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { orgDb } from '@/lib/supabase/org-db'

export const heatPrizeKey = (heatId: string, userId: string) => `sisu:heat-prize:${heatId}:${userId}`

/**
 * Is migration 202612210100 applied? Cheap probe: the column it adds. Any error = not ready (fail closed: the new heat
 * options stay hidden and a save of them is refused with a plain message).
 */
export async function heatExtrasReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('sisu_prize_redemptions').select('source_key').limit(1)
  return !error
}

type PrizeHeat = { id: string; org_id: string; name: string; reward_type: string; reward_note: string | null }

/** Put a won heat prize into the prize store queue, once. Returns 'created' | 'exists' | 'skipped' (not a prize heat) | 'failed'. */
export async function awardHeatPrize(admin: SupabaseClient, heat: PrizeHeat, userId: string): Promise<'created' | 'exists' | 'skipped' | 'failed'> {
  if (heat.reward_type !== 'prize') return 'skipped'
  const name = (heat.reward_note ?? '').trim().slice(0, 80) || 'Prize'
  const key = heatPrizeKey(heat.id, userId)
  const db = orgDb(admin, heat.org_id)
  // Two runners at once: the partial unique index keeps one; the loser's 23505 is "already done".
  const { data, error } = await db
    .from('sisu_prize_redemptions')
    .insert({ user_id: userId, item_id: null, item_name: name, points: 0, status: 'requested', source_key: key })
    .select('id')
    .single()
  if (error) {
    if ((error as { code?: string }).code === '23505') return 'exists'
    console.warn('[sisu-heat-prize] prize request not made (retried at the heat settle):', error.message)
    return 'failed'
  }
  await writeSisuAudit(admin, heat.org_id, null, 'heat_prize.won', (data as { id: string }).id, { heat: heat.id, user: userId, prize: name })
  // The owner hears about it like any other request (dynamic import: the store imports the heats module).
  const { notifyNewRequest } = await import('@/lib/sisu-store-db')
  await notifyNewRequest(admin, heat.org_id, userId, name)
  return 'created'
}
