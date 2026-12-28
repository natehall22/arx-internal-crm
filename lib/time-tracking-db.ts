/**
 * Crew time clock — the ONE writer of `time_entries` / `crew_members` / `time_entry_changes`, and the feeds from the
 * clock into payroll hours (`saveHoursEntries`) and job labor cost (`job_cost_lines` source 'time_entries').
 * Rules live in lib/time-tracking.ts (pure). Every table here is service-role only (RLS on, no policies).
 *
 * Who may tap for whom:
 *  - a crew phone link (/crew/day/<token>): the members of THAT crew, only when the crew `tracks_time`;
 *  - a signed-in person on a job page: themselves, plus the members of every time-tracked crew they lead;
 *  - the office (payroll admins): anyone in the company, from the time list, with a reason, while the week is open.
 *
 * Not atomic across rows: a move closes the old entry, then opens the new one. If the open fails the old one is
 * re-opened (compensation); the partial unique indexes stop a person ever having two open clocks.
 */
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { listCap } from '@/lib/list-cap'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Queue as TodayQueue } from '@/lib/today'

import { diffFields, type FieldChange } from '@/lib/change-log'
import { orgTimeZone } from '@/lib/cron-orgs'
import { NEW_COST_LINE_PAYROLL_FLAGS } from '@/lib/job-cost-ledger'
import { loadPlanForWeek, saveHoursEntries } from '@/lib/payroll-hours'
import { resolveHourlyRate } from '@/lib/payroll-hourly-rate'
import { findOrCreateWeek, findWeekNear, PERIOD_COLS, periodIsEditable } from '@/lib/payroll-periods'
import { isCrewFieldRole, isFieldRoleLike } from '@/lib/permissions'
import { isMissingColumn, isMissingFunctionNamed, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { readOrgFeatureSettings, resolveOrgFeatures } from '@/lib/org-features'
import { isMachineItem } from '@/lib/truck-sheet'
import { loadStartAwayOn } from '@/lib/start-away-db'
import { startFlagFor } from '@/lib/crew-flow'
import {
  ENTRY_FIELD_LABELS,
  PEOPLE_ACTIONS,
  allocateShiftTime,
  shiftReminderAfterHours,
  TIME_ENTRY_COLUMNS,
  entryStops,
  isSplitEntry,
  stopShareSeconds,
  clipIntervals,
  entryFromRow,
  formatDuration,
  localDayWindows,
  localYmd,
  localTimeToInstant,
  paidTime,
  paidTimeByDay,
  readTimeTrackingSettings,
  resolveTapTime,
  tapTimeRules,
  splitOvertime,
  subtractIntervals,
  stopWorkIntervals,
  totalSeconds,
  weekWarnings,
  type ClockTap,
  type EntryEdit,
  type Interval,
  type PaidDay,
  type TimeEntry,
  type TimeKind,
  type TimeTrackingSettings,
  type TimeWarning,
} from '@/lib/time-tracking'
import { addDaysYmd, addWeeks, cutoffInstantForYmd, cutoffYmd, daysBetweenYmd, localInstant, nextWeekCutoff, readPayWeekSchedule, sameWeekEnding, weekCutoffContaining, type PayWeekSchedule } from '@/lib/payroll-week-schedule'
import { loadPrevCutoff } from '@/lib/payroll-week-schedule-server'

type Fail = { ok: false; status: number; error: string }

/** "That table / column is not there yet" — migration 202611110070 not applied. */
export function isTimeTrackingNotReadyError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return isMissingTable(error) || isMissingColumn(error, 'tracks_time') || isMissingColumn(error, 'time_week_ending') || /time_entr|crew_members/.test(String(error.message ?? '')) && /does not exist|could not find/i.test(String(error.message ?? ''))
}
export const TIME_TRACKING_NOT_READY = 'The time clock turns on once the database update for it is applied.'
/** The day clock needs migration 202611300040 (a 'shift' row is refused by the older kind / where checks). */
export const DAY_CLOCK_NOT_READY = 'The day clock turns on once its database update is applied — ask the office.'
export function isDayClockNotReadyError(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && error.code === '23514' && /time_entries_(kind|where)/.test(String(error.message ?? ''))
}

// ---------------------------------------------------------------------------------------------------------------------
// Company settings + time zone (one read)
// ---------------------------------------------------------------------------------------------------------------------

/** `payWeek` = the company's pay-week schedule (lib/payroll-week-schedule.ts) — the ONE week rule clock time is bucketed by. */
export type ClockConfig = { settings: TimeTrackingSettings; timeZone: string; payWeek: PayWeekSchedule }

export async function loadClockConfig(admin: SupabaseClient, orgId: string): Promise<ClockConfig> {
  const { data } = await admin.from('orgs').select('timezone, tt:settings->timeTracking, pw:settings->payWeek').eq('id', orgId).maybeSingle()
  const row = (data ?? {}) as { timezone?: unknown; tt?: unknown; pw?: unknown }
  const timeZone = orgTimeZone(row.timezone)
  // Same reading as loadPayWeekSchedule (lib/payroll-week-schedule-server.ts): saved schedule if valid, else the legacy week.
  return { settings: readTimeTrackingSettings(row.tt ?? {}), timeZone, payWeek: readPayWeekSchedule({ payWeek: row.pw ?? undefined }, timeZone) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pay weeks: the company's schedule (lib/payroll-week-schedule.ts) + the weeks already stored
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The cutoff of the pay week an instant belongs to. Normally the company's schedule (`weekCutoffContaining`); but a week
 * already stored that closes between the instant and that cutoff wins — e.g. an old Wednesday week right after the owner
 * moved the pay week to Sundays — so clock time is never paid in two overlapping weeks.
 */
export async function clockWeekCutoff(admin: SupabaseClient, orgId: string, at: Date, pw: PayWeekSchedule): Promise<Date> {
  const scheduled = weekCutoffContaining(at, pw)
  const { data, error } = await admin
    .from('payroll_periods')
    .select('cutoff_at')
    .eq('org_id', orgId)
    .neq('status', 'cancelled')
    .gte('cutoff_at', at.toISOString())
    .lt('cutoff_at', scheduled.toISOString())
    .order('cutoff_at', { ascending: true })
    .limit(1)
  if (error) throw error
  const stored = (data ?? [])[0]?.cutoff_at as string | undefined
  // A stored cutoff on the scheduled cutoff's own date is that week (hand-typed legacy hour): findWeekNear matches it by date.
  return stored && cutoffYmd(stored, pw) !== cutoffYmd(scheduled, pw) ? new Date(stored) : scheduled
}

/**
 * The cutoff just before the week closing at `cutoff` (the week starts 1 ms after it): the stored week before it when that is
 * 1–13 days back — the same neighbour rule payroll uses for the week's days (`weekDays`) — else one schedule week back.
 */
export async function clockWeekPrevCutoff(admin: SupabaseClient, orgId: string, cutoff: Date, pw: PayWeekSchedule): Promise<Date> {
  const prev = await loadPrevCutoff(admin, orgId, null, cutoff.toISOString())
  if (prev) {
    const gap = daysBetweenYmd(cutoffYmd(prev, pw), cutoffYmd(cutoff, pw))
    if (gap >= 1 && gap <= 13) return new Date(prev)
  }
  return addWeeks(cutoff, -1, pw)
}

// ---------------------------------------------------------------------------------------------------------------------
// Crews
// ---------------------------------------------------------------------------------------------------------------------

/** Who a tap may name. `readOnly` = a plain crew member whose crew HAS a lead: only the lead clocks that crew (server-enforced in applyClockTap). */
export type ClockPersonInfo = { name: string; subId: string | null; isLead: boolean; readOnly?: boolean }

export type CrewMember = { userId: string; name: string; isLead: boolean }
export type CrewRoster = { subId: string; name: string; tracksTime: boolean; members: CrewMember[] }

/** One crew with its ACTIVE members (leads first, then by name). Null when the crew isn't this company's. */
export async function loadCrewRoster(admin: SupabaseClient, orgId: string, subId: string): Promise<CrewRoster | null> {
  const db = orgDb(admin, orgId)
  const { data: sub, error } = await db.from('sub_contractors').select('id, company_name, tracks_time, active').eq('id', subId).maybeSingle()
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return null
    throw error
  }
  if (!sub) return null
  const s = sub as { id: string; company_name: string | null; tracks_time: boolean | null }
  const members = await loadMembers(admin, orgId, [s.id])
  return { subId: s.id, name: s.company_name ?? 'Crew', tracksTime: s.tracks_time === true, members: members.get(s.id) ?? [] }
}

async function loadMembers(admin: SupabaseClient, orgId: string, subIds: string[]): Promise<Map<string, CrewMember[]>> {
  const out = new Map<string, CrewMember[]>()
  if (subIds.length === 0) return out
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('crew_members').select('sub_id, user_id, is_lead').in('sub_id', subIds)
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return out
    throw error
  }
  const rows = (data ?? []) as Array<{ sub_id: string; user_id: string; is_lead: boolean }>
  const names = await loadActiveNames(admin, orgId, rows.map((r) => r.user_id))
  for (const r of rows) {
    const name = names.get(r.user_id)
    if (!name) continue // left the company: no longer on the crew screen (their entries stay)
    const list = out.get(r.sub_id) ?? []
    list.push({ userId: r.user_id, name, isLead: r.is_lead === true })
    out.set(r.sub_id, list)
  }
  for (const list of Array.from(out.values())) list.sort((a, b) => Number(b.isLead) - Number(a.isLead) || a.name.localeCompare(b.name))
  return out
}

async function loadActiveNames(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (unique.length === 0) return out
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name, active').in('id', unique)
  for (const u of (data ?? []) as Array<{ id: string; full_name: string | null; active: boolean | null }>) {
    if (u.active === false) continue
    out.set(u.id, u.full_name || 'Unnamed')
  }
  return out
}

export async function loadAnyNames(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (unique.length === 0) return out
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', unique)
  for (const u of (data ?? []) as Array<{ id: string; full_name: string | null }>) out.set(u.id, u.full_name || 'Unnamed')
  return out
}

/** Time-tracked, active crews this person leads (signed-in "Clock in crew"). */
export async function loadCrewsLedBy(admin: SupabaseClient, orgId: string, userId: string): Promise<CrewRoster[]> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('crew_members').select('sub_id').eq('user_id', userId).eq('is_lead', true)
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return []
    throw error
  }
  const subIds = ((data ?? []) as Array<{ sub_id: string }>).map((r) => r.sub_id)
  if (subIds.length === 0) return []
  const { data: subs } = await db.from('sub_contractors').select('id, company_name, tracks_time, active').in('id', subIds)
  const live = ((subs ?? []) as Array<{ id: string; company_name: string | null; tracks_time: boolean | null; active: boolean | null }>).filter((s) => s.tracks_time === true && s.active !== false)
  const members = await loadMembers(admin, orgId, live.map((s) => s.id))
  return live.map((s) => ({ subId: s.id, name: s.company_name ?? 'Crew', tracksTime: true, members: members.get(s.id) ?? [] }))
}

/**
 * Every active crew this person is ON (`all`) and the ones they LEAD (`led`), one read of crew_members. A crew lead and a field
 * tech are both "on a crew"; only a lead clocks the crew in. Whether or not a crew tracks time, they count (that switch is about the clock). A caller that narrows what someone may see to their crews must treat a failure as "no crews", never as "no narrowing": throws on any read error, the table not being there included.
 */
export async function loadCrewSubIds(admin: SupabaseClient, orgId: string, userId: string): Promise<{ all: string[]; led: string[] }> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('crew_members').select('sub_id, is_lead').eq('user_id', userId)
  if (error) throw error
  const rows = (data ?? []) as Array<{ sub_id: string; is_lead: boolean | null }>
  const subIds = Array.from(new Set(rows.map((r) => r.sub_id)))
  if (subIds.length === 0) return { all: [], led: [] }
  const { data: subs, error: subsError } = await db.from('sub_contractors').select('id, active').in('id', subIds)
  if (subsError) throw subsError
  const live = new Set(((subs ?? []) as Array<{ id: string; active: boolean | null }>).filter((s) => s.active !== false).map((s) => s.id))
  return { all: subIds.filter((id) => live.has(id)), led: Array.from(new Set(rows.filter((r) => r.is_lead === true).map((r) => r.sub_id))).filter((id) => live.has(id)) }
}

/**
 * Finished work time (seconds) on the given stops, for entries that STARTED between two instants. A pure read: unlike
 * `loadTimeWeek` it never closes forgotten clock-ins, so opening a dashboard writes nothing. A clock still running is not counted.
 * null = time tracking is not set up yet.
 */
export async function loadWorkSecondsByStop(admin: SupabaseClient, orgId: string, opts: { fromIso: string; toIso: string; workOrderIds: string[] }): Promise<Map<string, number> | null> {
  return workSecondsBy(admin, orgId, 'work_order_id', opts.workOrderIds, opts)
}

/** The same total per JOB (entries tapped on the job itself), for entries that started between two instants. null = no time clock yet. */
export async function loadWorkSecondsByJob(admin: SupabaseClient, orgId: string, opts: { fromIso: string; toIso: string; jobIds: string[] }): Promise<Map<string, number> | null> {
  return workSecondsBy(admin, orgId, 'production_job_id', opts.jobIds, opts)
}

/**
 * Read work entries on some stops, "several lots" entries included: `run` gets an `.or()` expression (the stop column OR the
 * shared-stop array overlapping the ids), and is run again with null (the caller's plain filter) when migration 202612190110
 * isn't applied yet (no shared column → no shared entries can exist). `column` null = plain filter only.
 */
/** Most ids per `readOnStops` request: each id appears twice in the filter (the column and the shared array), so 100 keeps the URL the size of a 200-id `.in()`. Callers chunk their ids at this size. */
export const STOP_IDS_PER_READ = 100

export async function readOnStops<R>(
  column: 'production_job_id' | 'work_order_id' | null,
  ids: string[],
  run: (orFilter: string | null) => PromiseLike<{ data: R | null; error: { code?: string; message?: string } | null }>
): Promise<{ data: R | null; error: { code?: string; message?: string } | null }> {
  if (!column || ids.length === 0) return run(null)
  // Callers chunk at STOP_IDS_PER_READ (their plain fallback filter is built from the same list, so a split here would not narrow it).
  if (ids.length > STOP_IDS_PER_READ) throw new Error(`readOnStops: at most ${STOP_IDS_PER_READ} ids per read`)
  const shared = column === 'production_job_id' ? 'shared_job_ids' : 'shared_work_order_ids'
  const res = await run(`${column}.in.(${ids.join(',')}),${shared}.ov.{${ids.join(',')}}`)
  if (res.error && isMissingColumn(res.error, shared)) return run(null)
  return res
}

async function workSecondsBy(admin: SupabaseClient, orgId: string, column: 'work_order_id' | 'production_job_id', ids: string[], opts: { fromIso: string; toIso: string }): Promise<Map<string, number> | null> {
  const out = new Map<string, number>()
  const PAGE = 1000
  const MAX_PAGES = 20
  for (let i = 0; i < ids.length; i += STOP_IDS_PER_READ) {
    // Paged, never cut off: past MAX_PAGES it throws, so the card shows a dash instead of hours that quietly leave entries out.
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new Error('Too many time entries to total')
      const part = ids.slice(i, i + STOP_IDS_PER_READ)
      const { data, error } = await readOnStops<Array<Record<string, unknown>>>(column, part, (f) => {
        const q = orgDb(admin, orgId).from('time_entries').select(TIME_ENTRY_COLUMNS).is('removed_at', null).eq('kind', 'work')
        return (f ? q.or(f) : q.in(column, part))
          .gte('started_at', opts.fromIso)
          .lte('started_at', opts.toIso)
          .order('started_at', { ascending: true })
          .order('id')
          .range(page * PAGE, page * PAGE + PAGE - 1)
      })
      if (error) {
        if (isTimeTrackingNotReadyError(error)) return null
        throw error
      }
      const rows = data ?? []
      const wanted = new Set(part)
      for (const r of rows) {
        if (!r.ended_at || !r.started_at) continue
        const e = entryFromRow(r)
        const secs = Math.max(0, (Date.parse(e.endedAt!) - Date.parse(e.startedAt)) / 1000)
        if (!isSplitEntry(e)) {
          const key = column === 'work_order_id' ? e.workOrderId : e.jobId
          if (key) out.set(key, (out.get(key) ?? 0) + secs)
          continue
        }
        // "Several lots": each lot gets its even share (whole seconds, the parts add up to the stretch).
        for (const key of Array.from(new Set(entryStops(e).map((st) => (column === 'work_order_id' ? st.workOrderId : st.jobId))))) {
          if (!key || !wanted.has(key)) continue
          out.set(key, (out.get(key) ?? 0) + stopShareSeconds(e, Math.round(secs), (st) => (column === 'work_order_id' ? st.workOrderId : st.jobId) === key))
        }
      }
      if (rows.length < PAGE) break
    }
  }
  return out
}

/** Roles the company actually uses that could be allowed to clock themselves in (never field roles). */
export async function loadSelfClockRoleChoices(admin: SupabaseClient, orgId: string): Promise<string[]> {
  const { data } = await orgDb(admin, orgId).from('users').select('role').eq('active', true).limit(2000)
  const roles = new Set<string>()
  for (const r of (data ?? []) as Array<{ role: string | null }>) {
    const role = String(r.role ?? '').trim().toLowerCase()
    if (role && !isFieldRoleLike({ role })) roles.add(role) // (a Field Tech clocks as a crew member, not through this list)
  }
  return Array.from(roles).sort()
}

export type CrewSetup = { tracksTime: boolean; members: Array<{ userId: string; isLead: boolean }> }

export function parseCrewSetup(body: unknown): { setup: CrewSetup } | { error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  if (!b || typeof b.tracksTime !== 'boolean' || !Array.isArray(b.members)) return { error: 'Bad request' }
  if (b.members.length > 40) return { error: 'A crew can have at most 40 people' }
  const seen = new Set<string>()
  const members: CrewSetup['members'] = []
  for (const m of b.members) {
    const r = m && typeof m === 'object' ? (m as Record<string, unknown>) : {}
    if (typeof r.userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(r.userId)) return { error: 'Bad person' }
    if (seen.has(r.userId)) continue
    seen.add(r.userId)
    members.push({ userId: r.userId, isLead: r.isLead === true })
  }
  if (b.tracksTime && members.length > 0 && !members.some((m) => m.isLead)) return { error: 'Pick a crew lead (the person who taps the clock for the crew)' }
  return { setup: { tracksTime: b.tracksTime, members } }
}

/** Save who is on a crew and whether it clocks in. Members must be active people in this company. */
export async function saveCrewSetup(admin: SupabaseClient, orgId: string, subId: string, actorUserId: string, setup: CrewSetup): Promise<{ ok: true } | Fail> {
  const db = orgDb(admin, orgId)
  const { data: sub } = await db.from('sub_contractors').select('id').eq('id', subId).maybeSingle()
  if (!sub) return { ok: false, status: 404, error: 'Crew not found' }
  const wanted = setup.members.map((m) => m.userId)
  const active = await loadActiveNames(admin, orgId, wanted)
  const stranger = wanted.find((id) => !active.has(id))
  if (stranger) return { ok: false, status: 400, error: 'Only active people in your company can be on a crew' }

  const { error: subErr } = await db.from('sub_contractors').update({ tracks_time: setup.tracksTime }).eq('id', subId)
  if (subErr) {
    if (isTimeTrackingNotReadyError(subErr)) return { ok: false, status: 503, error: TIME_TRACKING_NOT_READY }
    throw subErr
  }
  const { data: current, error: curErr } = await db.from('crew_members').select('id, user_id, is_lead').eq('sub_id', subId)
  if (curErr) {
    if (isTimeTrackingNotReadyError(curErr)) return { ok: false, status: 503, error: TIME_TRACKING_NOT_READY }
    throw curErr
  }
  const have = new Map(((current ?? []) as Array<{ id: string; user_id: string; is_lead: boolean }>).map((r) => [r.user_id, r]))
  const keep = new Set(wanted)
  const gone = Array.from(have.values()).filter((r) => !keep.has(r.user_id)).map((r) => r.id)
  if (gone.length) {
    const { error } = await db.from('crew_members').delete().in('id', gone)
    if (error) throw error
  }
  for (const m of setup.members) {
    const row = have.get(m.userId)
    if (row) {
      if (row.is_lead !== m.isLead) {
        const { error } = await db.from('crew_members').update({ is_lead: m.isLead }).eq('id', row.id)
        if (error) throw error
      }
    } else {
      const { error } = await db.from('crew_members').insert({ sub_id: subId, user_id: m.userId, is_lead: m.isLead, created_by: actorUserId })
      if (error && error.code !== '23505') throw error
    }
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// Taps
// ---------------------------------------------------------------------------------------------------------------------

export type ClockActor =
  | { via: 'crew_link'; orgId: string; subId: string }
  | { via: 'signed_in'; orgId: string; userId: string }

/** Who this actor may tap for: userId → the crew the entry is filed under (null = themselves, no crew). */
export async function allowedPeople(admin: SupabaseClient, actor: ClockActor, opts: { settings?: TimeTrackingSettings } = {}): Promise<{ people: Map<string, ClockPersonInfo>; crews: CrewRoster[] }> {
  const people = new Map<string, ClockPersonInfo>()
  if (actor.via === 'crew_link') {
    const crew = await loadCrewRoster(admin, actor.orgId, actor.subId)
    if (!crew || !crew.tracksTime) return { people, crews: [] }
    for (const m of crew.members) people.set(m.userId, { name: m.name, subId: crew.subId, isLead: m.isLead })
    return { people, crews: [crew] }
  }
  // Signed in: only people on a time-tracked crew (leads also act for their crew), or a role the owner allowed to clock
  // themselves. Sales field roles (setters, canvassers, inside sales) never — a Field Tech (crew member) may; nobody clocks in by job id otherwise.
  const { data: me } = await orgDb(admin, actor.orgId).from('users').select('id, full_name, role, active, custom_role_id').eq('id', actor.userId).maybeSingle()
  const meRow = me as { id: string; full_name: string | null; role: string | null; active: boolean | null; custom_role_id?: string | null } | null
  if (!meRow || meRow.active === false) return { people, crews: [] }
  const roleInput = await roleInputFor(admin, actor.orgId, meRow)
  if (isFieldRoleLike(roleInput) && !isCrewFieldRole(roleInput)) return { people, crews: [] }
  const crews = await loadCrewsLedBy(admin, actor.orgId, actor.userId)
  for (const c of crews) for (const m of c.members) if (!people.has(m.userId)) people.set(m.userId, { name: m.name, subId: c.subId, isLead: m.isLead })
  if (!people.has(actor.userId)) {
    const memberships = await loadCrewMemberships(admin, actor.orgId, actor.userId)
    // On two crews: the crew with an active lead first (they are read-only there), else the first by id — never "whichever came back".
    let memberOf: string | null = memberships[0] ?? null
    let crewLed = false
    for (const id of memberships) {
      if (await crewHasLead(admin, actor.orgId, id)) {
        memberOf = id
        crewLed = true
        break
      }
    }
    const roleSlug = String(meRow.role ?? '').toLowerCase()
    // A Field Tech (isCrewFieldRole, incl. a custom role of that name) clocks only as a member of a time-tracked crew: on no crew, no clock.
    const allowedRole = !isCrewFieldRole(roleInput) && (opts.settings?.selfClockRoles ?? []).includes(roleSlug)
    // Only the crew lead clocks the crew (day, lunch, jobs). A member of a crew that has a lead gets a read-only status;
    // a crew with no lead at all keeps self-clocking so nobody is locked out (the owner is told to name a lead).
    // A person holding an owner-allowed self-clock role keeps clocking themselves even when they are also on a crew.
    const readOnly = !!memberOf && crewLed && !allowedRole
    if (memberOf || allowedRole) people.set(actor.userId, { name: meRow.full_name || 'Me', subId: memberOf, isLead: false, ...(readOnly ? { readOnly: true } : {}) })
  }
  return { people, crews }
}

/** A crew has a lead only when one of its leads is an ACTIVE person (a deactivated sole lead must not lock the crew out). */
async function crewHasLead(admin: SupabaseClient, orgId: string, subId: string): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('crew_members').select('user_id').eq('sub_id', subId).eq('is_lead', true).limit(50)
  const ids = ((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id)
  if (ids.length === 0) return false
  const { data: users } = await db.from('users').select('id, active').in('id', ids)
  return ((users ?? []) as Array<{ id: string; active: boolean | null }>).some((u) => u.active !== false)
}

/**
 * The crews a signed-in Field Tech's taps are limited to (their own crew memberships); null for anyone else (staff clock by job
 * id as before). A Field Tech on no crew gets an empty list, which matches nothing.
 */
async function crewScopeFor(admin: SupabaseClient, actor: ClockActor): Promise<string[] | null> {
  if (actor.via !== 'signed_in') return null
  const db = orgDb(admin, actor.orgId)
  const { data: me } = await db.from('users').select('role, custom_role_id').eq('id', actor.userId).maybeSingle()
  if (!me || !isCrewFieldRole(await roleInputFor(admin, actor.orgId, me as { role: string | null; custom_role_id?: string | null }))) return null
  // Same rule as loadCrewMemberships: only active crews that track time.
  const { data } = await db.from('crew_members').select('sub_id').eq('user_id', actor.userId)
  const subIds = ((data ?? []) as Array<{ sub_id: string }>).map((r) => r.sub_id)
  if (subIds.length === 0) return []
  const { data: subs } = await db.from('sub_contractors').select('id, tracks_time, active').in('id', subIds)
  return ((subs ?? []) as Array<{ id: string; tracks_time: boolean | null; active: boolean | null }>).filter((x) => x.tracks_time === true && x.active !== false).map((x) => x.id)
}

/** The role + custom-role name of a user row: the exact input isFieldRoleLike / isCrewFieldRole take. */
async function roleInputFor(admin: SupabaseClient, orgId: string, u: { role: string | null; custom_role_id?: string | null }) {
  const role = String(u.role ?? '').toLowerCase().trim()
  if (!u.custom_role_id) return { role }
  const { data: cr } = await orgDb(admin, orgId).from('custom_roles').select('name, display_name').eq('id', u.custom_role_id).maybeSingle()
  return { role, customRoleName: (cr?.name as string | null) ?? null, customRoleDisplayName: (cr?.display_name as string | null) ?? null }
}

/** The time-tracked, active crews this person is on, by id (a stable order). */
async function loadCrewMemberships(admin: SupabaseClient, orgId: string, userId: string): Promise<string[]> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('crew_members').select('sub_id').eq('user_id', userId)
  if (error || !data || (data as unknown[]).length === 0) return []
  const subIds = (data as Array<{ sub_id: string }>).map((r) => r.sub_id)
  const { data: subs } = await db.from('sub_contractors').select('id, tracks_time, active').in('id', subIds)
  return ((subs ?? []) as Array<{ id: string; tracks_time: boolean | null; active: boolean | null }>).filter((s) => s.tracks_time === true && s.active !== false).map((s) => s.id).sort()
}

type Where = { workOrderId: string | null; jobId: string | null; /** The crew of the stop (set only for a Field Tech's scoped taps): their hours are filed under it. */ subId?: string | null }

/** The visit / job a tap names, checked against what this actor may clock in on. */
async function resolveWhere(admin: SupabaseClient, actor: ClockActor, tap: Pick<ClockTap, 'workOrderId' | 'jobId'>, scopeSubIds: string[] | null = null): Promise<Where | Fail> {
  const db = orgDb(admin, actor.orgId)
  const notOnList: Fail = { ok: false, status: 404, error: 'That stop isn’t on the list' }
  if (tap.workOrderId) {
    const { data } = await db.from('work_orders').select('id, job_id, assigned_sub_id, status').eq('id', tap.workOrderId).maybeSingle()
    const wo = data as { id: string; job_id: string | null; assigned_sub_id: string | null; status: string | null } | null
    if (!wo) return { ok: false, status: 404, error: 'That stop isn’t on the list' }
    // A crew link may only clock in on its own work.
    if (actor.via === 'crew_link' && wo.assigned_sub_id !== actor.subId) return notOnList
    // A signed-in Field Tech likewise: only their own crew's work.
    if (scopeSubIds && (!wo.assigned_sub_id || !scopeSubIds.includes(wo.assigned_sub_id))) return notOnList
    if (wo.status === 'cancelled') return { ok: false, status: 409, error: 'That stop was cancelled' }
    if (tap.jobId && wo.job_id && tap.jobId !== wo.job_id) return { ok: false, status: 400, error: 'That stop belongs to another job' }
    return { workOrderId: wo.id, jobId: wo.job_id, subId: wo.assigned_sub_id }
  }
  if (tap.jobId) {
    if (actor.via === 'crew_link') return { ok: false, status: 400, error: 'Pick a stop' }
    let jobSubId: string | null = null
    if (scopeSubIds) {
      const { data: mine } = await db.from('work_orders').select('id, assigned_sub_id').eq('job_id', tap.jobId).in('assigned_sub_id', scopeSubIds).limit(1)
      if (!mine || (mine as unknown[]).length === 0) return { ok: false, status: 404, error: 'Job not found' }
      jobSubId = (mine as Array<{ assigned_sub_id: string | null }>)[0].assigned_sub_id
    }
    const { data } = await db.from('production_jobs').select('id, status').eq('id', tap.jobId).maybeSingle()
    const job = data as { id: string; status: string | null } | null
    if (!job) return { ok: false, status: 404, error: 'Job not found' }
    if (job.status === 'cancelled') return { ok: false, status: 409, error: 'That job was cancelled' }
    return { workOrderId: null, jobId: job.id, subId: jobSubId }
  }
  return { ok: false, status: 400, error: 'Which stop or job?' }
}

/** Shown when "Start on several lots" is used before migration 202612190110 is applied. */
export const SHARED_STOPS_NOT_READY = 'Starting on several lots at once turns on once its database update is applied — clock in on one lot for now.'

/**
 * "Start on several lots": every stop is checked exactly like a one-stop clock-in (the crew's own, not cancelled), and must
 * belong to a job that is NOT billed by the hour (a T&M job's hours are what the customer pays: those are clocked one at a
 * time, so lib/hourly-billing never has to split a billed hour). Order kept: the first stop is the entry's own stop.
 */
async function resolveSharedStops(admin: SupabaseClient, actor: ClockActor, workOrderIds: string[], scopeSubIds: string[] | null): Promise<Where[] | Fail> {
  const out: Where[] = []
  for (const workOrderId of workOrderIds) {
    const w = await resolveWhere(admin, actor, { workOrderId, jobId: null }, scopeSubIds)
    if ('ok' in w) return w
    if (!w.jobId) return { ok: false, status: 400, error: 'Several lots at once works only for lot jobs — clock in on this stop by itself.' }
    out.push(w)
  }
  const jobIds = Array.from(new Set(out.map((w) => w.jobId!)))
  const { data, error } = await orgDb(admin, actor.orgId).from('production_jobs').select('id, billing_mode').in('id', jobIds)
  // Before the hourly-billing migration there is no billing_mode: every job is fixed price.
  if (error && !isMissingColumn(error, 'billing_mode')) throw error
  if (((data ?? []) as Array<{ billing_mode?: string | null }>).some((j) => j.billing_mode === 'time_materials')) {
    return { ok: false, status: 400, error: 'One of those jobs is billed by the hour — clock in on it by itself.' }
  }
  return out
}

/** Same set of stops (order aside) as an open entry — "already here" for a several-lots tap. */
function sameStopSet(e: TimeEntry, stops: Where[]): boolean {
  const have = entryStops(e).map((s) => s.workOrderId ?? `job:${s.jobId}`).sort()
  const want = stops.map((s) => s.workOrderId ?? `job:${s.jobId}`).sort()
  return have.length === want.length && have.every((k, i) => k === want[i])
}

async function loadOpen(admin: SupabaseClient, orgId: string, userIds: string[], kind: 'work' | 'break' | 'shift'): Promise<Map<string, TimeEntry>> {
  const out = new Map<string, TimeEntry>()
  if (userIds.length === 0) return out
  const { data, error } = await orgDb(admin, orgId)
    .from('time_entries')
    .select(TIME_ENTRY_COLUMNS)
    .in('user_id', userIds)
    .eq('kind', kind)
    .is('ended_at', null)
    .is('removed_at', null)
  if (error) throw error
  for (const r of (data ?? []) as Array<Record<string, unknown>>) {
    const e = entryFromRow(r)
    if (e.userId) out.set(e.userId, e)
  }
  return out
}

async function loadOpenEquipment(admin: SupabaseClient, orgId: string, subIds: string[], tappedBy: string | null): Promise<TimeEntry[]> {
  const db = orgDb(admin, orgId)
  let q = db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('kind', 'equipment').is('ended_at', null).is('removed_at', null)
  if (subIds.length) q = q.in('sub_id', subIds)
  else if (tappedBy) q = q.is('sub_id', null).eq('tapped_by_user_id', tappedBy)
  else return []
  const { data, error } = await q
  if (error) throw error
  return ((data ?? []) as Array<Record<string, unknown>>).map(entryFromRow)
}

type TapCtx = {
  admin: SupabaseClient
  orgId: string
  at: string
  source: 'lead_tap' | 'self_tap'
  via: 'crew_link' | 'signed_in'
  tappedBy: string | null
  flag: string | null
  skewSeconds: number
  loc: { lat: number | null; lng: number | null }
  touched: { users: Set<string>; instants: Set<string>; jobs: Set<string>; visits: Set<string> }
}

async function closeEntry(ctx: TapCtx, e: TimeEntry, opts: { forTravel?: boolean } = {}): Promise<void> {
  // A queued tap can arrive after a later one: never end before the start (flagged instead).
  const late = Date.parse(ctx.at) < Date.parse(e.startedAt)
  const endedAt = late ? e.startedAt : ctx.at
  const note = late ? 'Stop time came in before the start — check this time' : ctx.flag
  const patch: Record<string, unknown> = {
    ended_at: endedAt,
    end_source: ctx.source,
    ended_by_user_id: ctx.tappedBy,
    closed_for_travel: opts.forTravel === true,
    end_lat: ctx.loc.lat,
    end_lng: ctx.loc.lng,
    ended_recorded_at: new Date().toISOString(),
  }
  if (note) Object.assign(patch, { needs_review: true, review_note: note })
  const { error } = await orgDb(ctx.admin, ctx.orgId).from('time_entries').update(patch).eq('id', e.id).is('ended_at', null)
  if (error) throw error
  if (e.userId) ctx.touched.users.add(e.userId)
  ctx.touched.instants.add(e.startedAt).add(endedAt)
  // Every lot of a "several lots" entry (one stop for an ordinary entry).
  for (const st of entryStops(e)) {
    if (st.jobId) ctx.touched.jobs.add(st.jobId)
    else if (st.workOrderId) ctx.touched.visits.add(st.workOrderId)
  }
}

/** Insert one entry; a resend of the same tap (or a race for the same person) is not an error. */
async function insertEntry(ctx: TapCtx, row: Record<string, unknown>, tapId: string): Promise<'inserted' | 'exists'> {
  const fullRow: Record<string, unknown> = {
    ...row,
    started_at: ctx.at,
    source: ctx.source,
    tapped_by_user_id: ctx.tappedBy,
    tapped_via: ctx.via,
    client_tap_id: tapId,
    start_lat: ctx.loc.lat,
    start_lng: ctx.loc.lng,
    device_clock_skew_seconds: ctx.flag && Math.abs(ctx.skewSeconds) >= 60 ? ctx.skewSeconds : null,
    ...(ctx.flag ? { needs_review: true, review_note: ctx.flag } : {}),
  }
  const { error } = await orgDb(ctx.admin, ctx.orgId).from('time_entries').insert(fullRow)
  if (error) {
    if (error.code === '23505') return 'exists'
    throw error
  }
  if (typeof row.user_id === 'string') ctx.touched.users.add(row.user_id)
  ctx.touched.instants.add(ctx.at)
  if (Array.isArray(row.shared_job_ids) && Array.isArray(row.shared_work_order_ids)) {
    ;(row.shared_job_ids as Array<string | null>).forEach((j, i) => {
      if (j) ctx.touched.jobs.add(j)
      else if ((row.shared_work_order_ids as Array<string | null>)[i]) ctx.touched.visits.add((row.shared_work_order_ids as string[])[i])
    })
  } else if (typeof row.production_job_id === 'string') ctx.touched.jobs.add(row.production_job_id)
  else if (typeof row.work_order_id === 'string') ctx.touched.visits.add(row.work_order_id)
  return 'inserted'
}

/**
 * Start the day for these people (Start day tap, or a first job clock-in when the company clocks the day first).
 * One open day per person: a second tap, a second phone or a replayed queue changes nothing. Returns people started.
 */
async function startDays(
  ctx: TapCtx,
  a: { actor: ClockActor; config: ClockConfig; people: Map<string, ClockPersonInfo>; picked: string[]; at: Date; tapId: string; fallbackSubId?: string | null; /** A job clock-in started it: never closes another day (only the forgotten-clock rule does). */ autoStart?: boolean }
): Promise<number> {
  const { actor, config, people, picked, at, tapId } = a
  const admin = ctx.admin
  let started = 0
  // The day clock: no stop needed. One open shift per person (a second tap, a second phone or a replayed queue
  // changes nothing); a break left open is closed first.
  const [openShift, openBreak] = await Promise.all([loadOpen(admin, actor.orgId, picked, 'shift'), loadOpen(admin, actor.orgId, picked, 'break')])
  // A day left open from an earlier date (org time zone) was forgotten: stop it first, flagged like any forgotten clock.
  const tapDay = localYmd(at.getTime(), config.timeZone)
  const forgotten = a.autoStart ? [] : Array.from(openShift.values()).filter((sh) => localYmd(Date.parse(sh.startedAt), config.timeZone) < tapDay)
  if (forgotten.length) {
    await closeAsForgotten(admin, actor.orgId, forgotten, at, config.timeZone)
    for (const sh of forgotten) if (sh.userId) openShift.delete(sh.userId)
  }
  // Filed under the crew link's own crew; signed in: the crew of today's first stop, else the person's first crew (a tech on two crews has one day).
  const todaysStops = await orgDb(admin, actor.orgId)
    .from('time_entries')
    .select('user_id, sub_id, started_at')
    .in('user_id', picked)
    .eq('kind', 'work')
    .is('removed_at', null)
    .not('sub_id', 'is', null)
    .gte('started_at', new Date(at.getTime() - 36 * 3_600_000).toISOString())
    .order('started_at', { ascending: true })
  const firstStopCrew = new Map<string, string>()
  for (const r of (todaysStops.data ?? []) as Array<{ user_id: string; sub_id: string; started_at: string }>) {
    if (localYmd(Date.parse(r.started_at), config.timeZone) === tapDay && !firstStopCrew.has(r.user_id)) firstStopCrew.set(r.user_id, r.sub_id)
  }
  for (const userId of picked) {
    if (openShift.has(userId)) continue // already started
    const b = openBreak.get(userId)
    if (b) await closeEntry(ctx, b)
    const r = await insertEntry(ctx, { user_id: userId, sub_id: actor.via === 'crew_link' ? actor.subId : firstStopCrew.get(userId) ?? a.fallbackSubId ?? people.get(userId)?.subId ?? null, kind: 'shift' }, tapId)
    if (r === 'inserted') started++
  }
  return started
}

export type TapResult = { ok: true; done: number; /** Held for the office (a crew link tap past the cap): nothing written. */ held?: boolean } | (Fail & { permanent?: boolean })

/** A tap with this id already went in (an entry carries it, or it is already held): a resend is a no-op, never an error. */
async function tapAlreadyIn(admin: SupabaseClient, orgId: string, tapId: string): Promise<boolean> {
  const [entry, hold] = await Promise.all([
    orgDb(admin, orgId).from('time_entries').select('id').eq('client_tap_id', tapId).limit(1),
    orgDb(admin, orgId).from('time_tap_holds').select('id').eq('tap_id', tapId).limit(1),
  ])
  return ((entry.data ?? []) as unknown[]).length > 0 || (!hold.error && ((hold.data ?? []) as unknown[]).length > 0)
}

/**
 * A crew link tap past the company's backdating cap: kept for the office (Time page → Late crew taps), never written into
 * time entries, so payroll, job cost, billing and reports don't count it until someone applies it. 'not_kept' = it could
 * not be kept (migration 202612220400 not applied yet, or the insert failed): the caller then takes it the pre-S4 way
 * (written, flagged for the office) — a crew's tap is never refused and lost.
 */
async function holdLateTap(admin: SupabaseClient, actor: ClockActor & { via: 'crew_link' }, tap: ClockTap, statedAt: Date, receivedAt: Date): Promise<TapResult | 'not_kept'> {
  const { error } = await orgDb(admin, actor.orgId).from('time_tap_holds').insert({ sub_id: actor.subId, tap_id: tap.tapId, tap, stated_at: statedAt.toISOString(), received_at: receivedAt.toISOString(), status: 'waiting' })
  if (!error || error.code === '23505') return { ok: true, done: 0, held: true }
  if (isMissingTable(error)) console.warn('LATE CREW TAP NOT HELD: time_tap_holds missing (migration 202612220400 not applied) — writing the tap flagged for the office instead (pre-S4 behavior)', { orgId: actor.orgId, tapId: tap.tapId })
  else console.error('LATE CREW TAP NOT HELD: hold insert failed — writing the tap flagged for the office instead', error.message, { orgId: actor.orgId, tapId: tap.tapId })
  return 'not_kept'
}

/**
 * Apply one tap (from the crew phone link or a signed-in job page). Idempotent per `tapId`: a resend from the offline
 * queue changes nothing the second time. Feeds (payroll hours, job labor cost) are refreshed after, best effort.
 */
export async function applyClockTap(admin: SupabaseClient, actor: ClockActor, tap: ClockTap, now = new Date()): Promise<TapResult> {
  const config = await loadClockConfig(admin, actor.orgId)
  // Late taps are flagged; a crew phone link tap past the company's cap is held for the office (security audit M1).
  let time = resolveTapTime(tap, now, tapTimeRules(config.settings, actor.via))
  if ('error' in time) {
    // A resend of a tap that already went in (or is already held) is a no-op, whatever its age.
    if (await tapAlreadyIn(admin, actor.orgId, tap.tapId)) return { ok: true, done: 0 }
    if (time.code !== 'over_cap' || actor.via !== 'crew_link' || !time.statedAt) return { ok: false, status: 400, error: time.error, permanent: true }
    const held = await holdLateTap(admin, actor, tap, time.statedAt, now)
    if (held !== 'not_kept') return held
    // Could not hold it: the pre-S4 rule (the 7-day limit only); the "came in N after its time" flag sends it to the office.
    time = resolveTapTime(tap, now, { lateFlagMinutes: config.settings.lateTapFlagMinutes, maxBackdateHours: null })
    if ('error' in time) return { ok: false, status: 400, error: time.error, permanent: true }
  }
  const { people, crews } = await allowedPeople(admin, actor, { settings: config.settings })
  if (people.size === 0) return { ok: false, status: 403, error: 'This crew doesn’t use the time clock', permanent: true }
  let selfOnly = false // the cut-over exception: only rows this person started themselves may be ended
  // Only the crew lead clocks the crew. A plain member (signed in, no crew of their own to lead) never writes a clock entry,
  // for themselves or anyone: the office fixes time on the Time page, the lead taps on the crew link or the job card.
  if (actor.via === 'signed_in' && crews.length === 0 && people.get(actor.userId)?.readOnly) {
    // Cut-over: a clock the person started themselves before this rule (self tap) can still be ended by them — only that.
    const ownStop = ['clock_out', 'day_end', 'break_end'].includes(tap.action) && tap.userIds.length > 0 && tap.userIds.every((id) => id === actor.userId)
    const mine = ownStop ? await Promise.all((['work', 'shift', 'break'] as const).map((k) => loadOpen(admin, actor.orgId, [actor.userId], k))) : []
    const selfStarted = mine.some((m) => m.get(actor.userId)?.source === 'self_tap')
    if (!selfStarted) return { ok: false, status: 403, error: 'Your crew lead clocks the crew in.', permanent: true }
    selfOnly = true
  }
  const scopeSubIds = await crewScopeFor(admin, actor)

  // Who is tapping: on a crew link, the lead the phone named (must be on this crew); signed in, the person.
  let tappedBy: string | null = actor.via === 'signed_in' ? actor.userId : null
  if (actor.via === 'crew_link' && tap.tappedBy) {
    if (!people.has(tap.tappedBy)) return { ok: false, status: 400, error: 'Pick who is tapping again', permanent: true }
    tappedBy = tap.tappedBy
  }
  const source: TapCtx['source'] = actor.via === 'signed_in' && tap.userIds.every((id) => id === actor.userId) ? 'self_tap' : 'lead_tap'

  // A tap for a week already approved is kept and flagged; its time is paid on the next open week (syncTimeFeeds carry).
  let flag = time.flag
  const period = await clockWeekCutoff(admin, actor.orgId, time.at, config.payWeek).then((c) => findWeekNear(admin, actor.orgId, c, config.payWeek)).catch(() => null)
  if (!periodIsEditable(period)) flag = [flag, 'Came in after that week was approved — paid on the next open week'].filter(Boolean).join('. ')

  // Only the crew phone link's job starts (never the signed-in job card or office edits), and only when the owner turned it on.
  const startAway = tap.action === 'clock_in' && actor.via === 'crew_link' && (await loadStartAwayOn(admin, actor.orgId))
  const ctx: TapCtx = {
    admin,
    orgId: actor.orgId,
    at: time.at.toISOString(),
    source,
    via: actor.via,
    tappedBy,
    flag,
    skewSeconds: time.skewSeconds,
    // Location only when the company asked for it: every tap (captureLocation), or a job start when starts away from the lot are flagged.
    loc: config.settings.captureLocation || startAway ? { lat: tap.lat, lng: tap.lng } : { lat: null, lng: null },
    touched: { users: new Set(), instants: new Set(), jobs: new Set(), visits: new Set() },
  }
  const allIds = Array.from(people.keys())
  // Always by name: an empty or foreign-only list never means "everyone".
  const picked = tap.userIds.filter((id) => people.has(id))
  if (PEOPLE_ACTIONS.includes(tap.action) && picked.length === 0) return { ok: false, status: 400, error: 'Pick who is here', permanent: true }
  const crewSubIds = actor.via === 'crew_link' ? [actor.subId] : crews.map((c) => c.subId)
  // Entries a tap may end: all of them, except for the cut-over exception (a read-only member ends only their own self-tapped rows, never a lead's day or break).
  const loadEnding = async (ids: string[], kind: 'work' | 'break' | 'shift') => {
    const m = await loadOpen(admin, actor.orgId, ids, kind)
    if (selfOnly) for (const [k, e] of Array.from(m.entries())) if (e.source !== 'self_tap') m.delete(k)
    return m
  }

  // Forgotten clocks first, judged at the TAP's time: a Monday clock still open when Tuesday's tap arrives is stopped at
  // Monday's last tap (flagged), never at Tuesday's tap. A queued Monday-afternoon clock-out is inside the limit and
  // still closes it normally.
  await autoCloseForgotten(admin, actor.orgId, { now: time.at, userIds: allIds, subIds: crewSubIds, config }).catch((e) => {
    if (!isTimeTrackingNotReadyError(e as { code?: string; message?: string })) throw e
  })

  let done = 0
  try {
    switch (tap.action) {
      case 'clock_in': {
        // "Start on several lots": ONE entry per person carrying every lot (its job time is split evenly), never several open entries.
        const shared = tap.workOrderIds.length > 1 ? await resolveSharedStops(admin, actor, tap.workOrderIds, scopeSubIds) : null
        if (shared && 'ok' in shared) return { ...shared, permanent: shared.status !== 500 }
        const where = shared ? shared[0] : await resolveWhere(admin, actor, tap, scopeSubIds)
        if ('ok' in where) return { ...where, permanent: where.status !== 500 }
        // Entries are filed under the crew of the stop when it is one of this actor's crews (a person on two crews).
        const validSubs = new Set<string>([...crewSubIds, ...(scopeSubIds ?? [])])
        const stopSub = where.subId && validSubs.has(where.subId) ? where.subId : null
        // Day first: a job clock-in with no day started starts the day at the same moment (never blocks the crew).
        if (config.settings.dayFirst) await startDays(ctx, { actor, config, people, picked, at: time.at, tapId: tap.tapId, fallbackSubId: stopSub, autoStart: true })
        const [openWork, openBreak] = await Promise.all([loadOpen(admin, actor.orgId, picked, 'work'), loadOpen(admin, actor.orgId, picked, 'break')])
        for (const userId of picked) {
          const b = openBreak.get(userId)
          if (b) await closeEntry(ctx, b)
          const w = openWork.get(userId)
          // Already here: the same one stop, or the same set of lots. Narrowing a set to one lot (or changing the set) is a move:
          // the open entry ends now and a new one starts, so the remaining lots are re-split from this moment.
          if (w && (shared ? sameStopSet(w, shared) : !isSplitEntry(w) && w.workOrderId === where.workOrderId && (where.workOrderId || w.jobId === where.jobId))) continue
          if (w) await closeEntry(ctx, w)
          let inserted: 'inserted' | 'exists'
          try {
            const row: Record<string, unknown> = { user_id: userId, sub_id: stopSub ?? people.get(userId)?.subId ?? null, work_order_id: where.workOrderId, production_job_id: where.jobId, kind: 'work' }
            if (shared) Object.assign(row, { shared_work_order_ids: shared.map((x) => x.workOrderId), shared_job_ids: shared.map((x) => x.jobId) })
            inserted = await insertEntry(ctx, row, tap.tapId)
          } catch (e) {
            if (w) await reopenIfLeft(ctx, w)
            throw e
          }
          // 'exists' = another phone clocked them in at the same moment (or this tap was already applied): if they
          // have no clock running now, put them back on the one this tap closed.
          if (inserted === 'exists') {
            if (w) await reopenIfLeft(ctx, w)
          } else done++
        }
        // The crew's machines stop when the crew moves to another stop (not when one person clocks only themselves).
        if (actor.via === 'crew_link' || picked.some((id) => people.get(id)?.subId)) {
          for (const e of await loadOpenEquipment(admin, actor.orgId, crewSubIds, actor.via === 'signed_in' ? actor.userId : null)) {
            if (shared ? !shared.some((x) => x.workOrderId === e.workOrderId) : e.workOrderId !== where.workOrderId || (!where.workOrderId && e.jobId !== where.jobId)) await closeEntry(ctx, e)
          }
        }
        // "Flag job starts away from the lot": the entries THIS tap opened on a job get 'away' / 'no_location' (office only, never refuses).
        if (startAway && done > 0 && where.jobId) await flagJobStart(ctx, tap, where.jobId)
        break
      }
      case 'clock_out': {
        // "Done for the day" under day first ends the day too — decided HERE, so a clock-in that was queued offline (and so started
        // the day on the server) is still ended by the button the phone showed.
        const endDay = config.settings.dayFirst && tap.endOfDay && !tap.forTravel
        const [openWork, openBreak, openShift] = await Promise.all([loadEnding(picked, 'work'), loadEnding(picked, 'break'), endDay ? loadEnding(picked, 'shift') : Promise.resolve(new Map<string, TimeEntry>())])
        for (const userId of picked) {
          const b = openBreak.get(userId)
          if (b) await closeEntry(ctx, b)
          const w = openWork.get(userId)
          if (w) {
            await closeEntry(ctx, w, { forTravel: tap.forTravel })
            done++
          }
          const sh = openShift.get(userId)
          if (sh) await closeEntry(ctx, sh)
        }
        // Machines stop once nobody this tap acts for is still clocked in.
        if ((await loadOpen(admin, actor.orgId, allIds, 'work')).size === 0) {
          for (const e of await loadOpenEquipment(admin, actor.orgId, crewSubIds, actor.via === 'signed_in' ? actor.userId : null)) await closeEntry(ctx, e)
        }
        break
      }
      case 'break_start': {
        const [openWork, openBreak, openShift] = await Promise.all([loadOpen(admin, actor.orgId, picked, 'work'), loadOpen(admin, actor.orgId, picked, 'break'), loadOpen(admin, actor.orgId, picked, 'shift')])
        for (const userId of picked) {
          // A break is taken from a stop OR from the day clock (nothing to take a break from = nothing happens).
          const w = openWork.get(userId)
          const sh = openShift.get(userId)
          if ((!w && !sh) || openBreak.has(userId)) continue
          const r = await insertEntry(ctx, { user_id: userId, sub_id: w?.subId ?? sh?.subId ?? null, work_order_id: w?.workOrderId ?? null, production_job_id: w?.jobId ?? null, kind: 'break' }, tap.tapId)
          if (r === 'inserted') done++
        }
        break
      }
      case 'day_start': {
        done += await startDays(ctx, { actor, config, people, picked, at: time.at, tapId: tap.tapId })
        break
      }
      case 'day_end': {
        // End the day: the break, the stop clock and the shift all stop at this tap (per person: only those named).
        const [openWork, openBreak, openShift] = await Promise.all([loadEnding(picked, 'work'), loadEnding(picked, 'break'), loadEnding(picked, 'shift')])
        for (const userId of picked) {
          const b = openBreak.get(userId)
          if (b) await closeEntry(ctx, b)
          const w = openWork.get(userId)
          if (w) await closeEntry(ctx, w)
          const sh = openShift.get(userId)
          if (sh) {
            await closeEntry(ctx, sh)
            done++
          } else if (w) done++
        }
        if ((await loadOpen(admin, actor.orgId, allIds, 'work')).size === 0) {
          for (const e of await loadOpenEquipment(admin, actor.orgId, crewSubIds, actor.via === 'signed_in' ? actor.userId : null)) await closeEntry(ctx, e)
        }
        break
      }
      case 'break_end': {
        const openBreak = await loadEnding(picked, 'break')
        for (const userId of picked) {
          const b = openBreak.get(userId)
          if (b) {
            await closeEntry(ctx, b)
            done++
          }
        }
        break
      }
      case 'equipment_start': {
        const { data: item } = await orgDb(admin, actor.orgId).from('pricebook_items').select('id, active').eq('id', tap.pricebookItemId).maybeSingle()
        if (!item || (item as { active?: boolean }).active === false) return { ok: false, status: 404, error: 'That equipment isn’t in the price book', permanent: true }
        let where: Where | null = null
        if (tap.workOrderId || tap.jobId) {
          const w = await resolveWhere(admin, actor, tap, scopeSubIds)
          if ('ok' in w) return { ...w, permanent: true }
          where = w
        } else {
          const anyOpen = Array.from((await loadOpen(admin, actor.orgId, allIds, 'work')).values())[0]
          if (anyOpen) where = { workOrderId: anyOpen.workOrderId, jobId: anyOpen.jobId }
        }
        if (!where) return { ok: false, status: 409, error: 'Clock the crew in at a stop first', permanent: true }
        const running = (await loadOpenEquipment(admin, actor.orgId, crewSubIds, actor.via === 'signed_in' ? actor.userId : null)).find((e) => e.pricebookItemId === tap.pricebookItemId)
        if (running) break
        const r = await insertEntry(ctx, { user_id: null, sub_id: actor.via === 'crew_link' ? actor.subId : crews[0]?.subId ?? null, work_order_id: where.workOrderId, production_job_id: where.jobId, kind: 'equipment', pricebook_item_id: tap.pricebookItemId }, tap.tapId)
        if (r === 'inserted') done++
        break
      }
      case 'equipment_stop': {
        const open = await loadOpenEquipment(admin, actor.orgId, crewSubIds, actor.via === 'signed_in' ? actor.userId : null)
        const e = open.find((x) => x.id === tap.entryId)
        if (e) {
          await closeEntry(ctx, e)
          done++
        }
        break
      }
      case 'finish_answer': {
        const r = await answerFinishTime(admin, actor.orgId, { entryId: tap.entryId!, finishTime: tap.finishTime!, allowed: people, answeredBy: tappedBy, config, now })
        if (!r.ok) return { ...r, permanent: true }
        ctx.touched.users.add(r.userId)
        ctx.touched.instants.add(r.startedAt).add(r.endedAt)
        if (r.jobId) ctx.touched.jobs.add(r.jobId)
        else if (r.workOrderId) ctx.touched.visits.add(r.workOrderId)
        done++
        break
      }
    }
  } catch (e) {
    const err = e as { code?: string; message?: string }
    // Before the time-clock check: its message test ("time_entries … could not find") would also match a missing shared column.
    if (isMissingColumn(err, 'shared_work_order_ids') || isMissingColumn(err, 'shared_job_ids')) return { ok: false, status: 503, error: SHARED_STOPS_NOT_READY, permanent: true }
    if (isTimeTrackingNotReadyError(err)) return { ok: false, status: 503, error: TIME_TRACKING_NOT_READY }
    if (isDayClockNotReadyError(err)) return { ok: false, status: 503, error: DAY_CLOCK_NOT_READY }
    throw e
  }
  await syncTimeFeeds(admin, actor.orgId, { userIds: Array.from(ctx.touched.users), instants: Array.from(ctx.touched.instants), jobIds: Array.from(ctx.touched.jobs), workOrderIds: Array.from(ctx.touched.visits), actorUserId: tappedBy }).catch((e) =>
    console.error('[time-clock] feed sync failed', e)
  )
  return { ok: true, done }
}

/**
 * Write the start flag on the work entries this tap opened (client_tap_id), from the phone's location vs the lot's map point (the property's,
 * else the job's). Before migration 202612190130 (no column) or on any error it is skipped and logged: the clock-in already stands.
 */
async function flagJobStart(ctx: TapCtx, tap: ClockTap, jobId: string): Promise<void> {
  try {
    const db = orgDb(ctx.admin, ctx.orgId)
    const { data: job } = await db.from('production_jobs').select('property_id, lat, lng').eq('id', jobId).maybeSingle()
    const j = job as { property_id?: string | null; lat?: number | string | null; lng?: number | string | null } | null
    let site: { lat: unknown; lng: unknown } | null = j && j.lat != null && j.lng != null ? { lat: j.lat, lng: j.lng } : null
    if (j?.property_id) {
      const { data: prop } = await db.from('properties').select('lat, lng').eq('id', j.property_id).maybeSingle()
      const p = prop as { lat?: number | string | null; lng?: number | string | null } | null
      if (p && p.lat != null && p.lng != null) site = { lat: p.lat, lng: p.lng }
    }
    const { flag, meters } = startFlagFor(tap.lat == null || tap.lng == null ? null : { lat: tap.lat, lng: tap.lng }, site)
    if (!flag) return
    const { error } = await db.from('time_entries').update({ start_flag: flag, start_distance_m: meters }).eq('client_tap_id', tap.tapId).eq('kind', 'work').is('start_flag', null)
    if (error && !isMissingColumn(error, 'start_flag')) console.error('[time-clock] start flag not saved', error.message)
  } catch (e) {
    console.error('[time-clock] start flag failed', e)
  }
}

/** Compensation: the new entry could not be opened after this tap closed the old one — reopen the old one, unless the person already has a clock running. */
async function reopenIfLeft(ctx: TapCtx, closed: TimeEntry): Promise<void> {
  if (!closed.userId) return
  const open = await loadOpen(ctx.admin, ctx.orgId, [closed.userId], 'work')
  if (open.size > 0) return
  const { error } = await orgDb(ctx.admin, ctx.orgId).from('time_entries').update({ ended_at: null, end_source: null, ended_by_user_id: null, closed_for_travel: false }).eq('id', closed.id)
  if (error) console.error('[time-clock] reopen after a failed move failed', error)
}

// ---------------------------------------------------------------------------------------------------------------------
// Forgot to clock out
// ---------------------------------------------------------------------------------------------------------------------

const FORGOT_NOTE = 'Forgot to clock out — stopped at the last tap. Ask what time they finished.'
/** No later tap at all: the shift pays 0 until someone gives the finish time — said out loud, never silent. */
const FORGOT_ZERO_NOTE = 'Forgot to clock out — no other tap, so this shift pays 0 h until a finish time is given.'

/**
 * Stop every clock left running longer than the company's limit, at that person's last tap (their start, or the end of
 * a later break), and flag it. The crew lead is asked the real finish time next morning. Returns entries closed.
 */
export async function autoCloseForgotten(admin: SupabaseClient, orgId: string, opts: { now?: Date; userIds?: string[]; subIds?: string[]; config?: ClockConfig } = {}): Promise<number> {
  const now = opts.now ?? new Date()
  const config = opts.config ?? (await loadClockConfig(admin, orgId))
  const limit = new Date(now.getTime() - config.settings.autoCloseHours * 3_600_000).toISOString()
  const db = orgDb(admin, orgId)
  const base = () => db.from('time_entries').select(TIME_ENTRY_COLUMNS).is('ended_at', null).is('removed_at', null).lt('started_at', limit)
  // Everyone (cron / office list), or just these people + these crews' machines (a tap, a clock screen).
  const queries = opts.userIds
    ? [opts.userIds.length ? base().in('user_id', opts.userIds) : null, opts.subIds?.length ? base().is('user_id', null).in('sub_id', opts.subIds) : null].filter(Boolean)
    : [base()]
  const stale: TimeEntry[] = []
  for (const q of queries) {
    const { data, error } = await q
    if (error) {
      if (isTimeTrackingNotReadyError(error)) return 0
      throw error
    }
    stale.push(...((data ?? []) as Array<Record<string, unknown>>).map(entryFromRow))
  }
  if (stale.length === 0) return 0
  return closeAsForgotten(admin, orgId, stale, now, config.timeZone)
}

/**
 * Stop these open entries as forgotten: at the person's last tap (never past `now`, never before the start), flagged for the
 * crew lead's next-morning question, then refresh the feeds. The one close path for the limit sweep and for a Start day that
 * finds yesterday's day clock still open. Returns entries closed.
 */
async function closeAsForgotten(admin: SupabaseClient, orgId: string, stale: TimeEntry[], now: Date, timeZone: string): Promise<number> {
  const db = orgDb(admin, orgId)
  const touched = { users: new Set<string>(), instants: new Set<string>(), jobs: new Set<string>(), visits: new Set<string>() }
  let closed = 0
  for (const e of stale) {
    // Never past the moment being judged (a queued tap's time), never past the end of the company-time day the entry started
    // (a stop tapped the next morning is not proof they worked that night), never before the start.
    const startMs = Date.parse(e.startedAt)
    const startDay = localYmd(startMs, timeZone)
    const nextDay = new Date(Date.parse(`${startDay}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    const dayEndMs = (localTimeToInstant(nextDay, '00:00', timeZone) ?? new Date(startMs + 24 * 3_600_000)).getTime()
    const lastTap = new Date(Math.max(startMs, Math.min(Date.parse(await lastTapFor(admin, orgId, e, new Date(Math.min(now.getTime(), dayEndMs)))), now.getTime(), dayEndMs))).toISOString()
    const zero = lastTap === new Date(e.startedAt).toISOString()
    const { data: upd, error: updErr } = await db
      .from('time_entries')
      .update({ ended_at: lastTap, end_source: 'auto_closed', ended_recorded_at: new Date().toISOString(), needs_review: true, review_note: zero ? FORGOT_ZERO_NOTE : FORGOT_NOTE })
      .eq('id', e.id)
      .is('ended_at', null)
      .select('id')
    if (updErr) throw updErr
    if (!upd || (upd as unknown[]).length === 0) continue // someone closed it a moment ago
    closed++
    await logChange(admin, orgId, e.id, 'auto_closed', null, null, [{ field: 'ended_at', label: 'End', old: null, new: lastTap }])
    if (e.userId) touched.users.add(e.userId)
    touched.instants.add(e.startedAt).add(lastTap)
    if (e.jobId) touched.jobs.add(e.jobId)
    else if (e.workOrderId) touched.visits.add(e.workOrderId)
  }
  await syncTimeFeeds(admin, orgId, { userIds: Array.from(touched.users), instants: Array.from(touched.instants), jobIds: Array.from(touched.jobs), workOrderIds: Array.from(touched.visits), actorUserId: null }).catch((err) =>
    console.error('[time-clock] feed sync after auto-close failed', err)
  )
  return closed
}

/** The latest moment we KNOW this person (or, for a machine, its crew) was still working: start, or a later tap. */
async function lastTapFor(admin: SupabaseClient, orgId: string, e: TimeEntry, before: Date): Promise<string> {
  let latest = Date.parse(e.startedAt)
  const db = orgDb(admin, orgId)
  // Only taps made before the moment being judged (the tap being processed is never evidence for the day it closes).
  let q = db.from('time_entries').select('started_at, ended_at').is('removed_at', null).gte('started_at', e.startedAt).lt('started_at', before.toISOString()).neq('id', e.id)
  if (e.userId) q = q.eq('user_id', e.userId)
  else if (e.subId) q = q.eq('sub_id', e.subId)
  else return e.startedAt
  const { data } = await q
  for (const r of (data ?? []) as Array<{ started_at: string; ended_at: string | null }>) {
    latest = Math.max(latest, Date.parse(r.started_at), r.ended_at ? Math.min(Date.parse(r.ended_at), before.getTime()) : 0)
  }
  return new Date(latest).toISOString()
}

export type FinishQuestion = { entryId: string; userId: string; name: string; day: string; startedAt: string; stoppedAt: string }

/** Clocks the system stopped (forgot to clock out) in the last 3 days, still waiting for the real finish time. */
export async function loadFinishQuestions(admin: SupabaseClient, orgId: string, people: Map<string, { name: string }>, timeZone: string, now = new Date()): Promise<FinishQuestion[]> {
  const ids = Array.from(people.keys())
  if (ids.length === 0) return []
  const { data, error } = await orgDb(admin, orgId)
    .from('time_entries')
    .select(TIME_ENTRY_COLUMNS)
    .in('user_id', ids)
    .in('kind', ['work', 'shift'])
    .eq('end_source', 'auto_closed')
    .eq('needs_review', true)
    .is('removed_at', null)
    .gte('started_at', new Date(now.getTime() - 3 * 86_400_000).toISOString())
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return []
    throw error
  }
  const rows = ((data ?? []) as Array<Record<string, unknown>>).map(entryFromRow)
  // One question per forgotten day: a stop clock left running inside a forgotten SHIFT is covered by the shift's answer.
  const shifts = rows.filter((e) => e.kind === 'shift')
  return rows
    .filter((e) => e.kind === 'shift' || !shifts.some((s) => s.userId === e.userId && Date.parse(e.startedAt) >= Date.parse(s.startedAt) && Date.parse(e.startedAt) <= Date.parse(s.endedAt ?? s.startedAt) + 3_600_000))
    .map((e) => ({ entryId: e.id, userId: e.userId!, name: people.get(e.userId!)?.name ?? '', day: localYmd(Date.parse(e.startedAt), timeZone), startedAt: e.startedAt, stoppedAt: e.endedAt! }))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

async function answerFinishTime(
  admin: SupabaseClient,
  orgId: string,
  input: { entryId: string; finishTime: string; allowed: Map<string, unknown>; answeredBy: string | null; config: ClockConfig; now: Date }
): Promise<({ ok: true; userId: string; jobId: string | null; workOrderId: string | null; startedAt: string; endedAt: string }) | Fail> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('id', input.entryId).is('removed_at', null).maybeSingle()
  const e = data ? entryFromRow(data as Record<string, unknown>) : null
  if (!e || !e.userId || !input.allowed.has(e.userId) || e.endSource !== 'auto_closed' || !e.needsReview) return { ok: false, status: 404, error: 'Nothing to answer' }
  const startMs = Date.parse(e.startedAt)
  const day = localYmd(startMs, input.config.timeZone)
  let end = localTimeToInstant(day, input.finishTime, input.config.timeZone)
  // A finish "before" the start is the next morning (a night shift).
  if (end && end.getTime() <= startMs) {
    const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    end = localTimeToInstant(next, input.finishTime, input.config.timeZone)
  }
  if (!end || end.getTime() <= startMs) return { ok: false, status: 400, error: 'That’s before they started' }
  if (end.getTime() - startMs > 24 * 3_600_000 || end.getTime() > input.now.getTime()) return { ok: false, status: 400, error: 'That time doesn’t fit — ask the office to fix it' }
  // A week already approved does not refuse the answer: the end is recorded now (ended_recorded_at), so the feed carries the
  // unpaid time into the next open week as a late-recorded end. Only the office's own edits are refused there.
  const endedAt = end.toISOString()
  const overlap = await overlapRefusal(admin, orgId, { userId: e.userId, kind: e.kind, startedAt: e.startedAt, endedAt, excludeId: e.id, timeZone: input.config.timeZone })
  if (overlap) return { ok: false, status: 409, error: `${overlap} Ask the office.` }
  // The span up to the auto-close end was recorded then; if its week was approved since, the approval already paid it. Only the
  // extension past that end is late: keep the original row (and its recorded time) for the span already paid and put the
  // extension on its own row, recorded now. A shorter answer in an approved week leaves the recorded time alone (nothing new).
  const origEnd = e.endedAt ? Date.parse(e.endedAt) : NaN
  const weekOpenForEnd = await weekIsOpen(admin, orgId, [e.startedAt, e.endedAt])
  const nowIso = new Date().toISOString()
  const hasPaidSpan = Number.isFinite(origEnd) && origEnd > startMs
  if (!weekOpenForEnd && hasPaidSpan && end.getTime() > origEnd) {
    const { error: keepError } = await db
      .from('time_entries')
      .update({ needs_review: false, review_note: 'Finish time given the next day (the rest is the entry after it)', ended_by_user_id: input.answeredBy })
      .eq('id', e.id)
    if (keepError) throw keepError
    const { error: extError } = await db.from('time_entries').insert({
      user_id: e.userId,
      sub_id: e.subId,
      work_order_id: e.workOrderId,
      production_job_id: e.jobId,
      kind: e.kind,
      started_at: e.endedAt,
      ended_at: endedAt,
      source: 'typed',
      end_source: 'typed',
      needs_review: false,
      review_note: 'Finish time given the next day',
      tapped_by_user_id: input.answeredBy,
      ended_by_user_id: input.answeredBy,
      tapped_via: 'office',
      ended_recorded_at: nowIso,
    })
    if (extError) throw extError
  } else {
    const keepRecorded = !weekOpenForEnd && hasPaidSpan && e.endedRecordedAt ? e.endedRecordedAt : nowIso
    const { error } = await db
      .from('time_entries')
      .update({ ended_at: endedAt, end_source: 'typed', ended_recorded_at: keepRecorded, needs_review: false, review_note: 'Finish time given the next day', ended_by_user_id: input.answeredBy })
      .eq('id', e.id)
    if (error) throw error
  }
  await logChange(admin, orgId, e.id, 'finish_answered', input.answeredBy, 'Asked next morning', [{ field: 'ended_at', label: 'End', old: e.endedAt, new: endedAt }])
  if (e.kind === 'shift') {
    // The stop clocks the system also stopped inside this day are answered by the same finish time: no second question.
    const { data: covered } = await db
      .from('time_entries')
      .update({ needs_review: false, review_note: 'Covered by the day clock finish time' })
      .eq('user_id', e.userId)
      .eq('kind', 'work')
      .eq('end_source', 'auto_closed')
      .eq('needs_review', true)
      .is('removed_at', null)
      .gte('started_at', e.startedAt)
      .lte('started_at', endedAt)
      .select('id')
    for (const r of (covered ?? []) as Array<{ id: string }>) await logChange(admin, orgId, r.id, 'finish_answered', input.answeredBy, 'Day clock finish time given', [])
  }
  return { ok: true, userId: e.userId, jobId: e.jobId, workOrderId: e.workOrderId, startedAt: e.startedAt, endedAt }
}

// ---------------------------------------------------------------------------------------------------------------------
// The clock screen (crew link + job page)
// ---------------------------------------------------------------------------------------------------------------------

export type ClockPerson = {
  userId: string
  name: string
  isLead: boolean
  /** Clocked in at a stop / job. */
  /** `workOrderIds`: "Start on several lots" — every lot this one clock is on (2+, absent for one stop). */
  open: { entryId: string; workOrderId: string | null; jobId: string | null; startedAt: string; workOrderIds?: string[] } | null
  onBreak: boolean
  /** Left a stop "going to the next one" today and not clocked in since. */
  travelling: boolean
  /** The day clock: started and not ended (no stop needed). */
  shift: { entryId: string; startedAt: string; /** Who started the day (name), when known. */ startedBy?: string | null } | null
  /** A plain crew member: sees the status, no buttons (only the crew lead clocks the crew). */
  readOnly?: boolean
  /** A read-only member's own clock from before the lead-only rule: they may still end it. */
  selfStarted?: boolean
  /** The day clock has run long enough that the phone asks "still working?" (shortly before the system stops it). */
  shiftLate: boolean
  /** Paid seconds today so far (company time zone): day clock ∪ stops ∪ travel, minus breaks, an open clock counted to now. Optional: older servers omit it. */
  paidTodaySeconds?: number
}

export type ClockState = {
  ready: boolean
  people: ClockPerson[]
  equipment: Array<{ entryId: string; name: string; workOrderId: string | null; startedAt: string }>
  equipmentChoices: Array<{ id: string; name: string }>
  finishQuestions: FinishQuestion[]
  captureLocation: boolean
  timeZone: string
  /** The company clocks the day first (the phone's picture follows the same rules: a job tap starts the day, done-for-the-day ends it). */
  dayFirst?: boolean
  /** "Flag job starts away from the lot" is on: the phone sends its location with a job clock-in (only then). */
  locateStarts?: boolean
}

/** What the clock buttons show. Stops forgotten clocks first, so the lead is asked the same morning. */
export async function loadClockState(admin: SupabaseClient, actor: ClockActor, now = new Date()): Promise<ClockState> {
  const config = await loadClockConfig(admin, actor.orgId)
  const locateStarts = actor.via === 'crew_link' && (await loadStartAwayOn(admin, actor.orgId))
  const empty: ClockState = { ready: true, people: [], equipment: [], equipmentChoices: [], finishQuestions: [], captureLocation: config.settings.captureLocation, timeZone: config.timeZone, dayFirst: config.settings.dayFirst, locateStarts }
  const { people, crews } = await allowedPeople(admin, actor, { settings: config.settings })
  if (people.size === 0) return empty
  const ids = Array.from(people.keys())
  try {
    await autoCloseForgotten(admin, actor.orgId, { now, userIds: ids, config })
    const [openWork, openBreak, openShift, recent, finishQuestions, equipment, items] = await Promise.all([
      loadOpen(admin, actor.orgId, ids, 'work'),
      loadOpen(admin, actor.orgId, ids, 'break'),
      loadOpen(admin, actor.orgId, ids, 'shift'),
      orgDb(admin, actor.orgId)
        .from('time_entries')
        .select('user_id, ended_at, closed_for_travel')
        .in('user_id', ids)
        .eq('kind', 'work')
        .is('removed_at', null)
        .gte('ended_at', new Date(now.getTime() - 18 * 3_600_000).toISOString()),
      loadFinishQuestions(admin, actor.orgId, people, config.timeZone, now),
      loadOpenEquipment(admin, actor.orgId, actor.via === 'crew_link' ? [actor.subId] : crews.map((c) => c.subId), actor.via === 'signed_in' ? actor.userId : null),
      loadEquipmentChoices(admin, actor.orgId),
    ])
    const today = localYmd(now.getTime(), config.timeZone)
    const lastEnd = new Map<string, { at: string; travel: boolean }>()
    for (const r of ((recent as { data?: unknown }).data ?? []) as Array<{ user_id: string; ended_at: string; closed_for_travel: boolean }>) {
      const prev = lastEnd.get(r.user_id)
      if (!prev || r.ended_at > prev.at) lastEnd.set(r.user_id, { at: r.ended_at, travel: r.closed_for_travel === true })
    }
    const itemName = new Map(items.map((i) => [i.id, i.name]))
    // Paid so far today: the same paidTime rule payroll uses, clipped to the local day (DST-safe: the day start is a zoned instant).
    const dayStartMs = (localTimeToInstant(today, '00:00', config.timeZone) ?? new Date(now.getTime() - 24 * 3_600_000)).getTime()
    const { data: todayRows } = await orgDb(admin, actor.orgId)
      .from('time_entries')
      .select(TIME_ENTRY_COLUMNS)
      .in('user_id', ids)
      .in('kind', ['work', 'shift', 'break'])
      .is('removed_at', null)
      .gte('started_at', new Date(now.getTime() - 36 * 3_600_000).toISOString())
    const byUser = new Map<string, TimeEntry[]>()
    for (const r of (todayRows ?? []) as Array<Record<string, unknown>>) {
      const e = entryFromRow(r)
      if (e.userId) byUser.set(e.userId, [...(byUser.get(e.userId) ?? []), e])
    }
    const paidToday = (userId: string) => Math.round(totalSeconds(clipIntervals(paidTime(byUser.get(userId) ?? [], { timeZone: config.timeZone, now: now.getTime(), dayFirst: config.settings.dayFirst }).paid, dayStartMs, now.getTime())))
    const starters = await loadAnyNames(admin, actor.orgId, Array.from(openShift.values()).map((e) => e.tappedBy ?? ''))
    return {
      ...empty,
      people: ids.map((userId) => {
        const p = people.get(userId)!
        const w = openWork.get(userId)
        const sh = openShift.get(userId)
        const last = lastEnd.get(userId)
        return {
          userId,
          name: p.name,
          isLead: p.isLead,
          open: w ? { entryId: w.id, workOrderId: w.workOrderId, jobId: w.jobId, startedAt: w.startedAt, ...(isSplitEntry(w) ? { workOrderIds: entryStops(w).map((st) => st.workOrderId).filter((x): x is string => !!x) } : {}) } : null,
          onBreak: openBreak.has(userId),
          travelling: !w && !!last && last.travel && localYmd(Date.parse(last.at), config.timeZone) === today,
          shift: sh ? { entryId: sh.id, startedAt: sh.startedAt, startedBy: sh.tappedBy ? starters.get(sh.tappedBy) ?? null : null } : null,
          ...(p.readOnly ? { readOnly: true, selfStarted: [w, sh].some((e) => e?.source === 'self_tap') } : {}),
          paidTodaySeconds: paidToday(userId),
          shiftLate: !!sh && now.getTime() - Date.parse(sh.startedAt) >= shiftReminderAfterHours(config.settings) * 3_600_000,
        }
      }),
      equipment: equipment.map((e) => ({ entryId: e.id, name: itemName.get(e.pricebookItemId ?? '') ?? 'Equipment', workOrderId: e.workOrderId, startedAt: e.startedAt })),
      equipmentChoices: items,
      finishQuestions,
    }
  } catch (e) {
    if (isTimeTrackingNotReadyError(e as { code?: string; message?: string })) return { ...empty, ready: false }
    throw e
  }
}

/**
 * Machines that bill by the hour: active price-book items priced per hour (the `hour` unit arrives with the industry
 * profiles migration 202611100090; until then this list is empty and the Equipment button stays hidden).
 */
export async function loadEquipmentChoices(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; name: string }>> {
  const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('id, name, unit, active, is_labor').eq('active', true).limit(500)
  if (error) return []
  // The ONE machine rule (lib/truck-sheet.ts isMachineItem), shared with the plan / visit machine pickers.
  return ((data ?? []) as Array<{ id: string; name: string; unit: string; is_labor?: boolean | null }>).filter((r) => isMachineItem(r)).map((r) => ({ id: r.id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name))
}

// ---------------------------------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------------------------------

type ChangeAction = 'added' | 'updated' | 'removed' | 'auto_closed' | 'finish_answered'

async function logChange(admin: SupabaseClient, orgId: string, entryId: string, action: ChangeAction, by: string | null, reason: string | null, changes: FieldChange[]): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('time_entry_changes').insert({ time_entry_id: entryId, action, changed_by: by, reason, changes })
  if (error) console.error('[time-clock] change log failed', error)
}

export type TimeEntryHistory = { action: ChangeAction; by: string | null; at: string; reason: string | null; changes: FieldChange[] }

export async function loadEntryHistory(admin: SupabaseClient, orgId: string, entryId: string): Promise<TimeEntryHistory[]> {
  const { data } = await orgDb(admin, orgId).from('time_entry_changes').select('action, changed_by, changed_at, reason, changes').eq('time_entry_id', entryId).order('changed_at', { ascending: false }).limit(100)
  const rows = (data ?? []) as Array<{ action: ChangeAction; changed_by: string | null; changed_at: string; reason: string | null; changes: FieldChange[] }>
  const names = await loadAnyNames(admin, orgId, rows.map((r) => r.changed_by ?? ''))
  return rows.map((r) => ({ action: r.action, by: r.changed_by ? names.get(r.changed_by) ?? 'Someone' : r.action === 'auto_closed' ? 'System' : null, at: r.changed_at, reason: r.reason, changes: r.changes ?? [] }))
}

// ---------------------------------------------------------------------------------------------------------------------
// Office: the time list
// ---------------------------------------------------------------------------------------------------------------------

export type TimeListEntry = {
  id: string
  kind: TimeEntry['kind']
  startedAt: string
  endedAt: string | null
  where: string
  workOrderId: string | null
  jobId: string | null
  source: TimeEntry['source']
  endSource: TimeEntry['endSource']
  needsReview: boolean
  reviewNote: string | null
  tappedBy: string | null
  equipment: string | null
}

/** One local day that has a day clock: the day's span, the jobs inside it and the "Shop / travel" rest (paid, not costed). */
export type TimeDayView = {
  day: string
  startedAt: string
  endedAt: string | null
  /** Day clock minus breaks. */
  daySeconds: number
  breakSeconds: number
  jobs: Array<{ label: string; seconds: number }>
  shopSeconds: number
}

export type TimeListPerson = {
  userId: string
  name: string
  paidSeconds: number
  travelSeconds: number
  breakSeconds: number
  regularHours: number
  overtimeHours: number
  /** Hours payroll has for this person this week (regular + overtime), null = nothing saved. */
  payrollHours: number | null
  /** Hours the office typed for this week that the clock is standing in for (null = none), shown "typed vs clocked". */
  typedHours: number | null
  warnings: TimeWarning[]
  /** Days that have a day clock (empty for old days / crews that never tapped Start day). */
  days: TimeDayView[]
  /** Paid time by local day (job time, paid drive, lunch): pay previews. Display only. */
  byDay: PaidDay[]
  entries: TimeListEntry[]
}

export type TimeWeek = {
  ready: boolean
  /** The company clocks the day first: show the Days block. */
  dayFirst: boolean
  weekStart: string
  weekEnd: string
  cutoffAt: string
  editable: boolean
  timeZone: string
  people: TimeListPerson[]
  equipment: TimeListEntry[]
  /** Active people, for "+ Add time". */
  staff: Array<{ userId: string; name: string }>
}

/**
 * One pay week of time: every person with entries, their paid total, warnings, and what payroll has. `ref` = a calendar day
 * (YYYY-MM-DD, the week whose days include it) or an instant (the week it falls in) — on the company's pay-week schedule.
 */
export async function loadTimeWeek(admin: SupabaseClient, orgId: string, ref: string | Date = new Date(), now = new Date()): Promise<TimeWeek> {
  const config = await loadClockConfig(admin, orgId)
  const pw = config.payWeek
  // A day = its first minute (a cutoff is never earlier on its own date), so a day and an instant follow one rule.
  const cutoff = await clockWeekCutoff(admin, orgId, typeof ref === 'string' ? localInstant(ref, '00:00', config.timeZone) : ref, pw)
  await autoCloseForgotten(admin, orgId, { now, config }).catch((e) => console.error('[time-clock] auto-close on list failed', e))
  const from = (await clockWeekPrevCutoff(admin, orgId, cutoff, pw)).getTime() + 1
  const to = cutoff.getTime()
  const period = await findWeekNear(admin, orgId, cutoff, pw)
  const base: TimeWeek = {
    ready: true,
    dayFirst: config.settings.dayFirst,
    weekStart: localYmd(from, config.timeZone),
    weekEnd: cutoffYmd(cutoff, pw),
    cutoffAt: cutoff.toISOString(),
    editable: periodIsEditable(period),
    timeZone: config.timeZone,
    people: [],
    equipment: [],
    staff: [],
  }
  const { data: staffRows } = await orgDb(admin, orgId).from('users').select('id, full_name').eq('active', true).order('full_name').limit(1000)
  base.staff = ((staffRows ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => ({ userId: u.id, name: u.full_name || 'Unnamed' }))
  // In pages: 60 people's week is well past one read's 1,000 entries, and the hours on screen are summed from these.
  const { data, error } = await fetchSupabaseAllPages<Record<string, unknown>>((a, b) =>
    orgDb(admin, orgId)
      .from('time_entries')
      .select(TIME_ENTRY_COLUMNS)
      .is('removed_at', null)
      .gte('started_at', new Date(from - 86_400_000).toISOString())
      .lte('started_at', new Date(to).toISOString())
      .order('started_at', { ascending: true })
      .order('id')
      .range(a, b)
  ).then((rows) => ({ data: rows, error: null }), (failure: { code?: string; message: string }) => ({ data: null, error: failure }))
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return { ...base, ready: false }
    throw error
  }
  const all = ((data ?? []) as Array<Record<string, unknown>>).map(entryFromRow)
  const inWeek = (e: TimeEntry) => {
    const s = Date.parse(e.startedAt)
    const end = e.endedAt ? Date.parse(e.endedAt) : now.getTime()
    return end > from && s <= to
  }
  const labels = await loadWhereLabels(admin, orgId, all)
  const items = new Map((await loadEquipmentNames(admin, orgId, all)).map((i) => [i.id, i.name]))
  const view = (e: TimeEntry): TimeListEntry => ({
    id: e.id,
    kind: e.kind,
    startedAt: e.startedAt,
    endedAt: e.endedAt,
    // "Several lots": every lot, split evenly ("Lot 12 + Lot 13 (split evenly)").
    where: e.kind === 'shift' ? 'Day clock' : isSplitEntry(e) ? `${entryStops(e).map((st) => labels.get(st.workOrderId ?? '') ?? labels.get(`job:${st.jobId ?? ''}`) ?? '—').join(' + ')} (split evenly)` : labels.get(e.workOrderId ?? '') ?? labels.get(`job:${e.jobId ?? ''}`) ?? '—',
    workOrderId: e.workOrderId,
    jobId: e.jobId,
    source: e.source,
    endSource: e.endSource,
    needsReview: e.needsReview,
    reviewNote: e.reviewNote,
    tappedBy: e.tappedBy,
    equipment: e.pricebookItemId ? items.get(e.pricebookItemId) ?? 'Equipment' : null,
  })
  const byUser = new Map<string, TimeEntry[]>()
  for (const e of all) if (e.userId) byUser.set(e.userId, [...(byUser.get(e.userId) ?? []), e])
  const names = await loadAnyNames(admin, orgId, [...Array.from(byUser.keys()), ...all.map((e) => e.tappedBy ?? '')])
  const payroll = new Map<string, number>()
  const typedAside = new Map<string, number>()
  if (period) {
    const { data: hours } = await orgDb(admin, orgId)
      .from('payroll_rep_hours')
      .select('user_id, regular_hours, overtime_hours, hours_source, typed_regular_hours, typed_overtime_hours')
      .eq('payroll_period_id', period.id)
    for (const h of (hours ?? []) as Array<{ user_id: string; regular_hours: number; overtime_hours: number; hours_source: string | null; typed_regular_hours: number | null; typed_overtime_hours: number | null }>) {
      payroll.set(h.user_id, Number(h.regular_hours || 0) + Number(h.overtime_hours || 0))
      if (h.hours_source === 'clock' && h.typed_regular_hours !== null) typedAside.set(h.user_id, Number(h.typed_regular_hours || 0) + Number(h.typed_overtime_hours || 0))
    }
  }
  for (const [userId, entries] of Array.from(byUser.entries())) {
    const shown = entries.filter(inWeek)
    if (shown.length === 0) continue
    const t = paidTime(entries, { timeZone: config.timeZone, dayFirst: config.settings.dayFirst })
    const paid = totalSeconds(clipIntervals(t.paid, from, to))
    const split = splitOvertime(paid, config.settings.overtimeAfterHours)
    base.people.push({
      userId,
      name: names.get(userId) ?? 'Unnamed',
      paidSeconds: paid,
      travelSeconds: totalSeconds(clipIntervals(t.travel, from, to)),
      breakSeconds: totalSeconds(clipIntervals(t.breaks, from, to)),
      regularHours: split.regularHours,
      overtimeHours: split.overtimeHours,
      payrollHours: payroll.has(userId) ? payroll.get(userId)! : null,
      typedHours: typedAside.has(userId) ? typedAside.get(userId)! : null,
      warnings: weekWarnings(entries, { timeZone: config.timeZone, settings: config.settings, weekFrom: from, weekTo: to, now: now.getTime() }),
      days: dayViews(shown, view, config.timeZone, from, to),
      byDay: paidTimeByDay(t, from, to, config.timeZone),
      entries: shown.map((e) => ({ ...view(e), tappedBy: e.tappedBy ? names.get(e.tappedBy) ?? null : null })),
    })
  }
  base.people.sort((a, b) => Number(b.warnings.some((w) => w.code === 'needs_review')) - Number(a.warnings.some((w) => w.code === 'needs_review')) || a.name.localeCompare(b.name))
  base.equipment = all.filter((e) => e.kind === 'equipment' && inWeek(e)).map((e) => ({ ...view(e), tappedBy: e.tappedBy ? names.get(e.tappedBy) ?? null : null }))
  return base
}

/** Each day clock of the week with the job time inside it (by place) and the Shop / travel rest. Display only. */
function dayViews(entries: TimeEntry[], view: (e: TimeEntry) => TimeListEntry, timeZone: string, from: number, to: number): TimeDayView[] {
  const breaks = entries.filter((e) => e.kind === 'break' && e.endedAt).map((e) => ({ start: Date.parse(e.startedAt), end: Date.parse(e.endedAt!) }))
  const out: TimeDayView[] = []
  for (const sh of entries.filter((e) => e.kind === 'shift' && e.endedAt && Date.parse(e.endedAt) > from && Date.parse(e.startedAt) <= to)) {
    const span = [{ start: Date.parse(sh.startedAt), end: Date.parse(sh.endedAt!) }]
    const net = subtractIntervals(span, breaks)
    const jobs = new Map<string, number>()
    let covered: Array<{ start: number; end: number }> = []
    for (const e of entries.filter((x) => x.kind === 'work' && x.endedAt)) {
      const inside = clipIntervals(subtractIntervals([{ start: Date.parse(e.startedAt), end: Date.parse(e.endedAt!) }], breaks), span[0].start, span[0].end)
      const secs = totalSeconds(inside)
      if (secs <= 0) continue
      const label = view(e).where
      jobs.set(label, (jobs.get(label) ?? 0) + secs)
      covered = [...covered, ...inside]
    }
    out.push({
      day: localYmd(span[0].start, timeZone),
      startedAt: sh.startedAt,
      endedAt: sh.endedAt,
      daySeconds: totalSeconds(net),
      breakSeconds: totalSeconds(clipIntervals(breaks, span[0].start, span[0].end)),
      jobs: Array.from(jobs, ([label, seconds]) => ({ label, seconds })),
      shopSeconds: totalSeconds(subtractIntervals(net, covered)),
    })
  }
  return out.sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1))
}

/** "Stop label" per work order and "Job 26-0141" per job, for the list. */
export async function loadWhereLabels(admin: SupabaseClient, orgId: string, entries: TimeEntry[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const db = orgDb(admin, orgId)
  const woIds = Array.from(new Set(entries.flatMap((e) => entryStops(e).map((st) => st.workOrderId)).filter(Boolean) as string[]))
  const jobIds = Array.from(new Set(entries.flatMap((e) => entryStops(e).map((st) => st.jobId)).filter(Boolean) as string[]))
  for (let i = 0; i < woIds.length; i += 200) {
    const { data } = await db.from('work_orders').select('id, title, work_order_number').in('id', woIds.slice(i, i + 200))
    for (const w of (data ?? []) as Array<{ id: string; title: string | null; work_order_number: string | null }>) out.set(w.id, w.title || w.work_order_number || 'Visit')
  }
  for (let i = 0; i < jobIds.length; i += 200) {
    const { data } = await db.from('production_jobs').select('id, job_number').in('id', jobIds.slice(i, i + 200))
    for (const j of (data ?? []) as Array<{ id: string; job_number: string | null }>) out.set(`job:${j.id}`, `Job ${j.job_number ?? ''}`.trim())
  }
  return out
}

async function loadEquipmentNames(admin: SupabaseClient, orgId: string, entries: TimeEntry[]): Promise<Array<{ id: string; name: string }>> {
  const ids = Array.from(new Set(entries.map((e) => e.pricebookItemId).filter(Boolean) as string[]))
  if (ids.length === 0) return []
  const { data } = await orgDb(admin, orgId).from('pricebook_items').select('id, name').in('id', ids)
  return (data ?? []) as Array<{ id: string; name: string }>
}

async function weekIsOpen(admin: SupabaseClient, orgId: string, isoTimes: Array<string | null | undefined>): Promise<boolean> {
  const { payWeek } = await loadClockConfig(admin, orgId)
  for (const iso of isoTimes) {
    if (!iso) continue
    const p = await findWeekNear(admin, orgId, await clockWeekCutoff(admin, orgId, new Date(iso), payWeek), payWeek)
    if (!periodIsEditable(p)) return false
  }
  return true
}

const LOCKED = 'That week is already approved, so its time can’t change. Add the fix to an open week.'

/**
 * Why this stretch can't be saved because it overlaps the same person's other time of the same kind (work over work,
 * lunch over lunch), or null. Open-ended entries reach to forever. Equipment is never checked (machines aren't people).
 */
export async function overlapRefusal(
  admin: SupabaseClient,
  orgId: string,
  input: { userId: string | null; kind: string; startedAt: string; endedAt: string | null; excludeId?: string | null; timeZone?: string }
): Promise<string | null> {
  if (!input.userId || input.kind === 'equipment') return null
  let q = orgDb(admin, orgId)
    .from('time_entries')
    .select('id, started_at, ended_at')
    .eq('user_id', input.userId)
    .eq('kind', input.kind)
    .is('removed_at', null)
    .or(`ended_at.is.null,ended_at.gt.${new Date(input.startedAt).toISOString()}`)
  if (input.endedAt) q = q.lt('started_at', new Date(input.endedAt).toISOString())
  if (input.excludeId) q = q.neq('id', input.excludeId)
  const { data, error } = await q.limit(1)
  if (error) throw error
  const hit = ((data ?? []) as Array<{ started_at: string; ended_at: string | null }>)[0]
  if (!hit) return null
  const tz = input.timeZone ?? 'UTC'
  const when = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
  return `That overlaps other ${input.kind === 'break' ? 'lunch' : 'time'} for this person (${when(hit.started_at)} – ${hit.ended_at ? when(hit.ended_at) : 'still clocked in'}). Fix that one first.`
}

async function checkWhere(admin: SupabaseClient, orgId: string, edit: EntryEdit): Promise<Where | Fail | null> {
  if (!('workOrderId' in edit) && !('jobId' in edit)) return null
  const db = orgDb(admin, orgId)
  if (edit.workOrderId) {
    const { data } = await db.from('work_orders').select('id, job_id').eq('id', edit.workOrderId).maybeSingle()
    if (!data) return { ok: false, status: 404, error: 'Visit not found' }
    return { workOrderId: edit.workOrderId, jobId: (data as { job_id: string | null }).job_id }
  }
  if (edit.jobId) {
    const { data } = await db.from('production_jobs').select('id').eq('id', edit.jobId).maybeSingle()
    if (!data) return { ok: false, status: 404, error: 'Job not found' }
    return { workOrderId: null, jobId: edit.jobId }
  }
  return { workOrderId: null, jobId: null }
}

/** Office: add a stretch of time someone forgot to tap (reason required). */
export async function addTimeEntry(admin: SupabaseClient, orgId: string, actorUserId: string, edit: EntryEdit & { userId?: string }, reason: string): Promise<{ ok: true; id: string } | Fail> {
  const db = orgDb(admin, orgId)
  const { data: person } = await db.from('users').select('id').eq('id', edit.userId).maybeSingle()
  if (!person) return { ok: false, status: 404, error: 'Person not found' }
  if (!(await weekIsOpen(admin, orgId, [edit.startedAt, edit.endedAt]))) return { ok: false, status: 409, error: LOCKED }
  const where = await checkWhere(admin, orgId, edit)
  if (where && 'ok' in where) return where
  const { timeZone } = await loadClockConfig(admin, orgId)
  const overlap = await overlapRefusal(admin, orgId, { userId: edit.userId!, kind: edit.kind ?? 'work', startedAt: edit.startedAt!, endedAt: edit.endedAt ?? null, timeZone })
  if (overlap) return { ok: false, status: 409, error: overlap }
  const row = {
    ended_recorded_at: new Date().toISOString(),
    user_id: edit.userId,
    kind: edit.kind ?? 'work',
    started_at: edit.startedAt,
    ended_at: edit.endedAt,
    source: 'typed',
    end_source: 'typed',
    work_order_id: where?.workOrderId ?? null,
    production_job_id: where?.jobId ?? null,
    tapped_by_user_id: actorUserId,
    ended_by_user_id: actorUserId,
    tapped_via: 'office',
    ...(edit.needsReview ? { needs_review: true, review_note: edit.reviewNote ?? null } : {}),
    ...(edit.clientTapId ? { client_tap_id: edit.clientTapId } : {}),
  }
  const { data, error } = await db.from('time_entries').insert(row).select('id').single()
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return { ok: false, status: 503, error: TIME_TRACKING_NOT_READY }
    if (isDayClockNotReadyError(error)) return { ok: false, status: 503, error: DAY_CLOCK_NOT_READY }
    if (error.code === '42501') return { ok: false, status: 400, error: 'That isn’t in your company' }
    throw error
  }
  const id = (data as { id: string }).id
  await logChange(admin, orgId, id, 'added', actorUserId, reason, diffFields({}, row, LABELS_BY_COLUMN))
  await syncTimeFeeds(admin, orgId, { userIds: [edit.userId!], instants: [edit.startedAt!, edit.endedAt!], jobIds: where?.jobId ? [where.jobId] : [], workOrderIds: where?.workOrderId && !where.jobId ? [where.workOrderId] : [], actorUserId }).catch((e) => console.error('[time-clock] feed sync failed', e))
  return { ok: true, id }
}

const LABELS_BY_COLUMN: Record<string, string> = ENTRY_FIELD_LABELS

/** Office: change an entry (reason required; the week must still be open — both the old and the new times). */
export async function editTimeEntry(admin: SupabaseClient, orgId: string, actorUserId: string, entryId: string, edit: EntryEdit, reason: string): Promise<{ ok: true } | Fail> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('id', entryId).is('removed_at', null).maybeSingle()
  if (!data) return { ok: false, status: 404, error: 'Entry not found' }
  const before = data as Record<string, unknown>
  const e = entryFromRow(before)
  if (e.kind === 'equipment' && edit.kind) return { ok: false, status: 400, error: 'Equipment time stays equipment' }
  const startedAt = edit.startedAt ?? e.startedAt
  const endedAt = edit.endedAt === undefined ? e.endedAt : edit.endedAt
  if (endedAt && Date.parse(endedAt) < Date.parse(startedAt)) return { ok: false, status: 400, error: 'End is before start' }
  if (endedAt && Date.parse(endedAt) - Date.parse(startedAt) > 24 * 3_600_000) return { ok: false, status: 400, error: 'One entry can’t be longer than 24 hours — split it' }
  if (!(await weekIsOpen(admin, orgId, [e.startedAt, e.endedAt, startedAt, endedAt]))) return { ok: false, status: 409, error: LOCKED }
  const where = await checkWhere(admin, orgId, edit)
  if (where && 'ok' in where) return where
  // Stop time must name its stop or job (the day clock and breaks need not).
  if ((edit.kind ?? e.kind) === 'work' && !(where ? where.workOrderId || where.jobId : e.workOrderId || e.jobId)) return { ok: false, status: 400, error: 'Which job or visit?' }
  const { timeZone } = await loadClockConfig(admin, orgId)
  const overlap = await overlapRefusal(admin, orgId, { userId: e.userId, kind: edit.kind ?? e.kind, startedAt, endedAt, excludeId: e.id, timeZone })
  if (overlap) return { ok: false, status: 409, error: overlap }
  const patch: Record<string, unknown> = {}
  if (edit.startedAt !== undefined) patch.started_at = edit.startedAt
  if (edit.endedAt !== undefined) {
    patch.ended_at = edit.endedAt
    patch.ended_recorded_at = edit.endedAt ? new Date().toISOString() : null
    patch.end_source = edit.endedAt ? 'typed' : null
    patch.ended_by_user_id = edit.endedAt ? actorUserId : null
  }
  if (edit.kind !== undefined) patch.kind = edit.kind
  if (where) {
    patch.work_order_id = where.workOrderId
    patch.production_job_id = where.jobId
  }
  // A "several lots" entry moved to one stop (or made a break / day) is an ordinary entry from now on: its lots are dropped
  // (the re-sync below re-costs every lot it was on: they are passed by name, the entry no longer carries them).
  if (isSplitEntry(e) && (where || (edit.kind !== undefined && edit.kind !== 'work'))) Object.assign(patch, { shared_work_order_ids: null, shared_job_ids: null })
  // Looking at it and fixing it is the review; the office can also just clear the flag.
  if (edit.needsReview !== undefined) patch.needs_review = edit.needsReview
  else if (before.needs_review === true) patch.needs_review = false
  if (edit.reviewNote !== undefined) patch.review_note = edit.reviewNote
  const changes = diffFields(
    { ...before, started_at: normIso(before.started_at), ended_at: normIso(before.ended_at) },
    { ...patch, ...(patch.started_at ? { started_at: normIso(patch.started_at) } : {}), ...('ended_at' in patch ? { ended_at: normIso(patch.ended_at) } : {}) },
    LABELS_BY_COLUMN
  )
  if (changes.length === 0) return { ok: false, status: 400, error: 'Nothing changed' }
  const { error } = await db.from('time_entries').update(patch).eq('id', entryId)
  if (error) {
    if (error.code === '23505') return { ok: false, status: 409, error: 'They already have a clock running — stop that one first' }
    if (isDayClockNotReadyError(error)) return { ok: false, status: 503, error: DAY_CLOCK_NOT_READY }
    if (error.code === '42501') return { ok: false, status: 400, error: 'That isn’t in your company' }
    throw error
  }
  await logChange(admin, orgId, entryId, 'updated', actorUserId, reason, changes)
  const jobIds = Array.from(new Set([...entryStops(e).map((st) => st.jobId), where?.jobId].filter(Boolean) as string[]))
  const workOrderIds = [e.jobId ? null : e.workOrderId, where?.jobId ? null : where?.workOrderId].filter(Boolean) as string[]
  await syncTimeFeeds(admin, orgId, { userIds: e.userId ? [e.userId] : [], instants: [e.startedAt, e.endedAt, startedAt, endedAt].filter(Boolean) as string[], jobIds, workOrderIds, actorUserId }).catch((err) =>
    console.error('[time-clock] feed sync failed', err)
  )
  return { ok: true }
}

const normIso = (v: unknown) => (typeof v === 'string' && v ? new Date(v).toISOString() : v ?? null)

/** Office: take an entry out (kept, marked removed; reason required). */
export async function removeTimeEntry(admin: SupabaseClient, orgId: string, actorUserId: string, entryId: string, reason: string): Promise<{ ok: true } | Fail> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('id', entryId).is('removed_at', null).maybeSingle()
  if (!data) return { ok: false, status: 404, error: 'Entry not found' }
  const e = entryFromRow(data as Record<string, unknown>)
  if (!(await weekIsOpen(admin, orgId, [e.startedAt, e.endedAt]))) return { ok: false, status: 409, error: LOCKED }
  const { error } = await db.from('time_entries').update({ removed_at: new Date().toISOString(), removed_by: actorUserId }).eq('id', entryId)
  if (error) throw error
  await logChange(admin, orgId, entryId, 'removed', actorUserId, reason, [])
  await syncTimeFeeds(admin, orgId, { userIds: e.userId ? [e.userId] : [], instants: [e.startedAt, e.endedAt].filter(Boolean) as string[], jobIds: Array.from(new Set(entryStops(e).map((st) => st.jobId).filter(Boolean) as string[])), workOrderIds: !e.jobId && e.workOrderId ? [e.workOrderId] : [], actorUserId }).catch((err) =>
    console.error('[time-clock] feed sync failed', err)
  )
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// Feeds: payroll hours + job labor cost
// ---------------------------------------------------------------------------------------------------------------------

export type FeedResult = { weeks: number; hoursSaved: number; skipped: Array<{ userId?: string; jobId?: string; reason: string; status?: number }>; costLines: number }

/**
 * Refresh what payroll and the job ledger get from the clock, for the people / jobs / weeks a change touched.
 *  - Payroll: each person's paid time in the pay week (closed entries only; exact seconds, no rounding to quarter hours;
 *    regular up to the company's overtime line, the rest overtime) → `saveHoursEntries` (its audit row is the trail).
 *    A week that is approved (or being approved) is never touched. The clock is the source of these people's hours
 *    while the switch is on: fixes go in the time list, not the hours box.
 *  - Labor cost: one job_cost_lines row per job per WORK DAY (company time zone, dated that day, `time_week_ending` = its
 *    pay week) and one visit_labor_costs row per visit-with-no-job per work day = Σ work time on it (breaks out, drive
 *    time out) + its share of day-clock time no stop covers, × the person's hourly rate (straight time; the overtime
 *    premium is not spread). Time of people with no rate is costed $0 and counted as unpriced seconds (never silent).
 *    Before migration 202612050110: one job line per pay week dated the week ending, visits skipped (as before).
 */
export async function syncTimeFeeds(
  admin: SupabaseClient,
  orgId: string,
  input: { userIds: string[]; instants: string[]; jobIds: string[]; workOrderIds?: string[]; actorUserId: string | null; hoursOnly?: boolean }
): Promise<FeedResult> {
  const out: FeedResult = { weeks: 0, hoursSaved: 0, skipped: [], costLines: 0 }
  if (!input.instants.some((iso) => Number.isFinite(Date.parse(iso)))) return out
  const config = await loadClockConfig(admin, orgId)
  // Probed right before the labor cost below (never ahead of the payroll hours, which must not depend on it); once per call.
  let daily: boolean | undefined
  let costError: unknown = null
  let hoursError: unknown = null
  // Weeks on the company's own pay-week schedule (lib/payroll-week-schedule.ts), the same rule payroll uses.
  const cutoffs = new Map<string, Date>()
  for (const iso of input.instants) {
    const t = Date.parse(iso)
    if (!Number.isFinite(t)) continue
    const c = await clockWeekCutoff(admin, orgId, new Date(t), config.payWeek)
    cutoffs.set(c.toISOString(), c)
  }
  // A touched week that is already approved can't change: its late time is carried into the first OPEN week after it
  // (past any further approved weeks; the carry below walks back over every approved week in a row).
  const weeks = Array.from(cutoffs.values())
  if (weeks.length) {
    // One read of the stored weeks around the touched ones; the walk over approved weeks is then in memory.
    const lo = Math.min(...weeks.map((c) => c.getTime())) - 36 * 3_600_000
    const stored = await loadWeekRows(admin, orgId, lo, Math.max(...weeks.map((c) => c.getTime())) + (APPROVED_RUN_MAX + 1) * 7 * 86_400_000)
    for (const c of [...weeks]) {
      let at = c
      for (let i = 0; i < APPROVED_RUN_MAX; i++) {
        if (periodIsEditable(weekNearIn(stored, at, config.payWeek))) break
        at = nextWeekCutoff(at, config.payWeek)
        if (!cutoffs.has(at.toISOString())) {
          cutoffs.set(at.toISOString(), at)
          weeks.push(at)
        }
      }
    }
  }
  for (const cutoff of weeks) {
    out.weeks++
    const prevCutoff = await clockWeekPrevCutoff(admin, orgId, cutoff, config.payWeek)
    const from = prevCutoff.getTime() + 1
    const to = cutoff.getTime()
    const period = input.userIds.length > 0 ? await findOrCreateWeek(admin, orgId, cutoff, config.payWeek) : await findWeekNear(admin, orgId, cutoff, config.payWeek)
    const weekOpen = periodIsEditable(period)
    const rateCache = new Map<string, number | null>()
    const rateFor = async (userId: string) => {
      if (!rateCache.has(userId)) {
        const a = await loadPlanForWeek(admin, userId, orgId, cutoff.toISOString(), { leftOrSaved: true, clock: { timeZone: config.payWeek.timeZone } })
        rateCache.set(userId, resolveHourlyRate({ hourlyRateOverride: a?.hourly_rate_override, compPlan: a?.comp_plans as never }))
      }
      return rateCache.get(userId) ?? null
    }

    // ---- payroll hours
    if (period && weekOpen) {
      // The approved weeks right before this one (one or several in a row): time recorded after an approval began was never paid there.
      const approvedBefore = input.userIds.length ? await loadApprovedRun(admin, orgId, cutoff, config.payWeek) : []
      const earliestFrom = approvedBefore.length ? approvedBefore[approvedBefore.length - 1].from : from
      for (const userId of input.userIds) {
        // One recompute per person at a time: two taps landing together can't write an older total over a newer one.
        // One person's failure (a held lease, a read error) never drops the rest of the crew or the later weeks: it is noted
        // in `skipped` and the first one is raised after every person and week was tried (approval re-syncs before paying).
        let res: Awaited<ReturnType<typeof saveHoursEntries>>
        try {
          res = await withFeedLock(admin, orgId, userId, async () => {
            const entries = await loadPersonEntries(admin, orgId, userId, earliestFrom - 86_400_000, to + 86_400_000)
            const t = paidTime(entries, { timeZone: config.timeZone, dayFirst: config.settings.dayFirst })
            let paid = totalSeconds(clipIntervals(t.paid, from, to))
            let carried = 0
            // "Already paid" is measured per approved week of the run, newest first: an end recorded before an approval was paid by the
            // first open week after the approval that was live then (an open week between two approvals carried it, and that week's own
            // approval paid it), so only ends recorded after it are carried here, once, never again by the next week. Weeks can be
            // approved out of order, so the newest week is not necessarily the last one approved: week w was paid by the LATEST approval
            // among w and every newer week of the run (a late end lands here only if no week from w up to this one was open when it
            // was recorded). In order, that is the newest week's approval for every week, as before.
            // Known gap (accepted): an end recorded just before an approval whose sync runs after the approval started is paid by no
            // week (the approval's own recompute never saw it); the office adds that time in an open week.
            let paidBy = 0
            const paidByWeek = approvedBefore.map((w) => (paidBy = Math.max(paidBy, w.at)))
            for (let i = 0; i < approvedBefore.length; i++) {
              const w = approvedBefore[i]
              const wPaidBy = paidByWeek[i]
              const knownThen = entries.filter((e) => e.endedAt && !(e.endedRecordedAt && Date.parse(e.endedRecordedAt) > wPaidBy))
              // Split at the cutoff: what the approved week should have paid (union over ALL its entries) minus what was paid by
              // then (a day still open then paid nothing for itself). A day clock that ends after approval carries only the
              // time no stop already paid, never the whole day twice.
              const owed = clipIntervals(t.paid, w.from, w.to)
              const paidThen = clipIntervals(paidTime(knownThen, { timeZone: config.timeZone, dayFirst: config.settings.dayFirst }).paid, w.from, w.to)
              carried += totalSeconds(subtractIntervals(owed, paidThen))
            }
            paid += carried
            const split = splitOvertime(paid, config.settings.overtimeAfterHours)
            return saveHoursEntries(admin, {
              orgId,
              periodId: period.id,
              cutoffAt: period.cutoff_at,
              clock: { timeZone: config.payWeek.timeZone },
              actorUserId: input.actorUserId ?? userId,
              source: 'clock',
              entries: [{ user_id: userId, regular_hours: split.regularHours, overtime_hours: split.overtimeHours, reason: carried ? `Time clock (incl. ${formatDuration(carried)} from the approved week before)` : 'Time clock' }],
            })
          })
        } catch (e) {
          out.skipped.push({ userId, reason: e instanceof Error ? e.message : String(e) })
          hoursError ??= e
          continue
        }
        if (res.ok) out.hoursSaved++
        else out.skipped.push({ userId, reason: res.error, status: res.status })
      }
    } else if (input.userIds.length) {
      out.skipped.push({ reason: 'week approved' })
    }

    // The approval re-sync needs the payroll hours only (labor cost is not pay).
    if (input.hoursOnly) continue
    // A failure here (the daily-rows probe, a cost write) must not stop the NEXT week's payroll hours: remember it, finish
    // every week's hours, then rethrow (the caller logs it; the cost re-syncs on the next touch).
    try {
      // ---- labor cost: jobs (job_cost_lines) and visits with no job (visit_labor_costs), one row per work day
      // Day-clock time no stop tap covers is shared over that day's stops (allocateShiftTime): per person and local day, cached
      // for the week, with each stop's job expected hours as the weights when every stop has them. A stop on a job costs to the
      // job only; a stop on a visit with no job costs to the visit (never both).
      if (daily === undefined) daily = await laborByDayReady(admin, orgId)
      const dailyRows = daily
      const weekEnding = cutoffYmd(cutoff, config.payWeek)
      const dayWins = localDayWindows(from, to, config.timeZone)
      // Before migration 202612050110 a job keeps ONE line per pay week dated the week ending (the old unique key allows no more).
      const keyOf = (day: string) => (dailyRows ? day : weekEnding)
      const entriesCache = new Map<string, TimeEntry[]>()
      const personEntries = async (userId: string) => {
        if (!entriesCache.has(userId)) entriesCache.set(userId, await loadPersonEntries(admin, orgId, userId, from - 86_400_000, to + 86_400_000))
        return entriesCache.get(userId)!
      }
      /** Per person: stop key (`job:<id>` / `wo:<id>`) → day → allocated seconds. */
      const allocCache = new Map<string, Map<string, Map<string, number>>>()
      const allocationFor = async (userId: string): Promise<Map<string, Map<string, number>>> => {
        const hit = allocCache.get(userId)
        if (hit) return hit
        const entries = await personEntries(userId)
        const jobIdsOf = Array.from(new Set(entries.filter((e) => e.kind === 'work' && e.jobId).map((e) => e.jobId!)))
        const expected = new Map<string, number>()
        if (jobIdsOf.length && entries.some((e) => e.kind === 'shift')) {
          const { data: jobs } = await orgDb(admin, orgId).from('production_jobs').select('id, estimated_duration_hours').in('id', jobIdsOf)
          for (const j of (jobs ?? []) as Array<{ id: string; estimated_duration_hours: number | null }>) if (Number(j.estimated_duration_hours) > 0) expected.set(j.id, Number(j.estimated_duration_hours))
        }
        const byStop = new Map<string, Map<string, number>>()
        if (entries.some((e) => e.kind === 'shift')) {
          for (const win of dayWins) {
            const { stops } = allocateShiftTime(entries, { from: win.start, to: win.end, dayFirst: config.settings.dayFirst, expectedHours: (st) => (st.jobId ? expected.get(st.jobId) ?? null : null) })
            for (const st of stops) {
              const key = st.jobId ? `job:${st.jobId}` : st.workOrderId ? `wo:${st.workOrderId}` : null
              if (!key || st.allocatedSeconds <= 0) continue
              const days = byStop.get(key) ?? new Map<string, number>()
              days.set(win.day, (days.get(win.day) ?? 0) + st.allocatedSeconds)
              byStop.set(key, days)
            }
          }
        }
        allocCache.set(userId, byStop)
        return byStop
      }
      // A shift ended (or edited) touches the jobs / visits of the stops inside it, even when no stop was tapped just now.
      const weekJobIds = new Set(input.jobIds)
      const weekVisitIds = new Set(dailyRows ? input.workOrderIds ?? [] : [])
      for (const userId of input.userIds) {
        for (const key of Array.from((await allocationFor(userId)).keys())) {
          if (key.startsWith('job:')) weekJobIds.add(key.slice(4))
          else if (dailyRows) weekVisitIds.add(key.slice(3))
        }
        // ...and so does REMOVING or editing one: every job / visit this person has stop time on this week is re-costed,
        // including one whose share just went to zero (its old allocated cost must drop, not stay).
        // A stop counts when it overlaps the week OR sits inside a day-clock shift that does (a shift across the cutoff re-costs
        // the stops on both sides of it).
        const mine = await personEntries(userId)
        const overlaps = (e: TimeEntry) => Date.parse(e.startedAt) <= to && (e.endedAt ? Date.parse(e.endedAt) : Date.parse(e.startedAt)) >= from
        const shifts = mine.filter((e) => e.kind === 'shift' && overlaps(e))
        for (const e of mine) {
          if (e.kind !== 'work' || (!e.jobId && !e.workOrderId)) continue
          const st = Date.parse(e.startedAt)
          if (!(overlaps(e) || shifts.some((sh) => st >= Date.parse(sh.startedAt) && st <= (sh.endedAt ? Date.parse(sh.endedAt) : Number.MAX_SAFE_INTEGER)))) continue
          for (const stop of entryStops(e)) {
            if (stop.jobId) weekJobIds.add(stop.jobId)
            else if (dailyRows && stop.workOrderId) weekVisitIds.add(stop.workOrderId)
          }
        }
      }

      /** Σ over the people on a stop of (measured work time − breaks + allocated shift share) × rate, per day key. */
      const costStop = async (stopKey: string, work: TimeEntry[]): Promise<Map<string, DayCost>> => {
        const byDay = new Map<string, DayCost>()
        const users = Array.from(new Set(work.map((e) => e.userId!)))
        // "Several lots" entries give this stop only its even share of their time (stopShareSeconds); ordinary entries count whole.
        const onThisStop = (st: { workOrderId: string | null; jobId: string | null }) => (stopKey.startsWith('job:') ? st.jobId === stopKey.slice(4) : !st.jobId && st.workOrderId === stopKey.slice(3))
        for (const userId of users) {
          // Day first: stop time outside the day clock on a day that has one is not paid, so it is not costed either (stopWorkIntervals).
          // "Several lots" entries are trimmed by the same rule one by one, then this stop gets only its even share.
          const myWork = work.filter((e) => e.userId === userId)
          const personAll = await personEntries(userId)
          const iv = (e: TimeEntry) => ({ start: Date.parse(e.startedAt), end: Date.parse(e.endedAt!) })
          const rule = { timeZone: config.timeZone, dayFirst: config.settings.dayFirst }
          const net = stopWorkIntervals(myWork.filter((e) => !isSplitEntry(e)).map(iv), personAll, rule)
          const splitNet = myWork.filter(isSplitEntry).map((e) => ({ e, net: stopWorkIntervals([iv(e)], personAll, rule) }))
          const shared = (await allocationFor(userId)).get(stopKey)
          let rate: number | null | undefined
          for (const win of dayWins) {
            let measured = totalSeconds(clipIntervals(net, win.start, win.end))
            for (const x of splitNet) measured += stopShareSeconds(x.e, totalSeconds(clipIntervals(x.net, win.start, win.end)), onThisStop)
            const allocated = Math.round(shared?.get(win.day) ?? 0)
            const s = measured + allocated
            if (s === 0) continue
            if (rate === undefined) rate = await rateFor(userId)
            const acc = byDay.get(keyOf(win.day)) ?? { amount: 0, seconds: 0, allocatedSeconds: 0, unpricedSeconds: 0 }
            if (rate == null) acc.unpricedSeconds += s
            else {
              acc.seconds += s
              acc.allocatedSeconds += allocated
              acc.amount += (s / 3600) * rate
            }
            byDay.set(keyOf(win.day), acc)
          }
        }
        return byDay
      }
      const closedWork = (rows: unknown) => ((rows ?? []) as Array<Record<string, unknown>>).map(entryFromRow).filter((e) => e.endedAt && e.userId)

      /**
       * Read a stop's work entries and cost them INSIDE the stop's lease (lesson: a unique key alone doesn't make read-then-write
       * sync correct). Everything the cost depends on is read fresh under the lease — the stop's entries and the people's own
       * entries (breaks, day clock, other stops) — so a slower sync that read earlier can never write over a newer one.
       */
      const freshStopCost = async (stopKey: string, filter: { column: 'production_job_id' | 'work_order_id'; id: string }) => {
        // A job's entries include "several lots" entries that carry it (a visit with no job is never in one: lots are jobs).
        const { data: rows, error } = await readOnStops(filter.column === 'production_job_id' ? 'production_job_id' : null, [filter.id], (f) => {
          let q = orgDb(admin, orgId).from('time_entries').select(TIME_ENTRY_COLUMNS)
          q = f ? q.or(f) : q.eq(filter.column, filter.id)
          if (filter.column === 'work_order_id') q = q.is('production_job_id', null)
          return q
            .eq('kind', 'work')
            .is('removed_at', null)
            .lte('started_at', new Date(to).toISOString())
            .gte('started_at', new Date(from - 86_400_000).toISOString())
        })
        if (error) throw error
        const work = closedWork(rows)
        for (const u of Array.from(new Set(work.map((e) => e.userId!)))) {
          entriesCache.delete(u)
          allocCache.delete(u)
        }
        return costStop(stopKey, work)
      }

      for (const jobId of Array.from(weekJobIds)) {
        out.costLines += await withCostLock(admin, orgId, `job:${jobId}:${weekEnding}`, async () => {
          const byDay = await freshStopCost(`job:${jobId}`, { column: 'production_job_id', id: jobId })
          return writeJobLaborDays(admin, orgId, { jobId, weekEnding, daily: dailyRows, byDay, actorUserId: input.actorUserId })
        })
      }

      if (dailyRows && weekVisitIds.size) {
        // A visit that belongs to a job costs to the job only (the job's line reads its entries by production_job_id).
        const ids = Array.from(weekVisitIds)
        const { data: wos, error: woErr } = await orgDb(admin, orgId).from('work_orders').select('id, job_id').in('id', ids)
        if (woErr) throw woErr
        const onJob = new Set(((wos ?? []) as Array<{ id: string; job_id: string | null }>).filter((w) => w.job_id).map((w) => w.id))
        const known = new Set(((wos ?? []) as Array<{ id: string }>).map((w) => w.id))
        for (const workOrderId of ids) {
          if (!known.has(workOrderId)) continue
          out.costLines += await withCostLock(admin, orgId, `visit:${workOrderId}:${weekEnding}`, async () => {
            const byDay = onJob.has(workOrderId) ? new Map<string, DayCost>() : await freshStopCost(`wo:${workOrderId}`, { column: 'work_order_id', id: workOrderId })
            return writeVisitLaborDays(admin, orgId, { workOrderId, weekEnding, byDay })
          })
        }
      }
    } catch (e) {
      costError ??= e
    }
  }
  if (hoursError) throw hoursError
  if (costError) throw costError
  return out
}

/**
 * People with clocked (paid-rule) time in a pay week but NO hourly pay rate: their clock hours never reach payroll (no rate →
 * saveHoursEntries refuses) and cost $0. Read-only, for the "Pay this week" warning and the Approve confirmation; pay math
 * is not touched. Hours = the payroll rule (paidTime, clipped to the week), the rate = the same lookup the feed uses.
 */
export async function loadClockedWithoutRate(admin: SupabaseClient, orgId: string, week: { fromIso: string; toIso: string; cutoffAt: string }): Promise<Array<{ userId: string; name: string; hours: number }>> {
  // Only for companies with the time clock on (a company without it reads no clock data at all).
  const stored = await readOrgFeatureSettings(admin, orgId)
  if (!resolveOrgFeatures(stored, stored.entitlements).timeTracking) return []
  const from = Date.parse(week.fromIso)
  const to = Date.parse(week.toIso)
  const db = orgDb(admin, orgId)
  const rows: Array<Record<string, unknown>> = []
  for (let f = 0; ; f += 1000) {
    const { data, error } = await db.from('time_entries').select(TIME_ENTRY_COLUMNS).not('user_id', 'is', null).is('removed_at', null)
      .gte('started_at', new Date(from - 86_400_000).toISOString()).lte('started_at', new Date(to).toISOString()).order('id').range(f, f + 999)
    if (error) {
      if (isTimeTrackingNotReadyError(error)) return []
      throw error
    }
    rows.push(...((data ?? []) as Array<Record<string, unknown>>))
    if ((data ?? []).length < 1000) break
  }
  if (rows.length === 0) return []
  const config = await loadClockConfig(admin, orgId)
  const byUser = new Map<string, TimeEntry[]>()
  for (const e of rows.map(entryFromRow).filter((x) => x.kind !== 'equipment' && x.userId)) byUser.set(e.userId!, [...(byUser.get(e.userId!) ?? []), e])
  const out: Array<{ userId: string; hours: number }> = []
  for (const [userId, entries] of Array.from(byUser.entries())) {
    const seconds = totalSeconds(clipIntervals(paidTime(entries, { timeZone: config.timeZone, dayFirst: config.settings.dayFirst }).paid, from, to))
    if (seconds <= 0) continue
    const a = await loadPlanForWeek(admin, userId, orgId, week.cutoffAt, { leftOrSaved: true, clock: { timeZone: config.payWeek.timeZone } })
    if (resolveHourlyRate({ hourlyRateOverride: a?.hourly_rate_override, compPlan: a?.comp_plans as never }) != null) continue
    out.push({ userId, hours: Math.round((seconds / 3600) * 100) / 100 })
  }
  if (out.length === 0) return []
  const names = await loadAnyNames(admin, orgId, out.map((o) => o.userId))
  return out.map((o) => ({ ...o, name: names.get(o.userId) ?? 'Someone' })).sort((a, b) => a.name.localeCompare(b.name))
}

export type LateTap = {
  id: string
  action: ClockTap['action']
  statedAt: string
  receivedAt: string
  crew: string | null
  people: string[]
  tappedBy: string | null
  /** Its pay week is already approved: it can't be applied there (dismiss it, or fix an open week by hand). Not in Pay this week's count. */
  weekApproved: boolean
  /** People on only one tap of a held pair ("Not on the clock-out: Sam"): applying the pair adds nobody for them. */
  note: string | null
}

const IN_ACTIONS: ReadonlyArray<ClockTap['action']> = ['clock_in', 'day_start']
const OUT_ACTIONS: ReadonlyArray<ClockTap['action']> = ['clock_out', 'day_end']

type PairCandidate = { id: string; sub_id: string | null; tap: ClockTap; stated_at: string }

/**
 * THE pairing rule for held taps (decideLateTap and the Time page list use it): a held clock-in / start day pairs with the
 * same crew's oldest waiting clock-out / end day stated after it that names any of the same people (a start day only with
 * an end day); a held out-tap pairs with the same crew's oldest waiting in-tap before it, by the same rule.
 */
export function heldPartner(row: PairCandidate, waiting: PairCandidate[]): PairCandidate | null {
  const sameCrew = (h: PairCandidate) => h.id !== row.id && (h.sub_id ?? null) === (row.sub_id ?? null) && h.tap.userIds.some((u) => row.tap.userIds.includes(u))
  const byTime = (a: PairCandidate, b: PairCandidate) => Date.parse(a.stated_at) - Date.parse(b.stated_at)
  if (IN_ACTIONS.includes(row.tap.action)) {
    const kindOk = (h: PairCandidate) => (row.tap.action === 'day_start' ? h.tap.action === 'day_end' : OUT_ACTIONS.includes(h.tap.action))
    return waiting.filter((h) => sameCrew(h) && kindOk(h) && Date.parse(h.stated_at) > Date.parse(row.stated_at)).sort(byTime)[0] ?? null
  }
  if (OUT_ACTIONS.includes(row.tap.action)) {
    const kindOk = (h: PairCandidate) => (row.tap.action === 'day_end' ? IN_ACTIONS.includes(h.tap.action) : h.tap.action === 'clock_in')
    return waiting.filter((h) => sameCrew(h) && kindOk(h) && Date.parse(h.stated_at) < Date.parse(row.stated_at)).sort(byTime)[0] ?? null
  }
  return null
}

async function loadWaitingHolds(admin: SupabaseClient, orgId: string): Promise<Array<PairCandidate & { received_at: string }> | null> {
  const { data, error } = await orgDb(admin, orgId).from('time_tap_holds').select('id, sub_id, tap, stated_at, received_at').eq('status', 'waiting').order('received_at', { ascending: true }).limit(200)
  if (error) {
    if (isMissingTable(error)) return null
    throw error
  }
  return (data ?? []) as Array<PairCandidate & { received_at: string }>
}

/**
 * Waiting holds whose pay week is still open. Each hold's week comes from its CORRECTED time (heldTapTime, as Apply uses)
 * through the company's own pay-week rule (clockWeekCutoff: company zone, its cutoff time, DST), never a UTC day: two
 * holds either side of a cutoff that falls inside one UTC day get their own weeks. Cached per cutoff for the call.
 */
async function holdsInOpenWeeks(admin: SupabaseClient, orgId: string, rows: Array<PairCandidate & { received_at?: string | null }>, now = new Date()): Promise<Set<string>> {
  const config = await loadClockConfig(admin, orgId)
  const byCutoff = new Map<number, boolean>()
  const open = new Set<string>()
  for (const r of rows) {
    const at = heldTapTime(r, config.settings.lateTapFlagMinutes, now) ?? new Date(r.stated_at)
    const cutoff = await clockWeekCutoff(admin, orgId, at, config.payWeek)
    if (!byCutoff.has(cutoff.getTime())) byCutoff.set(cutoff.getTime(), periodIsEditable(await findWeekNear(admin, orgId, cutoff, config.payWeek)))
    if (byCutoff.get(cutoff.getTime())) open.add(r.id)
  }
  return open
}

/** Crew link taps waiting for the office (past the backdating cap). Empty before migration 202612220400. */
export async function listLateTaps(admin: SupabaseClient, orgId: string): Promise<LateTap[]> {
  const all = await loadWaitingHolds(admin, orgId)
  if (!all || all.length === 0) return []
  const rows = all.slice(0, 100)
  const ids = Array.from(new Set(rows.flatMap((r) => [...(r.tap.userIds ?? []), ...(r.tap.tappedBy ? [r.tap.tappedBy] : [])])))
  const subIds = Array.from(new Set(rows.map((r) => r.sub_id).filter((x): x is string => !!x)))
  const [names, subs, openIds] = await Promise.all([
    loadAnyNames(admin, orgId, ids),
    subIds.length ? orgDb(admin, orgId).from('sub_contractors').select('id, company_name').in('id', subIds) : Promise.resolve({ data: [] }),
    holdsInOpenWeeks(admin, orgId, rows),
  ])
  const crewName = new Map(((subs.data ?? []) as Array<{ id: string; company_name: string | null }>).map((x) => [x.id, x.company_name ?? 'Crew']))
  const nameOf = (u: string) => names.get(u) ?? 'Someone'
  return rows.map((r) => {
    const partner = heldPartner(r, all)
    let note: string | null = null
    if (partner) {
      const missing = r.tap.userIds.filter((u) => !partner.tap.userIds.includes(u))
      if (missing.length) note = `Not on the ${IN_ACTIONS.includes(r.tap.action) ? 'clock-out' : 'clock-in'}: ${missing.map(nameOf).join(', ')}`
    }
    return {
      id: r.id,
      action: r.tap.action,
      statedAt: r.stated_at,
      receivedAt: r.received_at,
      crew: r.sub_id ? crewName.get(r.sub_id) ?? 'Crew' : null,
      people: (r.tap.userIds ?? []).map(nameOf),
      tappedBy: r.tap.tappedBy ? names.get(r.tap.tappedBy) ?? null : null,
      weekApproved: !openIds.has(r.id),
      note,
    }
  })
}

/** How many late crew taps wait for the office in weeks that can still be paid (Pay this week warns before Approve). */
export async function countLateTaps(admin: SupabaseClient, orgId: string): Promise<number> {
  const rows = await loadWaitingHolds(admin, orgId)
  if (!rows || rows.length === 0) return 0
  return (await holdsInOpenWeeks(admin, orgId, rows)).size
}

type HoldRow = { id: string; sub_id: string | null; tap: ClockTap; stated_at: string; received_at: string | null }

/**
 * When a held tap happened: the phone's time corrected by its clock error AT RECEIPT (never the office's later click).
 * The ONE reading for both the Time page's "week already approved" label and Apply.
 */
function heldTapTime(h: { tap: ClockTap; received_at?: string | null }, lateFlagMinutes: number, now: Date): Date | null {
  const received = h.received_at && Number.isFinite(Date.parse(h.received_at)) ? new Date(h.received_at) : now
  const t = resolveTapTime(h.tap, received, { lateFlagMinutes, officeApplied: true })
  return 'error' in t ? null : t.at
}
const LATE_NOTE = 'Late crew tap applied by the office — check this time'
const LATE_REASON = 'Late crew tap applied by the office'
const LATE_WEEK_APPROVED = 'Week already approved — dismiss this tap, or add the fix to an open week on the Time page.'

/**
 * The office's decision on a held late tap. Dismiss = never counted. Apply goes through the OFFICE writers (addTimeEntry /
 * editTimeEntry: week lock, overlap refusal, change log, feeds), never the live tap writer, so a held tap can never end or
 * move an entry that started after it (review fix: a held Friday clock-out applied Monday must not close Monday's clock):
 *  - a clock-in (or start day) is applied only with its clock-out (or end day): the crew's next held out-tap for the same
 *    people after it, oldest first, both claimed together → one closed entry per person. Alone it stays waiting
 *    ("needs its clock-out"): an open entry from days ago would only auto-close at 0 h.
 *  - a clock-out (or end day) alone sets the finish time of each named person's entry that STARTED BEFORE the tap and is
 *    still open or was stopped by the forgotten-clock rule; entries that started after the tap are never touched; nobody
 *    matching = refused, left waiting.
 *  - anything else (lunch, machines, finish answers) is added by hand on the Time page.
 * Times are instants (the phone's clock error judged at receipt); DST and the company zone only matter to the week checks
 * inside the office writers. Claimed with a conditional update first (two tabs never apply twice); a refusal puts it back.
 */
export async function decideLateTap(
  admin: SupabaseClient,
  orgId: string,
  holdId: string,
  decision: 'apply' | 'dismiss',
  actorUserId: string,
  now = new Date()
): Promise<{ ok: true; /** Said to the office (people whose entry for this pair was removed are not re-added). */ note?: string } | Fail> {
  const db = orgDb(admin, orgId)
  const claim = async (id: string, status: 'applied' | 'dismissed') => {
    const { data, error } = await db
      .from('time_tap_holds')
      .update({ status, decided_by: actorUserId, decided_at: now.toISOString() })
      .eq('id', id)
      .eq('status', 'waiting')
      .select('id, sub_id, tap, stated_at, received_at')
    if (error) return { error }
    return { row: ((data ?? []) as HoldRow[])[0] ?? null }
  }
  const putBack = async (id: string, note: string) => {
    await db.from('time_tap_holds').update({ status: 'waiting', decided_by: null, decided_at: null, decision_note: note.slice(0, 300) }).eq('id', id).eq('status', 'applied')
  }
  const first = await claim(holdId, decision === 'apply' ? 'applied' : 'dismissed')
  if ('error' in first) return { ok: false, status: isMissingTable(first.error) ? 503 : 500, error: 'Could not save that. Try again.' }
  const row = first.row
  if (!row) return { ok: false, status: 409, error: 'Someone already decided this tap.' }
  if (decision === 'dismiss') return { ok: true }

  const claimed: string[] = [row.id]
  const refuse = async (status: number, error: string): Promise<Fail> => {
    for (const id of claimed) await putBack(id, error)
    return { ok: false, status, error }
  }
  const config = await loadClockConfig(admin, orgId)
  const timeOf = (h: HoldRow): Date | null => heldTapTime(h, config.settings.lateTapFlagMinutes, now)
  const tap = row.tap
  try {
    if (IN_ACTIONS.includes(tap.action)) {
      const kind: TimeKind = tap.action === 'day_start' ? 'shift' : 'work'
      const waiting = (await loadWaitingHolds(admin, orgId)) ?? []
      const partnerRow = heldPartner(row, waiting)
      if (!partnerRow) return await refuse(409, 'This clock-in needs its clock-out. Apply them together when it comes in, or add the time on the Time page.')
      const partner = await claim(partnerRow.id, 'applied')
      if ('error' in partner || !partner.row) return await refuse(409, 'Someone is deciding the matching clock-out. Try again.')
      claimed.push(partner.row.id)
      const start = timeOf(row)
      const end = timeOf(partner.row)
      if (!start || !end || end <= start) return await refuse(409, 'The clock-out is before the clock-in. Add the time on the Time page.')
      const startIso = start.toISOString()
      const endIso = end.toISOString()
      const people = Array.from(new Set(tap.userIds.filter((u) => partner.row!.tap.userIds.includes(u))))
      // All or nothing: every person is checked before anyone is written. A person already done by an earlier try (an
      // entry exactly this pair made) is skipped, so a retry after a failure part-way finishes only the rest.
      if (!(await weekIsOpen(admin, orgId, [startIso, endIso]))) return await refuse(409, LATE_WEEK_APPROVED)
      const todo: string[] = []
      const removedBefore: string[] = []
      for (const userId of people) {
        // This person's own entry for this pair (an earlier try, marked with the clock-in's tap id, whatever the office has
        // since edited on it) is done, and is never counted as an overlap against itself.
        // A removed one (soft delete) was the office's decision: never re-created (the tap-once index would refuse it anyway); named back.
        const { data: mine } = await db.from('time_entries').select('id, removed_at').eq('user_id', userId).eq('kind', kind).eq('client_tap_id', tap.tapId).limit(5)
        const own = (mine ?? []) as Array<{ id: string; removed_at: string | null }>
        if (own.some((e) => !e.removed_at)) continue
        if (own.length > 0) {
          removedBefore.push(userId)
          continue
        }
        const overlap = await overlapRefusal(admin, orgId, { userId, kind, startedAt: startIso, endedAt: endIso, timeZone: config.timeZone })
        if (overlap) return await refuse(409, `${(await loadAnyNames(admin, orgId, [userId])).get(userId) ?? 'Someone'}: ${overlap}`)
        todo.push(userId)
      }
      for (const userId of todo) {
        const r = await addTimeEntry(admin, orgId, actorUserId, { userId, kind, startedAt: startIso, endedAt: endIso, workOrderId: kind === 'work' ? tap.workOrderId ?? null : null, jobId: kind === 'work' ? tap.jobId ?? null : null, needsReview: true, reviewNote: LATE_NOTE, clientTapId: tap.tapId }, LATE_REASON)
        if (!r.ok) return await refuse(r.status === 500 ? 500 : 409, `${r.error} (people already added stay added; Apply again finishes the rest)`)
      }
      if (removedBefore.length) {
        const names = await loadAnyNames(admin, orgId, removedBefore)
        return { ok: true, note: `Not added again (removed on the Time page): ${removedBefore.map((u) => names.get(u) ?? 'Someone').join(', ')}` }
      }
      return { ok: true }
    }
    if (OUT_ACTIONS.includes(tap.action)) {
      // Its clock-in is held too: apply them as a pair, starting from the oldest clock-in (which takes this out-tap as its partner).
      const heldIn = heldPartner(row, (await loadWaitingHolds(admin, orgId)) ?? [])
      if (heldIn) {
        await db.from('time_tap_holds').update({ status: 'waiting', decided_by: null, decided_at: null }).eq('id', row.id).eq('status', 'applied')
        claimed.length = 0
        return await decideLateTap(admin, orgId, heldIn.id, 'apply', actorUserId, now)
      }
      const at = timeOf(row)
      if (!at) return await refuse(409, 'That time can’t be read. Add it on the Time page.')
      const atIso = at.toISOString()
      const kinds: TimeKind[] = tap.action === 'day_end' ? ['work', 'shift'] : ['work']
      if (!(await weekIsOpen(admin, orgId, [atIso]))) return await refuse(409, LATE_WEEK_APPROVED)
      // Plan first (all or nothing): each person's entry that started BEFORE the tap and is open or was stopped by the
      // forgotten-clock rule; one this tap already finished (an earlier try) counts as done and is skipped.
      const plan: TimeEntry[] = []
      let already = 0
      for (const userId of tap.userIds) {
        for (const kind of kinds) {
          const { data } = await db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('user_id', userId).eq('kind', kind).is('removed_at', null).lt('started_at', atIso).order('started_at', { ascending: false }).limit(1)
          const e = ((data ?? []) as Array<Record<string, unknown>>).map(entryFromRow)[0]
          if (!e) continue
          if (e.endedAt != null && Date.parse(e.endedAt) === at.getTime() && e.reviewNote === LATE_NOTE) {
            already++
            continue
          }
          const stoppedBySystem = e.endedAt != null && e.endSource === 'auto_closed' && Date.parse(e.endedAt) <= at.getTime()
          if (e.endedAt != null && !stoppedBySystem) continue
          const overlap = await overlapRefusal(admin, orgId, { userId, kind, startedAt: e.startedAt, endedAt: atIso, excludeId: e.id, timeZone: config.timeZone })
          if (overlap) return await refuse(409, `${(await loadAnyNames(admin, orgId, [userId])).get(userId) ?? 'Someone'}: ${overlap}`)
          plan.push(e)
        }
      }
      if (plan.length === 0 && already === 0) return await refuse(409, 'Nobody named was on the clock before that time. Add it on the Time page.')
      for (const e of plan) {
        const r = await editTimeEntry(admin, orgId, actorUserId, e.id, { endedAt: atIso, needsReview: true, reviewNote: LATE_NOTE }, LATE_REASON)
        if (!r.ok) return await refuse(r.status === 500 ? 500 : 409, `${r.error} (people already fixed stay fixed; Apply again finishes the rest)`)
      }
      return { ok: true }
    }
    return await refuse(409, 'Add this one by hand on the Time page.')
  } catch (e) {
    for (const id of claimed) await putBack(id, 'Apply failed')
    throw e
  }
}

/**
 * How many clock entries in a pay week are flagged "check this time" (needs_review: a tap that came in late, a phone clock
 * that was off, a forgotten clock, a late tap for an approved week). Shown on Pay this week before Approve; the Time page
 * lists them. 0 for a company without the time clock.
 */
export async function countClockNeedsLook(admin: SupabaseClient, orgId: string, week: { fromIso: string; toIso: string }): Promise<number> {
  const stored = await readOrgFeatureSettings(admin, orgId)
  if (!resolveOrgFeatures(stored, stored.entitlements).timeTracking) return 0
  const { count, error } = await orgDb(admin, orgId)
    .from('time_entries')
    .select('id', { count: 'exact', head: true })
    .eq('needs_review', true)
    .is('removed_at', null)
    .gte('started_at', week.fromIso)
    .lte('started_at', week.toIso)
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return 0
    throw error
  }
  return count ?? 0
}

export type ClockHoursResync = { ok: true; people: number } | { ok: false; people: string[]; error: string }

/**
 * Before a pay week is approved: bring the clock people's payroll hours up to date for that week (the hours step of
 * syncTimeFeeds, no labor cost). Every tap / edit already does this, but a recompute that failed there (a held lease, a
 * timeout) is only logged by its caller, so without this an approval could pay a week short with nobody knowing.
 * People = anyone with clock-fed hours on the week (whatever the switch says now) and, with the clock on, anyone with time
 * entries in the week (removed ones too: a removal lowers hours). Both reads are paged. Clock off and no clock-fed hours:
 * time_entries is never read and nothing is written.
 */
export async function resyncPayWeekClockHours(admin: SupabaseClient, orgId: string, week: { periodId: string; cutoffAt: string; actorUserId: string }): Promise<ClockHoursResync> {
  // Strict read: a failed settings read throws (approval stops), never "clock off" by default (that would skip this guard).
  const stored = await readOrgFeatureSettings(admin, orgId)
  const clockOn = resolveOrgFeatures(stored, stored.entitlements).timeTracking
  const db = orgDb(admin, orgId)
  /** Every row of a read, page by page (PostgREST stops at 1,000 rows per request without saying so). */
  const allUserIds = async (page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>) => {
    const ids = new Set<string>()
    for (let from = 0; ; from += 1000) {
      const { data, error } = await page(from, from + 999)
      if (error) return { ids, error }
      const rows = (data ?? []) as Array<{ user_id: string | null }>
      for (const r of rows) if (r.user_id) ids.add(r.user_id)
      if (rows.length < 1000) return { ids, error: null }
    }
  }
  // People whose hours the clock already fed into this week: re-synced even if the switch was turned off since (their hours
  // came from the clock; a removal or a late tap still has to reach them).
  const fed = await allUserIds((f, t) => db.from('payroll_rep_hours').select('user_id').eq('payroll_period_id', week.periodId).eq('hours_source', 'clock').order('user_id').range(f, t))
  if (fed.error && !isMissingColumn(fed.error, 'hours_source')) throw fed.error
  const people = new Set(fed.ids)
  if (clockOn) {
    // With the clock on, also everyone with time entries in the week (removed ones too: a removal lowers hours).
    const config = await loadClockConfig(admin, orgId)
    const cutoff = new Date(week.cutoffAt)
    const prev = await clockWeekPrevCutoff(admin, orgId, cutoff, config.payWeek)
    const clocked = await allUserIds((f, t) =>
      db.from('time_entries').select('user_id').not('user_id', 'is', null).gte('started_at', new Date(prev.getTime() - 86_400_000).toISOString()).lte('started_at', cutoff.toISOString()).order('id').range(f, t)
    )
    if (clocked.error) {
      if (!isTimeTrackingNotReadyError(clocked.error)) throw clocked.error
    } else for (const id of Array.from(clocked.ids)) people.add(id)
  }
  const userIds = Array.from(people)
  if (userIds.length === 0) return { ok: true, people: 0 }
  const cutoff = new Date(week.cutoffAt)
  let res: FeedResult | null = null
  let failed: unknown = null
  try {
    res = await syncTimeFeeds(admin, orgId, { userIds, instants: [new Date(cutoff.getTime() - 60_000).toISOString()], jobIds: [], workOrderIds: [], actorUserId: week.actorUserId, hoursOnly: true })
  } catch (e) {
    failed = e
  }
  // A person with clocked hours and NO pay rate (saveHoursEntries 400) is not "out of date": re-syncing can't change that, and
  // payroll already pays them nothing for those hours (unchanged rule; see the report's no-pay-rate hours).
  const skippedIds = new Set(((res?.skipped ?? []) as FeedResult['skipped']).filter((s) => s.status !== 400).map((s) => s.userId).filter((x): x is string => !!x))
  if (!failed && skippedIds.size === 0) return { ok: true, people: userIds.length }
  // Name who could not be brought up to date (the sync notes each failed person; a failure before any person = everyone).
  const ids = skippedIds.size ? Array.from(skippedIds) : userIds
  const names = await loadAnyNames(admin, orgId, ids)
  return { ok: false, people: ids.map((id) => names.get(id) ?? 'someone'), error: failed instanceof Error ? failed.message : failed ? String(failed) : 'hours not saved' }
}

/** Longest run of approved weeks in a row the feed looks across (a late end older than that is the office's to fix). */
const APPROVED_RUN_MAX = 12
type WeekRow = { id?: string; cutoff_at: string; status?: unknown; lock_claimed_at?: string | null; locked_at?: string | null; approval_claimed_at?: string | null; created_at?: string | null }

/** The non-cancelled stored weeks closing in [fromMs, toMs], with their stored approval time, in ONE read (older databases: no approval_claimed_at column). */
async function loadWeekRows(admin: SupabaseClient, orgId: string, fromMs: number, toMs: number): Promise<WeekRow[]> {
  const q = (cols: string) =>
    admin
      .from('payroll_periods')
      .select(cols)
      .eq('org_id', orgId)
      .neq('status', 'cancelled')
      .gte('cutoff_at', new Date(fromMs).toISOString())
      .lte('cutoff_at', new Date(toMs).toISOString())
      .order('created_at', { ascending: true })
  let { data, error } = await q(`${PERIOD_COLS}, approval_claimed_at`)
  if (error) ({ data, error } = await q(PERIOD_COLS))
  if (error) throw error
  return (data ?? []) as unknown as WeekRow[]
}

/** In-memory `findWeekNear`: the stored week closing on the target's calendar date (earliest created first). */
function weekNearIn(rows: WeekRow[], target: Date, pw: Pick<PayWeekSchedule, 'timeZone'>): WeekRow | null {
  return rows.find((r) => Math.abs(Date.parse(r.cutoff_at) - target.getTime()) <= 36 * 3_600_000 && sameWeekEnding(r.cutoff_at, target, pw)) ?? null
}

/** In-memory `clockWeekPrevCutoff`: the stored week before it when 1-13 days back, else one schedule week back. */
function prevCutoffIn(rows: WeekRow[], cutoff: Date, pw: PayWeekSchedule): Date {
  let prev: string | null = null
  for (const r of rows) if (Date.parse(r.cutoff_at) < cutoff.getTime() && (!prev || Date.parse(r.cutoff_at) > Date.parse(prev))) prev = r.cutoff_at
  if (prev) {
    const gap = daysBetweenYmd(cutoffYmd(prev, pw), cutoffYmd(cutoff, pw))
    if (gap >= 1 && gap <= 13) return new Date(prev)
  }
  return addWeeks(cutoff, -1, pw)
}

/**
 * The run of approved weeks ending right before `cutoff` (newest first; stops at the first open week or after APPROVED_RUN_MAX):
 * each with its days and when its approval began. Two reads in total however long the run is.
 */
async function loadApprovedRun(admin: SupabaseClient, orgId: string, cutoff: Date, pw: PayWeekSchedule): Promise<Array<{ from: number; to: number; at: number }>> {
  const rows = await loadWeekRows(admin, orgId, cutoff.getTime() - (APPROVED_RUN_MAX + 3) * 7 * 86_400_000, cutoff.getTime())
  const run: Array<{ from: number; to: number; at: number }> = []
  let at = cutoff
  for (let i = 0; i < APPROVED_RUN_MAX; i++) {
    const pc = prevCutoffIn(rows, at, pw)
    const pp = weekNearIn(rows, pc, pw)
    if (!pp || periodIsEditable(pp)) break
    const claimedAt = Date.parse((pp.approval_claimed_at ?? pp.lock_claimed_at ?? pp.locked_at ?? '') as string)
    if (!Number.isFinite(claimedAt)) break
    run.push({ from: prevCutoffIn(rows, pc, pw).getTime() + 1, to: pc.getTime() + 1, at: claimedAt })
    at = pc
  }
  return run
}

/**
 * Run `fn` holding this person's feed lease (SQL `time_feed_try_lock`, migration 202611110070). Waits up to ~6 s for
 * another recompute; a lease expires on its own (30 s) if a worker dies. Without the function (migration not applied),
 * runs unlocked.
 */
const FEED_LEASE_SECONDS = 20
const FEED_LOCK_TRIES = 74

async function withFeedLock<T>(admin: SupabaseClient, orgId: string, userId: string, fn: () => Promise<T>): Promise<T> {
  const token = newLockToken()
  let held = false
  // The wait (74 × 300 ms ≈ 22 s) outlasts the lease (20 s): a holder that died can never make a recompute give up. A live
  // holder needs ~10 short queries (normally well under a second); see time-clock.md for the worst case.
  for (let i = 0; i < FEED_LOCK_TRIES; i++) {
    const { data, error } = await admin.rpc('time_feed_try_lock', { p_org: orgId, p_user: userId, p_token: token, p_seconds: FEED_LEASE_SECONDS })
    if (error) {
      if (isMissingFunctionNamed(error, 'time_feed_try_lock')) break // not applied yet
      throw error
    }
    // Only `true` is held. The SQL answers NULL (not false) while someone else holds it (ON CONFLICT … WHERE skips the row,
    // RETURNING INTO leaves NULL), so false and null both mean: wait and try again.
    if (data === true) {
      held = true
      break
    }
    if (i === FEED_LOCK_TRIES - 1) throw new Error('Payroll hours are being updated for this person — try again')
    await new Promise((r) => setTimeout(r, 300))
  }
  try {
    return await fn()
  } finally {
    if (held) await admin.rpc('time_feed_unlock', { p_org: orgId, p_user: userId, p_token: token })
  }
}

/**
 * Run `fn` holding the cost lease of one job or visit and pay week (SQL `time_cost_try_lock`, migration 202612050110): the
 * cost is recomputed and written by one sync at a time. Waits for another holder ~4 s, then goes ahead rather than skip the
 * recompute (it reads everything fresh; a dead worker's 15 s lease expires on its own). Without the function (migration not
 * applied): unlocked. The SQL returns false (never NULL) while someone else holds it.
 */
async function withCostLock<T>(admin: SupabaseClient, orgId: string, key: string, fn: () => Promise<T>): Promise<T> {
  const token = newLockToken()
  let held = false
  // Up to ~4 s: a holder recomputes one stop in well under a second, and a clock tap must never run into its time limit.
  for (let i = 0; i < COST_LOCK_TRIES; i++) {
    const { data, error } = await admin.rpc('time_cost_try_lock', { p_org: orgId, p_key: key, p_token: token, p_seconds: 15 })
    if (error) {
      if (isMissingFunctionNamed(error, 'time_cost_try_lock')) break // not applied yet
      throw error
    }
    // Only `true` is held; false (or a NULL from any older copy of the function) = someone else has it.
    if (data === true) {
      held = true
      break
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  try {
    return await fn()
  } finally {
    if (held) await admin.rpc('time_cost_unlock', { p_org: orgId, p_key: key, p_token: token })
  }
}
const COST_LOCK_TRIES = 16

function newLockToken(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c?.randomUUID) return c.randomUUID()
  const b = new Uint8Array(16)
  c!.getRandomValues(b)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

async function loadPersonEntries(admin: SupabaseClient, orgId: string, userId: string, fromMs: number, toMs: number): Promise<TimeEntry[]> {
  const { data, error } = await orgDb(admin, orgId)
    .from('time_entries')
    .select(TIME_ENTRY_COLUMNS)
    .eq('user_id', userId)
    .is('removed_at', null)
    .gte('started_at', new Date(fromMs).toISOString())
    .lte('started_at', new Date(toMs).toISOString())
  if (error) throw error
  return ((data ?? []) as Array<Record<string, unknown>>).map(entryFromRow).filter((e) => e.kind !== 'equipment')
}

/** One work day's labor on a job or visit (amount unrounded until written). */
type DayCost = { amount: number; seconds: number; allocatedSeconds: number; unpricedSeconds: number }

/**
 * Daily labor rows need migration 202612050110 (visit_labor_costs + the job line key with the day). Without it the feed keeps
 * the old shape exactly: one job line per pay week, visits skipped. Probed on every sync (one tiny read), never cached.
 */
async function laborByDayReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('visit_labor_costs').select('id').limit(1)
  if (!error) return true
  if (isMissingTable(error) || /visit_labor_costs/.test(String(error.message ?? '')) && /does not exist|could not find/i.test(String(error.message ?? ''))) return false
  throw error
}

/**
 * The time-clock lines of one job for one pay week: one per work day (dated that day), or ONE dated the week ending before the
 * migration. Updated, (re)created, or taken off when the day has no time left; a line from before the daily change (dated the
 * week ending, covering the whole week) is replaced by the day lines on the first re-sync of its week. Returns lines changed.
 */
async function writeJobLaborDays(
  admin: SupabaseClient,
  orgId: string,
  l: { jobId: string; weekEnding: string; daily: boolean; byDay: Map<string, DayCost>; actorUserId: string | null }
): Promise<number> {
  const db = orgDb(admin, orgId)
  const { data: job } = await db.from('production_jobs').select('id').eq('id', l.jobId).maybeSingle()
  if (!job) return 0
  type LineRow = { id: string; amount: number; deleted_at: string | null; description: string; approved: boolean | null; incurred_on: string | null }
  const readLines = async (): Promise<LineRow[] | null> => {
    const { data, error } = await db.from('job_cost_lines').select('id, amount, deleted_at, description, approved, incurred_on').eq('job_id', l.jobId).eq('time_week_ending', l.weekEnding)
    if (error) {
      if (isTimeTrackingNotReadyError(error)) return null
      throw error
    }
    return (data ?? []) as LineRow[]
  }
  const lines = await readLines()
  if (!lines) return 0
  // A labor line typed by hand for the same job and pay week is very likely the same work twice: say so on the line.
  const weekStart = addDaysYmd(l.weekEnding, -6)
  const { data: typed } = await db
    .from('job_cost_lines')
    .select('id, source')
    .eq('job_id', l.jobId)
    .eq('cost_type', 'labor')
    .eq('status', 'active')
    .is('deleted_at', null)
    .is('time_week_ending', null)
    .gte('incurred_on', weekStart)
    .lte('incurred_on', l.weekEnding)
  const typedTwice = ((typed ?? []) as Array<{ source: string | null }>).some((r) => r.source !== 'dealer_fee_sync')
  const now = () => new Date().toISOString()
  let changed = 0
  // A line from before the daily change holds the WHOLE week: take it off FIRST, so a failure part-way through the day lines
  // below can leave the week short until the next sync, never counted twice (week line + day lines both live). It is
  // revived below as its own day's line when that day has time.
  if (l.daily) {
    for (const row of lines) {
      if (row.deleted_at || !row.description?.startsWith(PRE_DAILY_CLOCK_LINE_PREFIX)) continue
      const at = now()
      const { error } = await db.from('job_cost_lines').update({ deleted_at: at, deleted_by: l.actorUserId, status: 'archived', updated_at: at }).eq('id', row.id).is('deleted_at', null)
      if (error) throw error
      row.deleted_at = at
      changed++
    }
  }
  // Before the migration the week has ONE line whatever its date; after it, a line is the day it is dated.
  const lineFor = (day: string) => (l.daily ? lines.find((r) => r.incurred_on === day) : lines[0]) ?? null
  const kept = new Set<string>()
  for (const [day, c] of Array.from(l.byDay.entries()).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const amount = Math.round(c.amount * 100) / 100
    // Measured = this job's own stop taps; allocated = its share of day-clock time no stop covers (drive, load, fuel, dump).
    const split = c.allocatedSeconds > 0 ? `${formatDuration(c.seconds)}: ${formatDuration(c.seconds - c.allocatedSeconds)} measured + ${formatDuration(c.allocatedSeconds)} allocated from the day clock` : formatDuration(c.seconds)
    const description = l.daily
      ? `Crew time — ${day} (${split})${c.unpricedSeconds ? `; ${formatDuration(c.unpricedSeconds)} not costed: no pay rate` : ''}${typedTwice ? `; CHECK: a typed labor line is also on this pay week — remove it if it is the same work` : ''}`
      : `${PRE_DAILY_CLOCK_LINE_PREFIX}${l.weekEnding} (${split})${c.unpricedSeconds ? `; ${formatDuration(c.unpricedSeconds)} not counted: no pay rate` : ''}${typedTwice ? `; CHECK: a typed labor line is also on this week — remove it if it is the same work` : ''}`
    // A day with only no-rate time stays as a $0 line so the hours are never silently dropped (daily only: the column is new).
    const live = amount > 0 || c.seconds > 0 || (l.daily && c.unpricedSeconds > 0)
    if (!live) continue
    const row = lineFor(day)
    const extra = l.daily ? { time_unpriced_seconds: c.unpricedSeconds, incurred_on: day } : {}
    if (row) {
      kept.add(row.id)
      if (Number(row.amount) === amount && row.description === description && !row.deleted_at && (!l.daily || row.incurred_on === day)) continue
      const patch: Record<string, unknown> = { amount, description, deleted_at: null, deleted_by: null, status: 'active', updated_at: now(), ...extra }
      // An approval refers to the number on screen (same rule as the cost-lines PATCH): a new amount goes back for review.
      if (row.approved && Number(row.amount) !== amount) Object.assign(patch, { approved: false, approved_by: null, approved_at: null })
      const { error } = await db.from('job_cost_lines').update(patch).eq('id', row.id)
      if (error) throw error
      changed++
      continue
    }
    const { error } = await db.from('job_cost_lines').insert({
      job_id: l.jobId,
      description,
      amount,
      cost_type: 'labor',
      source: 'time_entries',
      time_week_ending: l.weekEnding,
      incurred_on: l.daily ? day : l.weekEnding,
      status: 'active',
      created_by: l.actorUserId,
      ...(l.daily ? { time_unpriced_seconds: c.unpricedSeconds } : {}),
      ...NEW_COST_LINE_PAYROLL_FLAGS,
    })
    if (error) {
      if (isTimeTrackingNotReadyError(error) || error.code === '22P02') return changed // enum value / column not there yet
      if (error.code !== '23505') throw error
      // Raced another writer for the same job and day: update theirs (one retry, never a loop).
      const again = (await readLines()) ?? []
      const theirs = l.daily ? again.find((r) => r.incurred_on === day) : again[0]
      if (!theirs) throw error
      kept.add(theirs.id)
      const { error: upErr } = await db.from('job_cost_lines').update({ amount, description, deleted_at: null, deleted_by: null, status: 'active', updated_at: now(), ...extra }).eq('id', theirs.id)
      if (upErr) throw upErr
    }
    changed++
  }
  // Days of this week that no longer have time (and a pre-daily week line not reused as a day): take them off.
  for (const row of lines) {
    if (kept.has(row.id) || row.deleted_at) continue
    const { error } = await db.from('job_cost_lines').update({ deleted_at: now(), deleted_by: l.actorUserId, status: 'archived', updated_at: now() }).eq('id', row.id)
    if (error) throw error
    changed++
  }
  return changed
}

/**
 * The time-clock cost of one visit with no job for one pay week: one visit_labor_costs row per work day (service role only;
 * read by Reports → Profit by division). Idempotent: rows are keyed (org, visit, pay week, day) and rewritten from the clock;
 * a day with no time left is removed. Returns rows changed.
 */
async function writeVisitLaborDays(admin: SupabaseClient, orgId: string, v: { workOrderId: string; weekEnding: string; byDay: Map<string, DayCost> }): Promise<number> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('visit_labor_costs').select('id, work_date, amount, seconds, allocated_seconds, unpriced_seconds').eq('work_order_id', v.workOrderId).eq('week_ending', v.weekEnding)
  if (error) {
    if (isMissingTable(error)) return 0
    throw error
  }
  const existing = (data ?? []) as Array<{ id: string; work_date: string; amount: number; seconds: number; allocated_seconds: number; unpriced_seconds: number }>
  let changed = 0
  for (const [day, c] of Array.from(v.byDay.entries())) {
    const amount = Math.round(c.amount * 100) / 100
    if (!(amount > 0 || c.seconds > 0 || c.unpricedSeconds > 0)) continue
    const row = existing.find((r) => r.work_date === day)
    if (row && Number(row.amount) === amount && Number(row.seconds) === c.seconds && Number(row.allocated_seconds) === c.allocatedSeconds && Number(row.unpriced_seconds) === c.unpricedSeconds) continue
    const { error: upErr } = await db.from('visit_labor_costs').upsert(
      { work_order_id: v.workOrderId, week_ending: v.weekEnding, work_date: day, amount, seconds: c.seconds, allocated_seconds: c.allocatedSeconds, unpriced_seconds: c.unpricedSeconds, updated_at: new Date().toISOString() },
      { onConflict: 'org_id,work_order_id,week_ending,work_date' }
    )
    if (upErr) throw upErr
    changed++
  }
  for (const row of existing) {
    const c = v.byDay.get(row.work_date)
    if (c && (c.amount > 0 || c.seconds > 0 || c.unpricedSeconds > 0)) continue
    const { error: delErr } = await db.from('visit_labor_costs').delete().eq('id', row.id)
    if (delErr) throw delErr
    changed++
  }
  return changed
}

/** Description prefix of a clock line written before the daily change (one line per job and pay week). */
export const PRE_DAILY_CLOCK_LINE_PREFIX = 'Crew time — week ending '

/**
 * Data fix (scripts/clock-labor-daily-resync.ts, with release_backups.clock_labor_daily for the before / after values and the
 * undo): the clock lines still in the old weekly shape, by pay week. With `apply`, each week is re-costed by the ONE writer
 * (syncTimeFeeds with no people: payroll hours are not touched), which replaces the weekly line with day lines. Refuses to
 * apply before migration 202612050110 (the old key allows only one line per week).
 */
export async function resyncPreDailyClockLines(admin: SupabaseClient, orgId: string, opts: { apply: boolean }): Promise<{ weeks: Array<{ weekEnding: string; jobIds: string[] }>; costLines: number }> {
  const { data, error } = await orgDb(admin, orgId)
    .from('job_cost_lines')
    .select('job_id, time_week_ending')
    .eq('source', 'time_entries')
    .is('deleted_at', null)
    .like('description', `${PRE_DAILY_CLOCK_LINE_PREFIX}%`)
  if (error) throw error
  const byWeek = new Map<string, Set<string>>()
  for (const r of (data ?? []) as Array<{ job_id: string; time_week_ending: string | null }>) {
    if (!r.time_week_ending) continue
    byWeek.set(r.time_week_ending, (byWeek.get(r.time_week_ending) ?? new Set()).add(r.job_id))
  }
  const weeks = Array.from(byWeek.entries()).sort(([a], [b]) => (a < b ? -1 : 1)).map(([weekEnding, ids]) => ({ weekEnding, jobIds: Array.from(ids) }))
  let costLines = 0
  if (!opts.apply || weeks.length === 0) return { weeks, costLines }
  if (!(await laborByDayReady(admin, orgId))) throw new Error('Apply migration 202612050110 first: before it a job keeps one clock line per week.')
  const { payWeek } = await loadClockConfig(admin, orgId)
  for (const w of weeks) {
    // An instant one minute before the week's own cutoff: always inside that pay week.
    const inside = new Date(cutoffInstantForYmd(w.weekEnding, payWeek).getTime() - 60_000)
    const res = await syncTimeFeeds(admin, orgId, { userIds: [], instants: [inside.toISOString()], jobIds: w.jobIds, actorUserId: null })
    costLines += res.costLines
  }
  return { weeks, costLines }
}

// ---------------------------------------------------------------------------------------------------------------------
// Today + morning email
// ---------------------------------------------------------------------------------------------------------------------

/** People with a work / shift clock still running right now (the end-of-day nudge). Read-only: it never stops anyone's clock. Empty when the clock tables are not there yet. */
export async function loadClockedInUserIds(admin: SupabaseClient, orgId: string): Promise<string[]> {
  return Array.from((await loadOpenClocks(admin, orgId, { kinds: ['work', 'shift'] })).userIds)
}

/**
 * Clocks still running right now: the people and the crews they were tapped in for. `kinds` picks the entry kinds (job work =
 * `work`); `startedSince` keeps only clocks started at or after that instant (Fleet: "today" from the company's midnight, so a
 * forgotten clock from yesterday never says a truck is out). Read-only. Empty when the clock tables are not there yet.
 */
export async function loadOpenClocks(admin: SupabaseClient, orgId: string, opts: { kinds: TimeKind[]; startedSince?: string }): Promise<{ userIds: Set<string>; subIds: Set<string>; userStarts: Map<string, string>; subStarts: Map<string, string> }> {
  let q = orgDb(admin, orgId).from('time_entries').select('user_id, sub_id, started_at').in('kind', opts.kinds).is('ended_at', null).is('removed_at', null)
  if (opts.startedSince) q = q.gte('started_at', opts.startedSince)
  const { data, error } = await q.limit(1000)
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return { userIds: new Set(), subIds: new Set(), userStarts: new Map(), subStarts: new Map() }
    throw error
  }
  const rows = (data ?? []) as Array<{ user_id: string | null; sub_id: string | null; started_at: string | null }>
  // The earliest running start per person / crew ("clocked in for 30 minutes").
  const earliest = (m: Map<string, string>, k: string | null, at: string | null) => {
    if (!k || !at) return
    const cur = m.get(k)
    if (!cur || Date.parse(at) < Date.parse(cur)) m.set(k, at)
  }
  const userStarts = new Map<string, string>()
  const subStarts = new Map<string, string>()
  for (const r of rows) {
    earliest(userStarts, r.user_id, r.started_at)
    earliest(subStarts, r.sub_id, r.started_at)
  }
  return { userIds: new Set(rows.map((r) => r.user_id).filter((x): x is string => !!x)), subIds: new Set(rows.map((r) => r.sub_id).filter((x): x is string => !!x)), userStarts, subStarts }
}

/**
 * "N shifts need a finish time": clocks the system stopped (forgot to clock out) in the last 14 days that nobody has
 * answered yet. Loud on purpose — such a shift may be paying 0 h. Email-safe: person + day only.
 */
export async function loadOpenShiftsQueue(admin: SupabaseClient, orgId: string, now = new Date()): Promise<TodayQueue | null> {
  const { data, error } = await orgDb(admin, orgId)
    .from('time_entries')
    .select('id, user_id, started_at, ended_at, review_note')
    .in('kind', ['work', 'shift'])
    .eq('end_source', 'auto_closed')
    .eq('needs_review', true)
    .is('removed_at', null)
    .gte('started_at', new Date(now.getTime() - 14 * 86_400_000).toISOString())
    .order('started_at', { ascending: true })
    .limit(200)
  if (error) {
    if (isTimeTrackingNotReadyError(error)) return null
    throw error
  }
  const rows = (data ?? []) as Array<{ id: string; user_id: string; started_at: string; ended_at: string; review_note: string | null }>
  if (rows.length === 0) return null
  const { timeZone } = await loadClockConfig(admin, orgId)
  const names = await loadAnyNames(admin, orgId, rows.map((r) => r.user_id))
  const day = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(iso))
  return {
    id: 'open-shifts',
    title: `${rows.length} shift${rows.length === 1 ? '' : 's'} need${rows.length === 1 ? 's' : ''} a finish time`,
    count: rows.length,
    empty: 'Every shift has a finish time.',
    items: rows.slice(0, listCap(10)).map((r) => {
      const zero = r.ended_at === r.started_at || (r.review_note ?? '').includes('pays 0 h')
      const note = `${day(r.started_at)} · ${zero ? 'paying 0 h until fixed' : 'stopped at the last tap'}`
      const who = names.get(r.user_id) ?? 'Someone'
      return { id: r.id, title: who, detail: note, href: '/admin/time', ref: who, note, day: new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(r.started_at)) }
    }),
  }
}
