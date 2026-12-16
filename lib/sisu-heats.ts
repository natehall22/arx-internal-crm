import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgPeople, type OrgPerson } from '@/lib/dashboard-member-scope'
import { formatReward } from '@/lib/incentive-metrics'
import { fetchPeriodMetricRows, getContactDispositionIdSet, summarizePeriodRows, type PeriodStats } from '@/lib/reporting/period-metrics'
import { laneForPerson } from '@/lib/reporting/rankings'
import { isHeatMetric, type HeatMetric } from '@/lib/sisu-heat-input'
import type { Heat } from '@/lib/types/incentive'

/**
 * Heat (threshold contest) progress — the SAME counts as the leaderboard (lib/reporting/period-metrics.ts through
 * the one board-door rule), never a copy. Contests place doors by the SERVER's receipt time (`timeBasis: 'receipt'`),
 * so a phone-backdated knock can't land in a heat's window. Used by POST /api/sisu/sync (one rep, live heats) and by
 * the hourly settle in /api/cron/sync-setter-ramp (every eligible rep, heats that have ended), so qualifying never
 * depends on a rep opening the page.
 *
 * Money: a qualified CASH heat records its amount on the achievement (`payout_amount`) — that is a win waiting for
 * payroll, not pay. Non-cash heats record no amount. Turning wins into payroll lines is Phase 2 (not built).
 */

const SELECT_HEAT = 'id, org_id, name, trigger_metric, threshold, reward_type, reward_amount, reward_note, eligible_roles, starts_at, ends_at, status'

type HeatLite = Pick<Heat, 'id' | 'org_id' | 'name' | 'trigger_metric' | 'threshold' | 'reward_type' | 'reward_amount' | 'reward_note' | 'eligible_roles' | 'starts_at' | 'ends_at' | 'status'>

export type HeatProgress = { spiff_program_id: string; current_value: number; qualified: boolean; qualified_at: string | null }

const num = (v: unknown) => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

/** The count a heat metric reads from a person's period stats. */
export function heatMetricValue(stats: PeriodStats, metric: HeatMetric): number {
  switch (metric) {
    case 'doors_knocked':
      return stats.doors
    case 'inspections_set':
      return stats.inspectionsSet
    case 'inspections_sat':
      return stats.sits
    case 'closed_sales':
      return stats.sales
  }
}

/** Who may take part: the heat's roles (empty = everyone), active people only. */
export function heatEligible(heat: Pick<Heat, 'eligible_roles'>, person: Pick<OrgPerson, 'role' | 'active'>): boolean {
  if (person.active === false) return false
  const roles = heat.eligible_roles ?? []
  return roles.length === 0 || roles.includes(person.role)
}

/** A heat's window as `[start, end)`: `ends_at` is stored as the last instant of the end day (inclusive). */
export function heatWindowExclusive(heat: Pick<Heat, 'starts_at' | 'ends_at'>): { startIso: string; endIso: string } {
  return { startIso: new Date(heat.starts_at).toISOString(), endIso: new Date(Date.parse(heat.ends_at) + 1).toISOString() }
}

/** Current values for `people` in one heat (metrics outside the allowlist are no longer computed: null). */
export async function computeHeatValues(admin: SupabaseClient, heat: HeatLite, people: OrgPerson[]): Promise<Map<string, number> | null> {
  if (!isHeatMetric(heat.trigger_metric)) return null
  const { startIso, endIso } = heatWindowExclusive(heat)
  const [rows, orgRow] = await Promise.all([
    fetchPeriodMetricRows(admin, { orgId: heat.org_id, startIso, endIso, timeBasis: 'receipt' }),
    admin.from('orgs').select('settings').eq('id', heat.org_id).maybeSingle(),
  ])
  const contactDispositionIdSet = getContactDispositionIdSet(
    ((orgRow.data as { settings?: { canvass_dispositions?: unknown[] } } | null)?.settings?.canvass_dispositions ?? null) as never
  )
  const out = new Map<string, number>()
  for (const p of people) {
    const stats = summarizePeriodRows(rows, new Set([p.id]), { setterLane: laneForPerson(p) === 'setters', contactDispositionIdSet })
    out.set(p.id, heatMetricValue(stats, heat.trigger_metric))
  }
  return out
}

/**
 * Write progress and qualify. Progress writes only `current_value` (insert-if-missing, then update); the false → true
 * flip is a conditional update (`qualified = false`), so only one writer (sync or settle) wins and sends the message.
 */
export async function recordHeatProgress(
  admin: SupabaseClient,
  heat: HeatLite,
  values: Map<string, number>,
  opts: { nowIso: string; onlyChanged?: boolean }
): Promise<HeatProgress[]> {
  const userIds = Array.from(values.keys())
  if (userIds.length === 0) return []
  const { data: existingRows, error: existingError } = await admin
    .from('spiff_achievements')
    .select('user_id, current_value, qualified, qualified_at')
    .eq('org_id', heat.org_id)
    .eq('spiff_program_id', heat.id)
    .in('user_id', userIds)
  if (existingError) throw new Error(existingError.message)
  const existing = new Map(((existingRows ?? []) as Array<{ user_id: string; current_value: unknown; qualified: boolean; qualified_at: string | null }>).map((r) => [r.user_id, r]))

  const threshold = num(heat.threshold)
  const cashAmount = heat.reward_type === 'cash' && heat.reward_amount != null ? num(heat.reward_amount) : null
  const out: HeatProgress[] = []
  for (const [userId, value] of Array.from(values.entries())) {
    const prev = existing.get(userId)
    // Settle writes only people with something to record (no rows of zeros for everyone in the company).
    if (opts.onlyChanged && !prev && value <= 0) continue
    const previouslyQualified = prev?.qualified === true
    // Progress writes ONLY current_value. `qualified` / `qualified_at` change only through the conditional flip below,
    // so a writer holding a stale read can never reset a qualification (and re-send the message).
    if (!prev) {
      // org-scope-ok: the heat was loaded company-scoped and its org_id is stamped on the row; the key (heat, person) belongs to that heat
      const { error: insertError } = await admin.from('spiff_achievements').upsert(
        { org_id: heat.org_id, spiff_program_id: heat.id, user_id: userId, current_value: value, qualified: false, qualified_at: null },
        { onConflict: 'spiff_program_id,user_id', ignoreDuplicates: true }
      )
      if (insertError) throw new Error(insertError.message)
    }
    const { error: valueError } = await admin
      .from('spiff_achievements')
      .update({ current_value: value })
      .eq('org_id', heat.org_id)
      .eq('spiff_program_id', heat.id)
      .eq('user_id', userId)
    if (valueError) throw new Error(valueError.message)

    let didQualify = false
    if (!previouslyQualified && value >= threshold) {
      const { data: flipRows, error: flipError } = await admin
        .from('spiff_achievements')
        .update({ qualified: true, qualified_at: opts.nowIso, payout_amount: cashAmount })
        .eq('org_id', heat.org_id)
        .eq('spiff_program_id', heat.id)
        .eq('user_id', userId)
        .eq('qualified', false) // optimistic lock: one winner
        .select('id')
      if (flipError) throw new Error(flipError.message)
      didQualify = (flipRows?.length ?? 0) > 0
    }
    if (didQualify) await notifyQualified(admin, heat, userId)
    out.push({
      spiff_program_id: heat.id,
      current_value: value,
      // A lost flip means another writer already qualified this person.
      qualified: previouslyQualified || value >= threshold,
      qualified_at: didQualify ? opts.nowIso : prev?.qualified_at ?? null,
    })
  }
  return out
}

async function notifyQualified(admin: SupabaseClient, heat: HeatLite, userId: string) {
  // Best effort — a failed notification never undoes the qualification. A cash amount is a win pending payroll.
  const reward = heat.reward_type === 'cash' ? `${formatReward(heat)} pending payroll approval.` : `${formatReward(heat)}.`
  const body = `You qualified for ${heat.name}. ${reward}`
  const { error } = await admin.from('notifications').insert({
    org_id: heat.org_id,
    recipient_user_id: userId,
    actor_user_id: userId,
    type: 'sisu_heat_qualified',
    title: 'You hit it.',
    body,
  })
  if (error) {
    console.error('[sisu-heats] heat-qualified notification failed:', error)
    return
  }
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  sendPushToUserBackground(userId, 'You hit it.', body, { type: 'spiff' })
}

/** One rep's live heats (POST /api/sisu/sync). */
export async function syncHeatsForUser(admin: SupabaseClient, profile: { id: string; org_id: string; role: string }, now = new Date()): Promise<HeatProgress[]> {
  const nowIso = now.toISOString()
  const { data, error } = await admin
    .from('spiff_programs')
    .select(SELECT_HEAT)
    .eq('org_id', profile.org_id)
    .eq('status', 'active')
    .lte('starts_at', nowIso)
    .gte('ends_at', nowIso)
  if (error) throw new Error(error.message)
  const people = await loadOrgPeople(admin, profile.org_id)
  const me = people.find((p) => p.id === profile.id)
  if (!me) return []
  const out: HeatProgress[] = []
  for (const heat of (data ?? []) as HeatLite[]) {
    if (!heatEligible(heat, me)) continue
    const values = await computeHeatValues(admin, heat, [me])
    if (!values) continue
    out.push(...(await recordHeatProgress(admin, heat, values, { nowIso })))
  }
  return out
}

/**
 * End-of-heat settle (hourly cron): every ACTIVE heat whose end has passed gets final values for every eligible rep,
 * qualifies whoever hit it, then moves to `completed` (conditional on still being active, so a second run is a no-op).
 */
export async function settleEndedHeats(admin: SupabaseClient, orgId: string, now = new Date()): Promise<{ settled: number; qualified: number }> {
  const nowIso = now.toISOString()
  const { data, error } = await admin
    .from('spiff_programs')
    .select(SELECT_HEAT)
    .eq('org_id', orgId)
    .eq('status', 'active')
    .lt('ends_at', nowIso)
  if (error) throw new Error(error.message)
  const heats = (data ?? []) as HeatLite[]
  if (heats.length === 0) return { settled: 0, qualified: 0 }
  const people = await loadOrgPeople(admin, orgId)
  let settled = 0
  let qualified = 0
  for (const heat of heats) {
    const eligible = people.filter((p) => heatEligible(heat, p))
    const values = await computeHeatValues(admin, heat, eligible)
    if (values) {
      const progress = await recordHeatProgress(admin, heat, values, { nowIso, onlyChanged: true })
      qualified += progress.filter((p) => p.qualified && p.qualified_at === nowIso).length
    }
    const { data: done, error: doneError } = await admin
      .from('spiff_programs')
      .update({ status: 'completed' })
      .eq('org_id', orgId)
      .eq('id', heat.id)
      .eq('status', 'active')
      .select('id')
    if (doneError) throw new Error(doneError.message)
    if ((done?.length ?? 0) > 0) settled += 1
  }
  return { settled, qualified }
}
