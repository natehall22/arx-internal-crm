/**
 * Team status — "who's where" (owner decision, 2026-12-22). Pure and client-safe. No GPS: every signal is something the CRM
 * already records about work, plus one heartbeat column.
 *
 * Precedence (first match wins):
 *   1. On job      — a running time-clock entry (work on a job / lot; a running day clock or break counts as clocked in)
 *   2. At appointment — a scheduled appointment of theirs that is happening now
 *   3. Knocking    — a door they logged in the last 15 minutes (bulk CSV imports never count)
 *   4. Online      — the app open on their screen: heartbeat under 5 minutes (only once `users.last_seen_at` exists)
 *   5. Active X min ago — heartbeat under an hour
 *   6. Offline     — "Last seen <day time>" (company time zone), or just "Offline" when nothing is known
 * Clocked in longer than the company's auto-close hours (timeTracking.autoCloseHours, default 12) = red "Clocked in 11h — forgot to clock out?".
 * Today's "Team right now": owners and office (the job board) only, never field roles, while the company setting is on
 * (`mayViewTeamStatus`). The /team page is everyone's, cut per viewer (lib/team-presence.ts). Rules: docs/rules/time-clock.md → "Team status (2026-12-22)".
 */
import { formatInTimeZone } from 'date-fns-tz'

export const ONLINE_WITHIN_MS = 5 * 60_000
export const ACTIVE_WITHIN_MS = 60 * 60_000
export const KNOCKING_WITHIN_MS = 15 * 60_000
/** The company's "forgot to clock out" hours (`timeTracking.autoCloseHours`); this is its default when none is given. */
export const DEFAULT_CLOCKED_IN_ALERT_HOURS = 12
/** The heartbeat writes at most this often per person (and only while the page is visible). */
export const HEARTBEAT_MIN_INTERVAL_MS = 60_000

export type TeamSignals = {
  /** A running clock entry: the earliest start of what is still running, where it is (job / lot, if any), and whether it is a break now. */
  clock?: { startedAt: string; where: string | null; onBreak?: { since: string } | null } | null
  /** An appointment happening now (start time + what it is). */
  appointment?: { startsAt: string; label: string | null } | null
  /** Their latest door within the knocking window. */
  lastKnockAt?: string | null
  /** users.last_seen_at; undefined = the column is not there yet (heartbeat statuses are not drawn). */
  lastSeenAt?: string | null
}

export type TeamStatusTier = 'on_job' | 'on_break' | 'appointment' | 'knocking' | 'online' | 'active' | 'offline'
export type TeamStatusTone = 'green' | 'amber' | 'blue' | 'red' | 'muted'
export type TeamStatus = { tier: TeamStatusTier; text: string; tone: TeamStatusTone; /** Green dot: the app is open on their screen now. */ online: boolean; /** Clocked in too long: red edge. */ alert: boolean }

const ms = (iso: string) => Date.parse(iso)

/** "7:02 AM" in the company's zone. */
export function timeIn(iso: string, timeZone: string): string {
  return formatInTimeZone(new Date(iso), timeZone, 'h:mm a')
}

/** "today 4:12 PM", "Mon 4:12 PM" (within six days), else "Dec 3" — the company's days and clock. */
export function lastSeenLabel(iso: string, now: Date, timeZone: string): string {
  const when = new Date(iso)
  const t = timeIn(iso, timeZone)
  if (formatInTimeZone(when, timeZone, 'yyyy-MM-dd') === formatInTimeZone(now, timeZone, 'yyyy-MM-dd')) return `today ${t}`
  if (now.getTime() - when.getTime() < 6 * 86_400_000) return `${formatInTimeZone(when, timeZone, 'EEE')} ${t}`
  return formatInTimeZone(when, timeZone, 'MMM d')
}

const minutes = (n: number) => Math.max(1, Math.round(n / 60_000))

/** Clocked in longer than the alert hours (a day clock or job clock left running). Pure. */
export function clockedInTooLong(clockStartedAt: string | null | undefined, now: Date, hours = DEFAULT_CLOCKED_IN_ALERT_HOURS): number | null {
  if (!clockStartedAt) return null
  const h = (now.getTime() - ms(clockStartedAt)) / 3_600_000
  return h > hours ? Math.floor(h) : null
}

export function isOnlineNow(lastSeenAt: string | null | undefined, now: Date): boolean {
  return !!lastSeenAt && now.getTime() - ms(lastSeenAt) < ONLINE_WITHIN_MS
}

/** One person's status from their signals, by the precedence above. Times in the company zone. Pure. */
export function teamStatusFor(s: TeamSignals, now: Date, timeZone: string, opts: { /** The company's timeTracking.autoCloseHours. */ alertHours?: number } = {}): TeamStatus {
  const online = s.lastSeenAt !== undefined && isOnlineNow(s.lastSeenAt, now)
  if (s.clock) {
    const over = clockedInTooLong(s.clock.startedAt, now, opts.alertHours ?? DEFAULT_CLOCKED_IN_ALERT_HOURS)
    if (over !== null) return { tier: 'on_job', text: `Clocked in ${over}h — forgot to clock out?`, tone: 'red', online, alert: true }
    if (s.clock.onBreak) return { tier: 'on_break', text: `On break · ${minutes(now.getTime() - ms(s.clock.onBreak.since))} min`, tone: 'amber', online, alert: false }
    const where = s.clock.where ? ` · ${s.clock.where}` : ''
    return { tier: 'on_job', text: `${s.clock.where ? 'On job' : 'Clocked in'}${where} · since ${timeIn(s.clock.startedAt, timeZone)}`, tone: 'green', online, alert: false }
  }
  if (s.appointment) {
    return { tier: 'appointment', text: `At appointment · ${timeIn(s.appointment.startsAt, timeZone)}${s.appointment.label ? ` · ${s.appointment.label}` : ''}`, tone: 'blue', online, alert: false }
  }
  if (s.lastKnockAt && now.getTime() - ms(s.lastKnockAt) <= KNOCKING_WITHIN_MS) {
    return { tier: 'knocking', text: `Knocking · last door ${minutes(now.getTime() - ms(s.lastKnockAt))} min ago`, tone: 'green', online, alert: false }
  }
  if (s.lastSeenAt !== undefined && s.lastSeenAt) {
    const age = now.getTime() - ms(s.lastSeenAt)
    if (age < ONLINE_WITHIN_MS) return { tier: 'online', text: 'Online now', tone: 'green', online: true, alert: false }
    if (age < ACTIVE_WITHIN_MS) return { tier: 'active', text: `Active ${minutes(age)} min ago`, tone: 'muted', online: false, alert: false }
    return { tier: 'offline', text: `Offline · last seen ${lastSeenLabel(s.lastSeenAt, now, timeZone)}`, tone: 'muted', online: false, alert: false }
  }
  // Before users.last_seen_at exists nobody can be called offline (the heartbeat is not recorded yet): say what IS known.
  if (s.lastSeenAt === undefined) return { tier: 'offline', text: 'No activity today', tone: 'muted', online: false, alert: false }
  return { tier: 'offline', text: 'Offline', tone: 'muted', online: false, alert: false }
}

const TIER_ORDER: Record<TeamStatusTier, number> = { on_job: 0, on_break: 1, appointment: 2, knocking: 3, online: 4, active: 5, offline: 6 }

/** Alerts first, then by tier, then by name. Pure. */
export function sortTeam<T extends { name: string; status: TeamStatus }>(people: readonly T[]): T[] {
  return [...people].sort((a, b) => Number(b.status.alert) - Number(a.status.alert) || TIER_ORDER[a.status.tier] - TIER_ORDER[b.status.tier] || a.name.localeCompare(b.name))
}

/** The chips over the Team page: "3 on a job", "1 check clock-out", ... (only tiers with someone in them). Pure. */
export function teamSummary(people: ReadonlyArray<{ status: TeamStatus }>): Array<{ key: string; label: string; tone: TeamStatusTone }> {
  const n = (f: (s: TeamStatus) => boolean) => people.filter((p) => f(p.status)).length
  const rows: Array<{ key: string; label: string; tone: TeamStatusTone; count: number }> = [
    { key: 'on_job', label: 'on a job', tone: 'green', count: n((s) => s.tier === 'on_job' && !s.alert) },
    { key: 'alert', label: 'check clock-out', tone: 'red', count: n((s) => s.alert) },
    { key: 'on_break', label: 'on break', tone: 'amber', count: n((s) => s.tier === 'on_break') },
    { key: 'appointment', label: 'at an appointment', tone: 'blue', count: n((s) => s.tier === 'appointment') },
    { key: 'knocking', label: 'knocking', tone: 'green', count: n((s) => s.tier === 'knocking') },
    { key: 'online', label: 'online', tone: 'green', count: n((s) => s.tier === 'online') },
  ]
  return rows.filter((r) => r.count > 0).map((r) => ({ key: r.key, label: `${r.count} ${r.label}`, tone: r.tone }))
}

/** "36.0 h"; no clocked time = a dash (blank is not zero). */
export function hoursLabel(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds <= 0) return '—'
  return `${(Math.round((seconds / 3600) * 10) / 10).toFixed(1)} h`
}

/**
 * Who may see Today's "Team right now": owners / admins (or the owner) and office staff (the job
 * board), and only while the company setting is on. Field roles never: their job-board permissions are stripped before any
 * grant (lib/effective-permissions.ts), so `canJobBoard` is false for them. Pure; the page, the API and the menu all use it.
 */
export function mayViewTeamStatus(p: { superuser: boolean; canJobBoard: boolean; fieldRole: boolean; settingOn: boolean }): boolean {
  if (!p.settingOn || p.fieldRole) return false
  return p.superuser || p.canJobBoard
}

/** The heartbeat writes only when the last one is at least a minute old (or there is none). Pure. */
export function heartbeatDue(lastSeenAt: string | null | undefined, now: Date): boolean {
  if (!lastSeenAt) return true
  const t = ms(lastSeenAt)
  return !Number.isFinite(t) || now.getTime() - t >= HEARTBEAT_MIN_INTERVAL_MS
}

/** Two-letter initials for the avatar. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}
