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
import { formatPrice } from '@/lib/format'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { heatCashKey } from '@/lib/sisu-contest-rules'
import { heatDay } from '@/lib/sisu-heat-input'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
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
  /** The hand-out an undo takes back. */
  paid_at: string | null
  handed_out_by: string | null
  note: string | null
  /** Nothing to tap: marked for payroll but payroll will not take it. Paying it by hand could still pay it twice. */
  locked: boolean
}

type HeatRow = Pick<Heat, 'id' | 'name' | 'reward_type' | 'reward_amount' | 'reward_note' | 'status'>
type WinRow = Pick<HeatAchievement, 'id' | 'spiff_program_id' | 'user_id' | 'qualified' | 'qualified_at' | 'payout_amount' | 'paid_at'> & { cash_on_payroll?: boolean | null; sale_cancelled_at?: string | null }

const HEAT_COLS = 'id, name, reward_type, reward_amount, reward_note, status'

/** What the win is worth, cents kept. The amount recorded when it was won beats what the heat says now. */
function rewardWords(win: WinRow, heat: HeatRow): string {
  const paid = Number(win.payout_amount ?? 0)
  if (paid > 0) return `${formatPrice(paid)} Cash`
  const amount = heat.reward_amount != null ? Number(heat.reward_amount) : null
  if (heat.reward_type === 'gift_card' && amount != null) return `Gift card · ${formatPrice(amount)}`
  if (heat.reward_type === 'cash' && amount != null) return `${formatPrice(amount)} Cash`
  return formatReward({ ...heat, reward_amount: amount, reward_note: null })
}

/**
 * Why payroll will never take a win that was marked for it (`placeHeatCash` takes only completed cash heats), or null.
 */
function payrollWillNotTake(win: WinRow, heat: HeatRow): string | null {
  if (win.cash_on_payroll !== true || !(Number(win.payout_amount ?? 0) > 0)) return null
  if (heat.status === 'cancelled') return 'the heat was cancelled'
  return heat.reward_type !== 'cash' ? 'the reward was changed from cash' : null
}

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

  // Marked wins payroll will not take: listed only while no payroll line exists for them.
  const stuck = new Map<string, { key: string; why: string }>()
  for (const w of handedOut ? [] : wins) {
    const heat = heatById.get(w.spiff_program_id)
    const why = heat && payrollWillNotTake(w, heat)
    if (why) stuck.set(w.id, { key: heatCashKey(w.spiff_program_id, w.user_id), why })
  }
  const lines = await selectIn<{ source_key: string }>(Array.from(stuck.values(), (x) => x.key), (keys) => db.from('payroll_bonus_lines').select('source_key').in('source_key', keys))
  const onALine = new Set(lines.map((l) => l.source_key))

  // Who marked each one: the newest hand-out row in the audit log.
  const marks = handedOut
    ? await selectIn<{ subject_id: string; actor_user_id: string | null; created_at: string }>(wins.map((w) => w.id), (ids, from, to) =>
        db.from('sisu_audit_log').select('subject_id, actor_user_id, created_at').eq('action', 'heat_win.handed_out').in('subject_id', ids).order('created_at', { ascending: true }).range(from, to))
    : []
  const markedBy = new Map(marks.map((m) => [m.subject_id, m.actor_user_id]))

  return wins.flatMap((w) => {
    const heat = heatById.get(w.spiff_program_id)
    const held = stuck.get(w.id)
    const locked = !!held && !onALine.has(held.key)
    if (!heat || !(locked || heatWinOwedByHand(w, heat))) return []
    const notes = [
      locked ? `Marked for payroll, but payroll will not pick it up: ${held.why}.` : heat.status === 'cancelled' && 'This heat was cancelled.',
      w.sale_cancelled_at && 'A sale behind this win was cancelled.',
    ].filter(Boolean)
    const by = markedBy.get(w.id)
    return [{
      id: w.id,
      who: names.get(w.user_id) || 'Unknown',
      what: rewardWords(w, heat),
      detail: heat.reward_note,
      heat: heat.name,
      won_on: w.qualified_at ? heatDay(w.qualified_at, zone) : null,
      handed_out_on: w.paid_at ? heatDay(w.paid_at, zone) : null,
      paid_at: w.paid_at,
      handed_out_by: (by && names.get(by)) || null,
      note: notes.join(' ') || null,
      locked,
    }]
  })
}

export type HandOutResult = { ok: true; paid_at: string | null } | { ok: false; status: 404 | 409 | 500; error: string }

const NOT_SAVED = { ok: false, status: 500, error: 'That did not save. Try again.' } as const

/**
 * Mark one win handed out (`undo` null), or take back the hand-out stamped `undo`. Each write is conditional on the state
 * it expects, so a second tap changes and logs nothing, and an undo never takes back a later hand-out.
 */
export async function setHeatWinHandedOut(admin: SupabaseClient, orgId: string, actorId: string, id: string, undo: string | null, now = new Date()): Promise<HandOutResult> {
  const db = orgDb(admin, orgId)
  const read = async () => {
    const { data, error } = await db.from('spiff_achievements').select('*').eq('id', id).maybeSingle()
    return { error, win: data as unknown as WinRow | null }
  }
  const { win: w, error } = await read()
  if (error) return NOT_SAVED
  if (!w) return { ok: false, status: 404, error: 'Win not found' }
  const { data: heatRow } = await db.from('spiff_programs').select(HEAT_COLS).eq('id', w.spiff_program_id).maybeSingle()
  const heat = heatRow as unknown as HeatRow | null
  if (!heat || !heatWinOwedByHand(w, heat)) return { ok: false, status: 409, error: 'That win is not one to hand out by hand.' }
  const paidAt = undo ? null : now.toISOString()
  const q = db.from('spiff_achievements').update({ paid_at: paidAt }).eq('id', id).eq('qualified', true)
  const { data: changed, error: writeError } = await (undo ? q.eq('paid_at', undo) : q.is('paid_at', null)).select('id')
  if (writeError) return NOT_SAVED
  if (!changed?.length) {
    const after = await read()
    if (after.error || !after.win) return NOT_SAVED
    if (undo && after.win.paid_at) return { ok: false, status: 409, error: 'This was handed out again since. Refresh the page.' }
    return { ok: true, paid_at: after.win.paid_at }
  }
  await writeSisuAudit(admin, orgId, actorId, undo ? 'heat_win.handed_out_undone' : 'heat_win.handed_out', id, { heat: w.spiff_program_id, user: w.user_id, reward: rewardWords(w, heat), note: heat.reward_note })
  return { ok: true, paid_at: paidAt }
}
