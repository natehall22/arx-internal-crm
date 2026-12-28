/**
 * Team status — who's where (2026-12-22). Server only, read-only (opening it never stops anyone's clock or writes anything).
 * Signals: running time-clock entries (lib/time-tracking-db.ts), appointments happening now (scheduled_appointments), doors in
 * the last 15 minutes (canvass_knocks, bulk CSV imports excluded), and `users.last_seen_at` (the heartbeat; migration
 * 202612220010, applied; where the column is missing, "Online" / "Active" are not drawn and status comes from the other signals).
 * Hours this week = the pay week's paid time (`paidTime`, the one pay rule), read without auto-closing anything.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { canAccessJobBoardFromPermissionNames, getRoleDisplayName } from '@/lib/permissions'
import type { UserRole } from '@/lib/types/database'
import { isSuperAdmin } from '@/lib/super-admin'
import { readTodaySettings } from '@/lib/today-cards'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { PAY_NOT_A_DOOR_SOURCES } from '@/lib/door-counts'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { financialsSwitchedOff } from '@/lib/financials-access'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { ACTIVE_WITHIN_MS, HEARTBEAT_MIN_INTERVAL_MS, heartbeatDue, hoursLabel, isOnlineNow, mayViewTeamStatus, sortTeam, teamStatusFor, type TeamSignals, type TeamStatus } from '@/lib/team-status'
import { clipIntervals, entryFromRow, entryStops, paidTime, totalSeconds, TIME_ENTRY_COLUMNS, type TimeEntry } from '@/lib/time-tracking'
import { clockWeekCutoff, clockWeekPrevCutoff, isTimeTrackingNotReadyError, loadClockConfig, loadWhereLabels } from '@/lib/time-tracking-db'

/** `hours` = this pay week's paid time; null = this viewer may not see hours (payroll admins with money on only, like /admin/time). */
export type TeamPerson = { userId: string; name: string; role: string; status: TeamStatus; hours: string | null }
export type TeamStatusLoad = { people: TeamPerson[]; heartbeatReady: boolean; clockReady: boolean; timeZone: string; /** Appointments or doors could not be read. */ incomplete?: boolean }

type UserRow = { id: string; full_name: string | null; role: string | null; last_seen_at?: string | null }

/** Active people of the company, with last_seen_at when the column exists. */
async function loadPeople(admin: SupabaseClient, orgId: string): Promise<{ rows: UserRow[]; heartbeatReady: boolean }> {
  const db = orgDb(admin, orgId)
  const withSeen = await db.from('users').select('id, full_name, role, last_seen_at').eq('active', true).order('full_name').limit(1000)
  if (!withSeen.error) return { rows: (withSeen.data ?? []) as UserRow[], heartbeatReady: true }
  if (!isMissingColumn(withSeen.error, 'last_seen_at')) throw withSeen.error
  const plain = await db.from('users').select('id, full_name, role').eq('active', true).order('full_name').limit(1000)
  if (plain.error) throw plain.error
  return { rows: (plain.data ?? []) as UserRow[], heartbeatReady: false }
}

/** `hideWhere`: a viewer limited to some work categories sees no job / visit names (they are not split by category). */
export async function loadTeamStatus(admin: SupabaseClient, orgId: string, now = new Date(), opts: { hideWhere?: boolean; /** Hours this week (canSeeTeamHours). */ withHours?: boolean; /** false = no time clock (teamStatusFor). */ timeClock?: boolean } = {}): Promise<TeamStatusLoad> {
  const db = orgDb(admin, orgId)
  const config = await loadClockConfig(admin, orgId)
  const tz = config.timeZone
  const cutoff = await clockWeekCutoff(admin, orgId, now, config.payWeek)
  const weekFrom = (await clockWeekPrevCutoff(admin, orgId, cutoff, config.payWeek)).getTime() + 1
  const weekTo = cutoff.getTime()
  const knockSince = new Date(now.getTime() - ACTIVE_WITHIN_MS).toISOString()
  // Appointments that could be on now: started in the last 8 hours (the overlap rule's longest sensible appointment) and not after now.
  const apptSince = new Date(now.getTime() - 8 * 3_600_000).toISOString()

  // Running clocks are read on their own (never cut off by a row cap); this week's entries, for hours, are read in full pages.
  const weekEntries = opts.withHours
    ? fetchSupabaseAllPages<Record<string, unknown>>((from, to) => db.from('time_entries').select(TIME_ENTRY_COLUMNS).is('removed_at', null).gte('started_at', new Date(weekFrom - 86_400_000).toISOString()).lte('started_at', now.toISOString()).order('started_at', { ascending: false }).order('id', { ascending: true }).range(from, to) as never)
        .then((data) => ({ data, error: null as { code?: string; message?: string } | null }), (error) => ({ data: null, error: error as { code?: string; message?: string } }))
    : Promise.resolve({ data: [] as Record<string, unknown>[], error: null })
  const [people, runningRes, weekRes, apptsRes, knocksRes] = await Promise.all([
    loadPeople(admin, orgId),
    db.from('time_entries').select(TIME_ENTRY_COLUMNS).is('removed_at', null).or(`ended_at.is.null,ended_at.gte.${knockSince}`).in('kind', ['work', 'shift', 'break']).limit(5000),
    weekEntries,
    db.from('scheduled_appointments').select('id, closer_user_id, scheduled_for, duration_minutes, address_text').eq('status', 'scheduled').gte('scheduled_for', apptSince).lte('scheduled_for', now.toISOString()).limit(500),
    db.from('canvass_knocks').select('user_id, created_at, source').gte('created_at', knockSince).order('created_at', { ascending: false }).limit(1000),
  ])

  let clockReady = true
  const clockedOut = new Map<string, string>()
  let running: TimeEntry[] = []
  let entries: TimeEntry[] = []
  for (const res of [runningRes, weekRes]) {
    if (res.error && !isTimeTrackingNotReadyError(res.error)) throw res.error
    if (res.error) clockReady = false
  }
  if (clockReady) {
    const recent = ((runningRes.data ?? []) as Array<Record<string, unknown>>).map(entryFromRow)
    running = recent.filter((e) => !e.endedAt)
    // The same read brings the clocks stopped within the hour (a break ending is not a clock-out).
    for (const e of recent) if (e.userId && e.endedAt && e.kind !== 'break' && e.endedAt > (clockedOut.get(e.userId) ?? '')) clockedOut.set(e.userId, e.endedAt)
    // This week's entries plus every running one (a clock started before the window still counts), each once.
    const byId = new Map<string, TimeEntry>()
    for (const e of [...((weekRes.data ?? []) as Array<Record<string, unknown>>).map(entryFromRow), ...running]) byId.set(e.id, e)
    entries = Array.from(byId.values())
  }
  if (apptsRes.error) console.error('team status: appointments failed', apptsRes.error)
  if (knocksRes.error) console.error('team status: doors failed', knocksRes.error)

  const open = running.filter((e) => !!e.userId)
  const labels = open.length && !opts.hideWhere ? await loadWhereLabels(admin, orgId, open).catch(() => new Map<string, string>()) : new Map<string, string>()
  const byUser = new Map<string, TimeEntry[]>()
  for (const e of entries) if (e.userId) byUser.set(e.userId, [...(byUser.get(e.userId) ?? []), e])
  const runningByUser = new Map<string, TimeEntry[]>()
  for (const e of open) runningByUser.set(e.userId as string, [...(runningByUser.get(e.userId as string) ?? []), e])

  const apptNow = new Map<string, { startsAt: string; label: string | null }>()
  for (const a of (apptsRes.data ?? []) as Array<{ closer_user_id: string | null; scheduled_for: string; duration_minutes: number | null; address_text: string | null }>) {
    if (!a.closer_user_id) continue
    const end = Date.parse(a.scheduled_for) + (a.duration_minutes ?? 60) * 60_000
    if (end < now.getTime()) continue
    apptNow.set(a.closer_user_id, { startsAt: a.scheduled_for, label: null })
  }
  const lastKnock = new Map<string, string>()
  for (const k of (knocksRes.data ?? []) as Array<{ user_id: string | null; created_at: string; source: string | null }>) {
    if (!k.user_id || (k.source && PAY_NOT_A_DOOR_SOURCES.has(k.source))) continue
    if (!lastKnock.has(k.user_id)) lastKnock.set(k.user_id, k.created_at)
  }

  // "Not clocked in" is said only of someone who uses the clock (has ever clocked); asked only for the few with just the app open.
  const appOpen = opts.timeClock === false || !clockReady ? [] : people.rows.filter((u) => isOnlineNow(u.last_seen_at, now) && !runningByUser.has(u.id))
  const clockUsers = new Set((await Promise.all(appOpen.map(async (u) => {
    const { data, error } = await db.from('time_entries').select('id').eq('user_id', u.id).is('removed_at', null).limit(1)
    if (error) console.error('team status: clock history failed', error)
    return data?.length ? u.id : null
  }))).filter(Boolean))

  const list: TeamPerson[] = people.rows.map((u) => {
    const mine = byUser.get(u.id) ?? []
    const mineRunning = runningByUser.get(u.id) ?? []
    let clock: TeamSignals['clock'] = null
    if (mineRunning.length) {
      const work = mineRunning.filter((e) => e.kind === 'work').sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
      const brk = mineRunning.find((e) => e.kind === 'break')
      const startedAt = mineRunning.map((e) => e.startedAt).sort()[0]
      const where = work ? entryStops(work).map((st) => labels.get(st.workOrderId ?? '') ?? labels.get(`job:${st.jobId ?? ''}`)).filter(Boolean).join(' + ') || null : null
      clock = { startedAt, where, onBreak: brk ? { since: brk.startedAt } : null }
    }
    const signals: TeamSignals = { clock, appointment: apptNow.get(u.id) ?? null, lastKnockAt: lastKnock.get(u.id) ?? null, clockedOutAt: clockedOut.get(u.id) ?? null, ...(people.heartbeatReady ? { lastSeenAt: u.last_seen_at ?? null } : {}) }
    const paid = opts.withHours && mine.length ? totalSeconds(clipIntervals(paidTime(mine, { timeZone: tz, now: now.getTime(), dayFirst: config.settings.dayFirst }).paid, weekFrom, Math.min(weekTo, now.getTime()))) : 0
    return {
      userId: u.id,
      name: u.full_name || 'Unnamed',
      role: u.role ? getRoleDisplayName(u.role as UserRole) : '',
      status: teamStatusFor(signals, now, tz, { alertHours: config.settings.autoCloseHours, timeClock: clockUsers.has(u.id) }),
      hours: !opts.withHours ? null : clockReady ? hoursLabel(paid) : '—',
    }
  })
  return { people: sortTeam(list), heartbeatReady: people.heartbeatReady, clockReady, timeZone: tz, ...(apptsRes.error || knocksRes.error ? { incomplete: true } : {}) }
}

/**
 * The heartbeat: stamp `users.last_seen_at` for THIS person, at most once a minute. Two guards against a write storm: the caller's
 * own row (already read by sign-in) says whether a minute has passed (`heartbeatDue`), and the update itself is conditional on the
 * stored value being older than a minute (two tabs at the same instant write once). Before migration 202612220010 the column is
 * missing: nothing is written and the answer is 'not_ready' (never an error). Never for a support session (the caller checks).
 */
export async function recordHeartbeat(admin: SupabaseClient, who: { id: string; org_id: string; last_seen_at?: string | null }, now = new Date()): Promise<'written' | 'skipped' | 'not_ready'> {
  if (!heartbeatDue(who.last_seen_at, now)) return 'skipped'
  const cutoff = new Date(now.getTime() - HEARTBEAT_MIN_INTERVAL_MS).toISOString()
  const { data, error } = await orgDb(admin, who.org_id)
    .from('users')
    .update({ last_seen_at: now.toISOString() })
    .eq('id', who.id)
    .or(`last_seen_at.is.null,last_seen_at.lt.${cutoff}`)
    .select('id')
  if (error) {
    if (isMissingColumn(error, 'last_seen_at')) return 'not_ready'
    throw error
  }
  return (data ?? []).length > 0 ? 'written' : 'skipped'
}

/**
 * May this person see team status? `mayViewTeamStatus` over: the owner / an admin, or office (the job board); never a field role
 * (checked by role slug or custom-role name, before any grant); and the company setting (`readTodaySettings(...).teamStatus`,
 * on unless the owner turned it off). Today's card (the /team page: lib/team-presence.ts). A failed lookup answers false.
 */
export async function canViewTeamStatus(
  admin: SupabaseClient,
  profile: { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null },
  perms: { fullAccess: boolean; permissionNames: Set<string> },
  orgSettings: unknown
): Promise<boolean> {
  try {
    const settingOn = readTodaySettings(orgSettings).teamStatus
    const superuser = isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile)
    const canJobBoard = canAccessJobBoardFromPermissionNames(perms)
    if (!settingOn || (!superuser && !canJobBoard)) return false
    const fieldRole = superuser ? false : await resolveIsFieldRole(admin, profile)
    return mayViewTeamStatus({ superuser, canJobBoard, fieldRole, settingOn })
  } catch (e) {
    console.error('team status: access check failed', e)
    return false
  }
}

/** Hours on the Team page: the same people as /admin/time (time clock on, a payroll admin, the owner's money switch not off). */
export async function canSeeTeamHours(admin: SupabaseClient, profile: { id: string; org_id: string; role: string }, timeTrackingOn: boolean): Promise<boolean> {
  if (!timeTrackingOn || !isPayrollAdminRole(profile.role)) return false
  return !(await financialsSwitchedOff(admin, profile as never).catch(() => true))
}
