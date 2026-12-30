/**
 * Sisu "Prizes to hand out" (owner, 2026-12-30; it replaced cycles): every heat win still owed BY HAND, a gift card or
 * cash that does not go through payroll. Listed by win with no date window, so one is never missed. Item prizes are
 * handed out in the prize store (lib/sisu-heat-prize.ts) and contest prizes on Contests; neither is listed twice here.
 * "Handed out" is `spiff_achievements.paid_at`, written only here.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { formatReward } from '@/lib/incentive-metrics'
import { heatWinOwedByHand } from '@/lib/sisu-cash'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { heatDay } from '@/lib/sisu-heat-input'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import type { Heat, HeatAchievement } from '@/lib/types/incentive'

export type HandOutWin = {
  id: string
  who: string
  what: string
  /** What the heat says about the reward ("From Sam"). */
  detail: string | null
  heat: string
  /** Company days. */
  won_on: string | null
  handed_out_on: string | null
  note: string | null
}

type HeatRow = Pick<Heat, 'id' | 'name' | 'reward_type' | 'reward_amount' | 'reward_note' | 'status'>
type WinRow = Pick<HeatAchievement, 'id' | 'spiff_program_id' | 'user_id' | 'qualified' | 'qualified_at' | 'payout_amount' | 'paid_at'> & { cash_on_payroll?: boolean | null; sale_cancelled_at?: string | null }

const HEAT_COLS = 'id, name, reward_type, reward_amount, reward_note, status'

export async function listHeatWins(admin: SupabaseClient, orgId: string, handedOut: boolean): Promise<HandOutWin[]> {
  const db = orgDb(admin, orgId)
  const [wins, heats, people, zone] = await Promise.all([
    // `*`: `cash_on_payroll` / `sale_cancelled_at` arrive with a migration.
    fetchSupabaseAllPages<WinRow>((from, to) => {
      const q = db.from('spiff_achievements').select('*').eq('qualified', true)
      return (handedOut ? q.not('paid_at', 'is', null) : q.is('paid_at', null)).order('qualified_at', { ascending: false }).order('id', { ascending: true }).range(from, to)
    }),
    fetchSupabaseAllPages<HeatRow>((from, to) => db.from('spiff_programs').select(HEAT_COLS).order('id', { ascending: true }).range(from, to)),
    fetchSupabaseAllPages<{ id: string; full_name: string | null }>((from, to) => db.from('users').select('id, full_name').order('id', { ascending: true }).range(from, to)),
    loadOrgTimeZone(admin, orgId),
  ])
  const heatById = new Map(heats.map((h) => [h.id, h]))
  const names = new Map(people.map((p) => [p.id, p.full_name]))
  return wins.flatMap((w) => {
    const heat = heatById.get(w.spiff_program_id)
    if (!heat || !heatWinOwedByHand(w, heat)) return []
    // The amount recorded when it was won beats what the heat says now.
    const paid = Number(w.payout_amount ?? 0)
    const reward = paid > 0 ? { reward_type: 'cash' as const, reward_amount: paid, reward_note: null } : { ...heat, reward_amount: heat.reward_amount != null ? Number(heat.reward_amount) : null, reward_note: null }
    const notes = [heat.status === 'cancelled' && 'This heat was cancelled.', w.sale_cancelled_at && 'A sale behind this win was cancelled.'].filter(Boolean)
    return [{
      id: w.id,
      who: names.get(w.user_id) || 'Unknown',
      what: formatReward(reward),
      detail: heat.reward_note,
      heat: heat.name,
      won_on: w.qualified_at ? heatDay(w.qualified_at, zone) : null,
      handed_out_on: w.paid_at ? heatDay(w.paid_at, zone) : null,
      note: notes.join(' ') || null,
    }]
  })
}

export type HandOutResult = { ok: true } | { ok: false; status: 404 | 409 | 500; error: string }

/** Mark one win handed out, or undo it. Conditional on the other state, so a second tap changes and logs nothing. */
export async function setHeatWinHandedOut(admin: SupabaseClient, orgId: string, actorId: string, id: string, handedOut: boolean, now = new Date()): Promise<HandOutResult> {
  const db = orgDb(admin, orgId)
  const { data: win, error } = await db.from('spiff_achievements').select('*').eq('id', id).maybeSingle()
  if (error) return { ok: false, status: 500, error: 'That did not save. Try again.' }
  if (!win) return { ok: false, status: 404, error: 'Win not found' }
  const w = win as unknown as WinRow
  const { data: heat } = await db.from('spiff_programs').select(HEAT_COLS).eq('id', w.spiff_program_id).maybeSingle()
  if (!heatWinOwedByHand(w, heat as unknown as HeatRow | null)) return { ok: false, status: 409, error: 'That win is not one to hand out by hand.' }
  const q = db.from('spiff_achievements').update({ paid_at: handedOut ? now.toISOString() : null }).eq('id', id).eq('qualified', true)
  const { data: changed, error: writeError } = await (handedOut ? q.is('paid_at', null) : q.not('paid_at', 'is', null)).select('id')
  if (writeError) return { ok: false, status: 500, error: 'That did not save. Try again.' }
  if (changed?.length) await writeSisuAudit(admin, orgId, actorId, handedOut ? 'heat_win.handed_out' : 'heat_win.handed_out_undone', id, { heat: w.spiff_program_id, user: w.user_id })
  return { ok: true }
}
