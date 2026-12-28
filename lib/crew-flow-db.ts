/**
 * Server side of the crew day flow (rules in lib/crew-flow.ts). Reads, plus two small writers that have no other home:
 *  - `saveCrewDayLoad`: "Pallets loaded on truck" (crew_day_loads, migration 202612190130);
 *  - `notifyOfficeCrewProblem`: the office bell when a crew can't finish / skips a job stop (after the existing roll writer moved it).
 * The next-stop gate (`crewStartRefusal`) is called by the crew clock route before `applyClockTap` — the clock writer itself is unchanged.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { flowStopsOf, parsePalletsLoaded, problemBell, startRefusal, type CrewProblem, type ScopeLine } from '@/lib/crew-flow'
import { formatDateWeekday } from '@/lib/format'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { detectTradesFromLineItems, loadOrgTrades } from '@/lib/org-trades'
import { canSeeAllReminders } from '@/lib/reminders'
import { ymdInZone } from '@/lib/service-plans'
import { loadVisits } from '@/lib/service-plans-db'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { TIME_ENTRY_COLUMNS, entryFromRow, entryStops, localTimeToInstant } from '@/lib/time-tracking'
import type { ClockTap } from '@/lib/time-tracking'

type Fail = { ok: false; status: number; error: string }
type Crew = { orgId: string; subId: string }
export const CREW_FLOW_NOT_READY = 'Pallets loaded needs a database update first (migration 202612190130). Nothing was saved.'

/** Which of the crew's stops have job time today (any person, filed under this crew) and which have a clock running now. */
export async function loadCrewStopClock(admin: SupabaseClient, crew: Crew, today: string, timeZone: string): Promise<{ running: Set<string>; worked: Set<string> }> {
  const dayStart = (localTimeToInstant(today, '00:00', timeZone) ?? new Date(Date.now() - 24 * 3_600_000)).toISOString()
  const { data, error } = await orgDb(admin, crew.orgId)
    .from('time_entries')
    .select(TIME_ENTRY_COLUMNS)
    .eq('kind', 'work')
    .eq('sub_id', crew.subId)
    .is('removed_at', null)
    .or(`ended_at.is.null,started_at.gte.${dayStart}`)
  if (error) throw error
  const running = new Set<string>()
  const worked = new Set<string>()
  for (const r of (data ?? []) as Array<Record<string, unknown>>) {
    const e = entryFromRow(r)
    for (const st of entryStops(e)) {
      if (!st.workOrderId) continue
      if (!e.endedAt) running.add(st.workOrderId)
      else if (e.startedAt >= dayStart) worked.add(st.workOrderId)
    }
  }
  return { running, worked }
}

/**
 * The server half of "only the next stop can be started": a crew-link job clock-in on a later stop is refused until the stop before it is
 * Done or Skipped (lib/crew-flow.ts startRefusal). Only `clock_in` with stops is checked. A read failure lets the tap through (logged):
 * the clock is people's pay, and this is a workflow guard, not an access rule.
 */
export async function crewStartRefusal(admin: SupabaseClient, crew: Crew, tap: Pick<ClockTap, 'action' | 'workOrderId' | 'workOrderIds'>, now = new Date()): Promise<string | null> {
  if (tap.action !== 'clock_in') return null
  const targets = tap.workOrderIds.length > 1 ? tap.workOrderIds : tap.workOrderId ? [tap.workOrderId] : []
  if (targets.length === 0) return null
  try {
    const tz = await loadOrgTimeZone(admin, crew.orgId)
    const today = ymdInZone(now, tz)
    const [visits, projects, clock] = await Promise.all([
      loadVisits(admin, crew.orgId, { from: today, to: today, subId: crew.subId, accessNotes: false }),
      loadCrewProjectStops(admin, crew, today, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }),
      loadCrewStopClock(admin, crew, today, tz),
    ])
    const ordered = flowStopsOf(visits, projects, clock)
    const workedOpen = new Set(Array.from(clock.worked).filter((id) => projects.some((p) => p.id === id && p.status !== 'completed')))
    return startRefusal(ordered, targets, { running: clock.running, workedOpen })
  } catch (e) {
    console.error('[crew-flow] next-stop check failed; tap let through', crew.orgId, e)
    return null
  }
}


// ---------------------------------------------------------------------------------------------------------------------
// Remembered crew: who worked with this crew on its last working day
// ---------------------------------------------------------------------------------------------------------------------

/** People with time filed under this crew on its most recent working day before today (last 14 days). Empty = nobody known. */
export async function loadRememberedCrew(admin: SupabaseClient, crew: Crew, today: string, timeZone: string): Promise<string[]> {
  const dayStart = localTimeToInstant(today, '00:00', timeZone)
  if (!dayStart) return []
  const { data, error } = await orgDb(admin, crew.orgId)
    .from('time_entries')
    .select('user_id, started_at')
    .eq('sub_id', crew.subId)
    .in('kind', ['shift', 'work'])
    .is('removed_at', null)
    .not('user_id', 'is', null)
    .lt('started_at', dayStart.toISOString())
    .gte('started_at', new Date(dayStart.getTime() - 14 * 86_400_000).toISOString())
    .order('started_at', { ascending: false })
    .limit(500)
  if (error) return []
  const rows = (data ?? []) as Array<{ user_id: string; started_at: string }>
  if (rows.length === 0) return []
  const lastDay = ymdInZone(new Date(rows[0].started_at), timeZone)
  return Array.from(new Set(rows.filter((r) => ymdInZone(new Date(r.started_at), timeZone) === lastDay).map((r) => r.user_id)))
}

// ---------------------------------------------------------------------------------------------------------------------
// Load list: lot work as crew scope, and pallets loaded on the truck
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A lot job's live work lines as crew scope (name, quantity, unit — never a price): a lot has no quote, so its run sheet has no sold
 * scope; this is what the crew lays. Left out: the automatic small-order charge, lines already billed, and items a crew added in the field
 * (extras, not the plan). A line whose words name a trade (the company's own trade detection, `detectTradesFromLineItems`) shows only to
 * the crew doing that trade on the job, so the sod crew never sees the grading. A failed read = nothing for that job.
 */
export async function loadCrewLotScope(admin: SupabaseClient, orgId: string, stops: ReadonlyArray<{ jobId: string; trade: string | null }>): Promise<Record<string, ScopeLine[]>> {
  const out: Record<string, ScopeLine[]> = {}
  const ids = Array.from(new Set(stops.map((x) => x.jobId)))
  if (ids.length === 0) return out
  const db = orgDb(admin, orgId)
  const read = (cols: string) => db.from('lot_work_lines').select(cols).in('job_id', ids).is('removed_at', null).is('invoice_id', null).order('created_at', { ascending: true })
  let res = await read('job_id, description, unit, qty, auto_kind, crew_sub_id')
  if (res.error && (isMissingColumn(res.error, 'crew_sub_id') || isMissingColumn(res.error, 'auto_kind'))) res = await read('job_id, description, unit, qty')
  if (res.error) {
    if (!isMissingTable(res.error)) console.error('[crew-flow] lot scope not read', res.error.message)
    return out
  }
  const trades = await loadOrgTrades(admin, orgId).catch(() => null)
  const crewTrades = new Map<string, Set<string>>()
  for (const st of stops) if (st.trade) (crewTrades.get(st.jobId) ?? crewTrades.set(st.jobId, new Set()).get(st.jobId)!).add(st.trade)
  for (const r of (res.data ?? []) as unknown as Array<{ job_id: string; description: string | null; unit: string | null; qty: number | string; auto_kind?: string | null; crew_sub_id?: string | null }>) {
    if (r.auto_kind || r.crew_sub_id) continue
    const name = (r.description ?? '').trim()
    if (!name) continue
    const named = trades ? detectTradesFromLineItems([{ name }], trades) : []
    const mine = crewTrades.get(r.job_id)
    if (named.length > 0 && mine && !named.some((t) => mine.has(t))) continue
    ;(out[r.job_id] ??= []).push({ name, qty: Number(r.qty) || 0, unit: r.unit })
  }
  return out
}

/**
 * Is this link's crew our own clocking crew (`sub_contractors.tracks_time`)? A sub link is not. Used to keep subs from adding lot items
 * (open owner decision, 2026-12-19: hidden and refused for subs until the owner says otherwise). A read error = not ours (fails closed).
 */
export async function crewIsOwnCrew(admin: SupabaseClient, crew: Crew): Promise<boolean> {
  return (await ownCrewState(admin, crew.orgId, crew.subId)) === true
}

/** THE "is this crew ours" read (`sub_contractors.tracks_time`): true = our own clocking crew, false = an outside sub, null = unreadable / not this company's crew. */
export async function ownCrewState(admin: SupabaseClient, orgId: string, subId: string): Promise<boolean | null> {
  const { data, error } = await orgDb(admin, orgId).from('sub_contractors').select('tracks_time').eq('id', subId).maybeSingle()
  if (error || !data) return null
  return (data as { tracks_time?: boolean | null }).tracks_time === true
}

export type CrewDayLoad = { ready: boolean; palletsLoaded: number | null }

/** "Pallets loaded on truck" for one crew and day. Not ready (migration missing / read error) = the field is hidden. */
export async function loadCrewDayLoad(admin: SupabaseClient, crew: Crew, day: string): Promise<CrewDayLoad> {
  const { data, error } = await orgDb(admin, crew.orgId).from('crew_day_loads').select('pallets_loaded').eq('sub_id', crew.subId).eq('day', day).maybeSingle()
  if (error) {
    if (!isMissingTable(error)) console.error('[crew-flow] load read failed', error.message)
    return { ready: false, palletsLoaded: null }
  }
  const v = (data as { pallets_loaded?: number | string | null } | null)?.pallets_loaded
  return { ready: true, palletsLoaded: v == null ? null : Number(v) }
}

/** ONE writer of crew_day_loads: one row per company + crew + day (a second save replaces it; blank stores null). */
export async function saveCrewDayLoad(admin: SupabaseClient, crew: Crew & { label: string }, day: string, input: unknown): Promise<{ ok: true; palletsLoaded: number | null } | Fail> {
  const parsed = parsePalletsLoaded(input)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const { error } = await orgDb(admin, crew.orgId)
    .from('crew_day_loads')
    .upsert({ sub_id: crew.subId, day, pallets_loaded: parsed.value, updated_by_label: crew.label.slice(0, 120), updated_at: new Date().toISOString() }, { onConflict: 'org_id,sub_id,day' })
  if (error) {
    if (isMissingTable(error)) return { ok: false, status: 503, error: CREW_FLOW_NOT_READY }
    console.error('[crew-flow] load save failed', error.message)
    return { ok: false, status: 500, error: 'Could not save. Try again.' }
  }
  return { ok: true, palletsLoaded: parsed.value }
}

// ---------------------------------------------------------------------------------------------------------------------
// Office bell
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Tell the office a crew couldn't finish / skipped a job stop (after the roll moved it). Bell to every active office person (owners,
 * admins, operations — `canSeeAllReminders`) plus a phone push. Best effort: a failure is logged, never undoes the roll.
 */
export async function notifyOfficeCrewProblem(admin: SupabaseClient, crew: Crew & { crewName: string }, o: { problem: CrewProblem; stopLabel: string; toDay: string; jobId: string | null }): Promise<void> {
  try {
    const db = orgDb(admin, crew.orgId)
    const { data: people } = await db.from('users').select('id, role, is_super_admin, active').eq('active', true)
    const to = ((people ?? []) as Array<{ id: string; role: string | null; is_super_admin: boolean | null; active: boolean | null }>).filter((u) => canSeeAllReminders(u)).map((u) => u.id)
    if (to.length === 0) return
    const { title, body } = problemBell(o.problem, { crewName: crew.crewName, stopLabel: o.stopLabel, toDayLabel: formatDateWeekday(o.toDay) })
    const link = o.jobId ? `/ops/jobs/${o.jobId}` : `/ops/schedule?view=visits&day=${o.toDay}`
    const { error } = await db.from('notifications').insert(to.map((id) => ({ recipient_user_id: id, actor_user_id: null, type: 'crew_problem', title, body, link_url: link, data: { sub_id: crew.subId, job_id: o.jobId } })))
    if (error) return console.error('[crew-flow] office bell failed', error.message)
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    for (const id of to) sendPushToUserBackground(id, title, body.slice(0, 120), { type: 'crew_problem', url: link })
  } catch (e) {
    console.error('[crew-flow] office bell failed', e)
  }
}
