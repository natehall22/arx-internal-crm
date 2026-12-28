import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgPeople, type OrgPerson } from '@/lib/dashboard-member-scope'
import { formatReward } from '@/lib/incentive-metrics'
import { fetchPeriodMetricRows, getContactDispositionIdSet, loadCountsSoftWash, saleOpportunityIds, summarizePeriodRows, withoutSoftWashSales, type PeriodStats } from '@/lib/reporting/period-metrics'
import { loadOrgFeatures } from '@/lib/org-features'
import { laneForPerson } from '@/lib/reporting/rankings'
import { CASH_ASK_OFFICE } from '@/lib/sisu-contest-rules'
import { isHeatMetric, type HeatMetric } from '@/lib/sisu-heat-input'
import { orgDb } from '@/lib/supabase/org-db'
import type { Heat } from '@/lib/types/incentive'

/**
 * Heat (threshold contest) progress — the SAME counts as the leaderboard (lib/reporting/period-metrics.ts through
 * the one board-door rule), never a copy. Contests place doors by the SERVER's receipt time (`timeBasis: 'receipt'`),
 * so a phone-backdated knock can't land in a heat's window. Used by POST /api/sisu/sync (one rep, live heats) and by
 * the hourly settle in /api/cron/sync-setter-ramp (every eligible rep, heats that have ended), so qualifying never
 * depends on a rep opening the page.
 *
 * Money: a qualified CASH heat records its amount on the achievement (`payout_amount`) — that is a win waiting for
 * payroll, not pay. Non-cash heats record no amount. A PRIZE heat's win becomes one prize store request
 * (lib/sisu-heat-prize.ts); no money, no payroll line.
 */

const SELECT_HEAT = 'id, org_id, name, trigger_metric, threshold, reward_type, reward_amount, reward_note, eligible_roles, starts_at, ends_at, status'

type HeatLite = Pick<Heat, 'id' | 'org_id' | 'name' | 'trigger_metric' | 'threshold' | 'reward_type' | 'reward_amount' | 'reward_note' | 'eligible_roles' | 'starts_at' | 'ends_at' | 'status'>

export type HeatProgress = { spiff_program_id: string; user_id: string; current_value: number; qualified: boolean; qualified_at: string | null }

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
    case 'soft_wash_sales':
      return stats.softWashSales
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
  return (await computeHeat(admin, heat, people))?.values ?? null
}

/** Values plus, per person, the sales behind a sales count (kept on a qualified achievement for the KR-97 flag). */
async function computeHeat(admin: SupabaseClient, heat: HeatLite, people: OrgPerson[]): Promise<{ values: Map<string, number>; saleIds: Map<string, string[]> } | null> {
  if (!isHeatMetric(heat.trigger_metric)) return null
  const { startIso, endIso } = heatWindowExclusive(heat)
  const [allRows, orgRow, countsSoftWash] = await Promise.all([
    fetchPeriodMetricRows(admin, { orgId: heat.org_id, startIso, endIso, timeBasis: 'receipt' }),
    admin.from('orgs').select('settings').eq('id', heat.org_id).maybeSingle(),
    loadCountsSoftWash(admin, heat.org_id, 'spiff_programs', heat.id),
  ])
  // A heat already running when soft wash became a sale keeps the count it started with (migration 202612210100).
  const rows = countsSoftWash || heat.trigger_metric === 'soft_wash_sales' ? allRows : withoutSoftWashSales(allRows)
  const contactDispositionIdSet = getContactDispositionIdSet(
    ((orgRow.data as { settings?: { canvass_dispositions?: unknown[] } } | null)?.settings?.canvass_dispositions ?? null) as never
  )
  const out = new Map<string, number>()
  const saleIds = new Map<string, string[]>()
  for (const p of people) {
    const only = new Set([p.id])
    const stats = summarizePeriodRows(rows, only, { setterLane: laneForPerson(p) === 'setters', contactDispositionIdSet })
    out.set(p.id, heatMetricValue(stats, heat.trigger_metric))
    if (heat.trigger_metric === 'closed_sales') saleIds.set(p.id, saleOpportunityIds(rows, only))
    if (heat.trigger_metric === 'soft_wash_sales') saleIds.set(p.id, saleOpportunityIds({ ...rows, sales: rows.sales.filter((r) => r.soft_wash) }, only))
  }
  return { values: out, saleIds }
}

/**
 * Write progress and qualify. Progress writes only `current_value` (insert-if-missing, then update); the false → true
 * flip is a conditional update (`qualified = false`), so only one writer (sync or settle) wins and sends the message.
 */
export async function recordHeatProgress(
  admin: SupabaseClient,
  heat: HeatLite,
  values: Map<string, number>,
  opts: { nowIso: string; onlyChanged?: boolean; cashOnPayroll?: boolean }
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
        .update({ qualified: true, qualified_at: opts.nowIso, payout_amount: cashAmount, ...(cashAmount != null && opts.cashOnPayroll ? { cash_on_payroll: true } : {}) })
        .eq('org_id', heat.org_id)
        .eq('spiff_program_id', heat.id)
        .eq('user_id', userId)
        .eq('qualified', false) // optimistic lock: one winner
        .select('id')
      if (flipError) throw new Error(flipError.message)
      didQualify = (flipRows?.length ?? 0) > 0
    }
    if (didQualify) {
      // A prize heat: the win becomes ONE prize store request (owner approves and hands out). Only the flip's winner makes
      // it here; the settle re-ensures it for every qualified person (idempotent key), so a failed insert is retried.
      if (heat.reward_type === 'prize') await (await import('@/lib/sisu-heat-prize')).awardHeatPrize(admin, heat, userId)
      await notifyQualified(admin, heat, userId)
    }
    out.push({
      spiff_program_id: heat.id,
      user_id: userId,
      current_value: value,
      // A lost flip means another writer already qualified this person.
      qualified: previouslyQualified || value >= threshold,
      qualified_at: didQualify ? opts.nowIso : prev?.qualified_at ?? null,
    })
  }
  return out
}

/**
 * Is a cash heat won now paid through payroll? Yes when the Sisu Phase 2 migration is applied and the company runs payroll
 * in the CRM — decided at the moment of qualifying and stored on the win (`cash_on_payroll`), so a win is either on payroll
 * or paid by hand, never both (review M2 / L7: no date cutoff). Only asked when the heat pays cash.
 */
export async function heatCashOnPayroll(admin: SupabaseClient, orgId: string, heats: ReadonlyArray<Pick<HeatLite, 'reward_type'>>): Promise<boolean> {
  if (!heats.some((h) => h.reward_type === 'cash')) return false
  const { contestsAvailable, companyUsesCrmPayroll } = await import('@/lib/sisu-contests-db')
  return (await contestsAvailable(admin, orgId)) && (await companyUsesCrmPayroll(admin, orgId))
}

async function notifyQualified(admin: SupabaseClient, heat: HeatLite, userId: string) {
  // Best effort — a failed notification never undoes the qualification. A cash amount is a win pending payroll (never promised with payroll off).
  const cashOff = heat.reward_type === 'cash' && !(await loadOrgFeatures(admin, heat.org_id)).payroll
  const reward = cashOff ? `${CASH_ASK_OFFICE}.` : heat.reward_type === 'cash' ? `${formatReward(heat)} pending payroll approval.` : `${formatReward(heat)}.`
  await sendSisuNotice(admin, heat.org_id, userId, { type: 'sisu_heat_qualified', title: 'You hit it.', body: `You qualified for ${heat.name}. ${reward}` })
}

/**
 * THE Sisu alert path (heats and contests): an in-app notification row, then the iPhone push (APNs) in the background.
 * Best effort: a failure is logged and never undoes what the caller decided. Callers send only after a conditional flip
 * changed a row, so a retry or a second runner never sends twice.
 */
export async function sendSisuNotice(admin: SupabaseClient, orgId: string, userId: string, n: { type: string; title: string; body: string; push?: Record<string, unknown>; link?: string }): Promise<void> {
  const { error } = await admin.from('notifications').insert({
    org_id: orgId,
    recipient_user_id: userId,
    actor_user_id: userId,
    type: n.type,
    title: n.title,
    body: n.body,
    ...(n.link ? { link_url: n.link } : {}),
  })
  if (error) {
    console.error('[sisu] notification failed:', n.type, error)
    return
  }
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  sendPushToUserBackground(userId, n.title, n.body, n.push ?? { type: 'spiff' })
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
  const mine = ((data ?? []) as HeatLite[]).filter((h) => heatEligible(h, me))
  const cashOnPayroll = await heatCashOnPayroll(admin, profile.org_id, mine)
  for (const heat of mine) {
    const values = await computeHeatValues(admin, heat, [me])
    if (!values) continue
    out.push(...(await recordHeatProgress(admin, heat, values, { nowIso, cashOnPayroll })))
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
  const cashOnPayroll = await heatCashOnPayroll(admin, orgId, heats)
  let settled = 0
  let qualified = 0
  for (const heat of heats) {
    const eligible = people.filter((p) => heatEligible(heat, p))
    const computed = await computeHeat(admin, heat, eligible)
    let progress: HeatProgress[] = []
    if (computed) {
      progress = await recordHeatProgress(admin, heat, computed.values, { nowIso, onlyChanged: true, cashOnPayroll })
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
    if ((done?.length ?? 0) > 0) {
      settled += 1
      // Only the runner whose flip completed the heat does the end-of-heat side effects (once).
      await afterHeatCompleted(admin, heat, progress, computed?.saleIds ?? new Map(), people)
    }
  }
  return { settled, qualified }
}

/**
 * After the completed flip: keep the sales behind each qualified sales heat (KR-97: a later cancel is flagged for the
 * owner, never clawed back), and tell everyone who took part that the heat is over. Best effort, after the commit: a
 * failure warns and continues (lesson 2026-11-24). `counted_sale_ids` arrives with migration 202612160100; before it
 * the write fails and is skipped.
 */
async function afterHeatCompleted(admin: SupabaseClient, heat: HeatLite, progress: HeatProgress[], saleIds: Map<string, string[]>, people: OrgPerson[]) {
  const db = orgDb(admin, heat.org_id)
  if (heat.reward_type === 'prize') {
    // Every qualified person has exactly one prize request (a live-sync win whose insert failed gets it now).
    const { data: winners, error: wErr } = await db.from('spiff_achievements').select('user_id').eq('spiff_program_id', heat.id).eq('qualified', true)
    if (wErr) console.warn('[sisu-heats] prize winners not read:', wErr.message)
    const { awardHeatPrize } = await import('@/lib/sisu-heat-prize')
    for (const w of (winners ?? []) as Array<{ user_id: string }>) await awardHeatPrize(admin, heat, w.user_id)
  }
  for (const p of progress) {
    const userId = p.user_id
    if (!userId || !p.qualified) continue
    const ids = saleIds.get(userId)
    if (!ids?.length) continue
    const { error } = await db.from('spiff_achievements').update({ counted_sale_ids: ids }).eq('spiff_program_id', heat.id).eq('user_id', userId).is('counted_sale_ids', null)
    if (error) console.warn('[sisu-heats] counted sales not kept (migration 202612160100 not applied?):', error.message)
  }
  const names = new Map(people.map((x) => [x.id, x]))
  for (const p of progress) {
    const userId = p.user_id
    // Whoever qualified already got "You hit it." (once, from the flip): one message per person, never two.
    if (!userId || p.qualified || names.get(userId)?.active === false) continue
    await sendSisuNotice(admin, heat.org_id, userId, { type: 'sisu_heat_ended', title: `${heat.name} is over`, body: `${heat.name} is over. You finished with ${p.current_value}.` })
  }
}

/**
 * "A heat is starting": once per heat (conditional flip on `start_alerted_at`, migration 202612160100), to the active
 * people it is open to who are on a Sisu board. Before the migration the read fails and nothing is sent.
 */
export async function alertStartedHeats(admin: SupabaseClient, orgId: string, now = new Date()): Promise<number> {
  const nowIso = now.toISOString()
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('spiff_programs').select(SELECT_HEAT).eq('status', 'active').lte('starts_at', nowIso).gte('ends_at', nowIso).is('start_alerted_at', null)
  if (error) return 0
  const heats = (data ?? []) as HeatLite[]
  if (!heats.length) return 0
  const people = await loadOrgPeople(admin, orgId)
  const payrollOff = !(await loadOrgFeatures(admin, orgId)).payroll
  let sent = 0
  for (const heat of heats) {
    const { data: flipped, error: flipError } = await db.from('spiff_programs').update({ start_alerted_at: nowIso }).eq('id', heat.id).is('start_alerted_at', null).select('id')
    if (flipError || !(flipped?.length ?? 0)) continue
    for (const p of people) {
      if (!heatEligible(heat, p) || laneForPerson(p) === null) continue
      await sendSisuNotice(admin, orgId, p.id, { type: 'sisu_heat_started', title: `${heat.name} has started`, body: `${heat.name} is live. ${heat.reward_type === 'cash' && payrollOff ? CASH_ASK_OFFICE : formatReward(heat)}.` })
      sent += 1
    }
  }
  return sent
}

/**
 * The pay date a rep sees for each of their cash heat wins: from THEIR payroll line for the heat (key
 * `sisu:heat:<heat>:<person>`), once the owner approved it. The ONE reader for /sisu and the iPhone payload (the old
 * achievement payroll_period_id is not written by anything).
 */
export async function loadHeatPayDates(admin: SupabaseClient, orgId: string, userId: string, heatIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!heatIds.length) return out
  const { heatCashKey } = await import('@/lib/sisu-contest-rules')
  const { data } = await orgDb(admin, orgId)
    .from('payroll_bonus_lines')
    .select('source_key, status, period:payroll_periods!payroll_bonus_lines_payroll_period_id_fkey ( scheduled_pay_date )')
    .eq('user_id', userId)
    .in('source_key', heatIds.map((id) => heatCashKey(id, userId)))
    .in('status', ['approved', 'paid'])
  for (const row of (data ?? []) as Array<{ source_key: string; period: unknown }>) {
    const period = Array.isArray(row.period) ? row.period[0] : row.period
    const date = (period as { scheduled_pay_date?: string | null } | null)?.scheduled_pay_date
    const heatId = row.source_key.split(':')[2]
    if (date && heatId) out.set(heatId, date)
  }
  return out
}
