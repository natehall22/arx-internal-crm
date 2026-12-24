/**
 * Customer checkups — THE server module (Nathan, 2026-11-09). One row per post-install touchpoint in `job_checkups`:
 * inspections at the org's months (default 6 and 12), then a call/text every N months (default 12). The clock is the
 * job's install date (`installDateOf`: `completed_at` as an Eastern calendar day, else the scheduled install day for a
 * job moved straight to collected); only installed jobs (complete / collected) get checkups, never cancelled ones.
 * Nothing here writes `completed_at` — payroll eligibility reads it.
 *
 * Rows are created lazily — `ensureCheckups` runs from the daily morning-update cron and when the Checkups page opens —
 * and only once a checkup is within CHECKUP_LEAD_DAYS of due. Nothing is ever deleted: declined / can't reach are
 * statuses. Schedule + labels: lib/checkups-settings.ts.
 */
import { UNLIMITED_SCOPE, inScopeJobIds, recordScopeOf, seesEveryRecord, type CategoryScope } from '@/lib/category-scope'
import type { SupabaseClient } from '@supabase/supabase-js'

import { ymdInBusinessTz } from '@/lib/calendar-business-tz'
import { CHECKUP_LEAD_DAYS, addMonthsYmd, checkupLabel, checkupOffsets, monthsBetweenYmd, readCheckupSettings, type CheckupSettings } from '@/lib/checkups-settings'
import { contactConnected, type ContactOutcome } from '@/lib/customer-contact'
import { HEALTH_RESULTS, type HealthResult } from '@/lib/health-result'
import { addDaysToDateOnly } from '@/lib/install-calendar'
import { checkupEventText, isYmd, normalizeHm, parseBookingWindow } from '@/lib/checkup-booking'
import { calendarSendUpdates } from '@/lib/demo-org'
import { ymdInZone } from '@/lib/service-plans'
import { isMissingColumn } from '@/lib/supabase/errors'
import type { CalendarClient, CalendarEvent } from '@/lib/calendar/provider'

export const CHECKUP_STATUSES = ['due', 'booked', 'done', 'declined', 'unreachable'] as const
export type CheckupStatus = (typeof CHECKUP_STATUSES)[number]
export const OPEN_CHECKUP_STATUSES: readonly CheckupStatus[] = ['due', 'booked']
/** Checkup results are the shared health vocabulary (lib/health-result.ts). */
export const CHECKUP_RESULTS = HEALTH_RESULTS
export type CheckupResult = HealthResult

/** Installed = complete or collected (same rule as review requests); a later job at the same home within this many days does not start a second schedule. */
const INSTALLED_STATUSES = ['complete', 'collected']
const SAME_HOME_DAYS = 180

export type CheckupRow = {
  id: string
  production_job_id: string
  customer_id: string | null
  opportunity_id: string | null
  month_offset: number
  kind: 'inspection' | 'touch'
  due_on: string
  status: CheckupStatus
  booked_for: string | null
  result: CheckupResult | null
  notes: string | null
  attempts: number
  last_attempt_at: string | null
  assigned_user_id: string | null
  done_at: string | null
  /** Booking window, inspector and calendar state (migration 202612040040; absent until it is applied). */
  booked_start?: string | null
  booked_end?: string | null
  booked_user_id?: string | null
  calendar_event_id?: string | null
  calendar_error?: string | null
}

export type CheckupView = CheckupRow & {
  label: string
  jobNumber: string | null
  address: string | null
  installedOn: string | null
  customerName: string | null
  phone: string | null
  email: string | null
  assigneeName: string | null
  /** Who does the booked visit (name), when someone was picked. */
  bookedUserName?: string | null
  /** True when the booked visit is on a calendar. */
  onCalendar?: boolean
}

const COLS =
  'id, production_job_id, customer_id, opportunity_id, month_offset, kind, due_on, status, booked_for, result, notes, attempts, last_attempt_at, assigned_user_id, done_at'
/** Booking + calendar columns (migration 202612040040). Read tolerantly: a missing column falls back to COLS. */
const CAL_VIEW_COLS = 'booked_start, booked_end, booked_user_id, calendar_event_id, calendar_error'

type InstalledJob = { id: string; customer_id: string | null; project_id: string | null; address_text: string | null; completed_at: string }

/**
 * The install moment a schedule counts from: `completed_at`, else the scheduled install day (noon UTC, so its Eastern
 * calendar day is that date) for a job moved straight to collected, which never got a completion time. Null = unknown.
 */
export function installInstantOf(j: { completed_at: string | null; scheduled_date?: string | null }): string | null {
  if (j.completed_at) return j.completed_at
  return j.scheduled_date && /^\d{4}-\d{2}-\d{2}$/.test(j.scheduled_date) ? `${j.scheduled_date}T12:00:00Z` : null
}

/** Pure: which installed jobs start a schedule — per home (customer, else address), a job within SAME_HOME_DAYS of the previous anchor rides along with it. */
export function anchorJobs(jobs: InstalledJob[]): InstalledJob[] {
  const sorted = [...jobs].sort((a, b) => a.completed_at.localeCompare(b.completed_at) || a.id.localeCompare(b.id))
  const lastAnchor = new Map<string, number>()
  const out: InstalledJob[] = []
  for (const j of sorted) {
    const home = j.customer_id ?? `addr:${(j.address_text ?? j.id).trim().toLowerCase().replace(/\s+/g, ' ')}`
    const at = Date.parse(j.completed_at)
    const prev = lastAnchor.get(home)
    if (prev != null && at - prev < SAME_HOME_DAYS * 86_400_000) continue
    lastAnchor.set(home, at)
    out.push(j)
  }
  return out
}

/**
 * Pure: the checkups one job should have by `todayYmd` — everything due within the lead window, except that of the
 * ones already past due only the newest is created (a job brought in years late gets one catch-up, not a pile).
 */
export function plannedCheckups(installYmd: string, todayYmd: string, s: Pick<CheckupSettings, 'inspectionMonths' | 'touchEveryMonths'>) {
  const horizon = addDaysToDateOnly(todayYmd, CHECKUP_LEAD_DAYS)
  const planned = checkupOffsets(s, Math.max(0, monthsBetweenYmd(installYmd, horizon)))
    .map((o) => ({ ...o, due: addMonthsYmd(installYmd, o.month) }))
    .filter((o) => o.due <= horizon)
  const past = planned.filter((o) => o.due <= todayYmd)
  const newestPast = past.length ? past[past.length - 1].month : null
  return planned.filter((o) => o.due > todayYmd || o.month === newestPast)
}

export async function loadCheckupSettings(admin: SupabaseClient, orgId: string): Promise<CheckupSettings> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  return readCheckupSettings((data as { settings?: unknown } | null)?.settings)
}

/** Create the checkups that have come within reach. Idempotent (unique job + month). Tells the assignee once when new ones appear. */
export async function ensureCheckups(admin: SupabaseClient, orgId: string, now = new Date()): Promise<{ created: number }> {
  const settings = await loadCheckupSettings(admin, orgId)
  if (!settings.enabled) return { created: 0 }

  // Paged: PostgREST returns at most 1000 rows a request, and a missing job would silently never get a schedule.
  const jobRows: unknown[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from('production_jobs')
      .select('id, customer_id, project_id, address_text, completed_at, scheduled_date')
      .eq('org_id', orgId)
      .in('status', INSTALLED_STATUSES)
      .order('id')
      .range(from, from + 999)
    if (error) throw error
    jobRows.push(...(data ?? []))
    if ((data ?? []).length < 1000) break
  }
  const jobs = anchorJobs(
    ((jobRows ?? []) as Array<Omit<InstalledJob, 'completed_at'> & { completed_at: string | null; scheduled_date: string | null }>)
      .map((j) => ({ ...j, completed_at: installInstantOf(j) }))
      .filter((j): j is InstalledJob & { scheduled_date: string | null } => j.completed_at != null)
  )
  if (jobs.length === 0) return { created: 0 }

  const projectIds = Array.from(new Set(jobs.map((j) => j.project_id).filter((x): x is string => !!x)))
  const oppByProject = new Map<string, string | null>()
  for (let i = 0; i < projectIds.length; i += 200) {
    const { data } = await admin.from('projects').select('id, opportunity_id').eq('org_id', orgId).in('id', projectIds.slice(i, i + 200))
    for (const p of (data ?? []) as Array<{ id: string; opportunity_id: string | null }>) oppByProject.set(p.id, p.opportunity_id)
  }

  const today = ymdInBusinessTz(now)
  const rows = jobs.flatMap((j) =>
    plannedCheckups(ymdInBusinessTz(new Date(j.completed_at)), today, settings).map((o) => ({
      org_id: orgId,
      production_job_id: j.id,
      customer_id: j.customer_id,
      opportunity_id: j.project_id ? oppByProject.get(j.project_id) ?? null : null,
      month_offset: o.month,
      kind: o.kind,
      due_on: o.due,
      assigned_user_id: settings.assigneeUserId,
    }))
  )
  if (rows.length === 0) return { created: 0 }

  const { data: inserted, error: insertError } = await admin
    .from('job_checkups')
    .upsert(rows, { onConflict: 'production_job_id,month_offset', ignoreDuplicates: true })
    .select('id')
  if (insertError) throw insertError
  const created = (inserted ?? []).length
  if (created > 0 && settings.assigneeUserId) {
    const title = created === 1 ? '1 customer checkup is coming due' : `${created} customer checkups are coming due`
    await admin.from('notifications').insert({
      org_id: orgId,
      recipient_user_id: settings.assigneeUserId,
      type: 'checkups_due',
      title,
      body: 'Inspections and check-in calls for past customers.',
      link_url: '/ops/checkups',
    })
    // Loaded only here: the push client pulls in modules the rest of this file (and its many importers) never need.
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    sendPushToUserBackground(settings.assigneeUserId, title, 'Open Checkups to book or call.', { type: 'checkups_due', url: '/ops/checkups' })
  }
  return { created }
}

type CheckupScopeRow = { production_job_id: string; customer_id: string | null; assigned_user_id?: string | null; booked_user_id?: string | null }

/**
 * Checkups follow their JOB: a person limited to some work categories sees those on jobs inside them; a closer only those on jobs they
 * sold, plus the ones they are to do themselves (assigned or booked to them). Everyone else: the same rows, no query. Throws on a read error.
 */
async function filterCheckupsToScope<T extends CheckupScopeRow>(admin: SupabaseClient, orgId: string, scope: CategoryScope, rows: T[]): Promise<T[]> {
  if (seesEveryRecord(scope)) return rows
  const { own, ...category } = scope
  const jobs = rows.map((r) => ({ id: r.production_job_id, customer_id: r.customer_id }))
  const [inCategory, inScope] = await Promise.all([inScopeJobIds(admin, orgId, category as CategoryScope, jobs), inScopeJobIds(admin, orgId, scope, jobs)])
  const toDo = (r: T) => !!own?.userId && (r.assigned_user_id === own.userId || r.booked_user_id === own.userId)
  return rows.filter((r) => inScope.has(r.production_job_id) || (toDo(r) && inCategory.has(r.production_job_id)))
}

/** The one door of every checkup route: true = answer "not found". A failed read hides it. */
export async function checkupHiddenFrom(admin: SupabaseClient, profile: Parameters<typeof recordScopeOf>[0] & { org_id: string }, checkupId: string): Promise<boolean> {
  const scope = recordScopeOf(profile)
  if (seesEveryRecord(scope)) return false
  try {
    const { data, error } = await admin.from('job_checkups').select('*').eq('id', checkupId).eq('org_id', profile.org_id).maybeSingle()
    if (error || !data) return true
    return (await filterCheckupsToScope(admin, profile.org_id, scope, [data as CheckupScopeRow])).length === 0
  } catch (e) {
    console.error('[checkups] gate failed closed', e)
    return true
  }
}

/** Checkups with their job/customer, oldest due first. Optionally one customer's, only open ones, or only ones closed since a moment (newest first). */
export async function loadCheckups(
  admin: SupabaseClient,
  orgId: string,
  opts: { customerId?: string; jobId?: string; open?: boolean; closedSince?: string; limit?: number; scope?: CategoryScope } = {}
): Promise<CheckupView[]> {
  // Closed lists read newest first so old history never crowds out recent rows under the limit.
  const run = (cols: string) => {
    let q = admin.from('job_checkups').select(cols).eq('org_id', orgId).order(opts.closedSince ? 'done_at' : 'due_on', { ascending: !opts.closedSince }).limit(opts.limit ?? 1000)
    if (opts.customerId) q = q.eq('customer_id', opts.customerId)
    if (opts.jobId) q = q.eq('production_job_id', opts.jobId)
    if (opts.open) q = q.in('status', OPEN_CHECKUP_STATUSES as string[])
    if (opts.closedSince) q = q.not('status', 'in', `(${OPEN_CHECKUP_STATUSES.join(',')})`).gte('done_at', opts.closedSince)
    return q
  }
  let { data, error } = await run(`${COLS}, ${CAL_VIEW_COLS}`)
  // Migration 202612040040 not applied yet: the list still loads, just without booking times / calendar state.
  if (error && isCalendarColumnError(error)) ({ data, error } = await run(COLS))
  if (error) throw error
  const allRows = (data ?? []) as unknown as CheckupRow[]
  const rows = await filterCheckupsToScope(admin, orgId, opts.scope ?? UNLIMITED_SCOPE, allRows)
  if (rows.length === 0) return []

  const jobIds = Array.from(new Set(rows.map((r) => r.production_job_id)))
  const custIds = Array.from(new Set(rows.map((r) => r.customer_id).filter((x): x is string => !!x)))
  const userIds = Array.from(new Set(rows.flatMap((r) => [r.assigned_user_id, r.booked_user_id ?? null]).filter((x): x is string => !!x)))
  const [jobsRes, custRes, usersRes] = await Promise.all([
    admin.from('production_jobs').select('id, job_number, address_text, completed_at, scheduled_date').eq('org_id', orgId).in('id', jobIds),
    custIds.length ? admin.from('customers').select('id, name, phone, email').eq('org_id', orgId).in('id', custIds) : Promise.resolve({ data: [] }),
    userIds.length ? admin.from('users').select('id, full_name').eq('org_id', orgId).in('id', userIds) : Promise.resolve({ data: [] }),
  ])
  const jobs = new Map(((jobsRes.data ?? []) as Array<{ id: string; job_number: string | null; address_text: string | null; completed_at: string | null; scheduled_date: string | null }>).map((j) => [j.id, j]))
  const custs = new Map(((custRes.data ?? []) as Array<{ id: string; name: string | null; phone: string | null; email: string | null }>).map((c) => [c.id, c]))
  const users = new Map(((usersRes.data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
  return rows.map((r) => {
    const j = jobs.get(r.production_job_id)
    const c = r.customer_id ? custs.get(r.customer_id) : undefined
    return {
      ...r,
      label: checkupLabel(r),
      jobNumber: j?.job_number ?? null,
      address: j?.address_text ?? null,
      installedOn: j && installInstantOf(j) ? ymdInBusinessTz(new Date(installInstantOf(j) as string)) : null,
      customerName: c?.name ?? null,
      phone: c?.phone ?? null,
      email: c?.email ?? null,
      assigneeName: r.assigned_user_id ? users.get(r.assigned_user_id) ?? null : null,
      bookedUserName: r.booked_user_id ? users.get(r.booked_user_id) ?? null : null,
      onCalendar: !!r.calendar_event_id,
    }
  })
}

export type CheckupAction =
  | { action: 'book'; date: string; startTime: string; endTime: string; userId?: string }
  | { action: 'cancel_booking' }
  | { action: 'done'; result?: CheckupResult; notes?: string }
  | { action: 'decline'; notes?: string }
  | { action: 'unreachable'; notes?: string }
  | { action: 'reopen' }
  | { action: 'contact'; outcome: ContactOutcome; activityId: string | null }

/** Actions that are plain column changes. Booking (book / cancel_booking) goes through `scheduleCheckup`, which also moves the calendar event. */
export type CheckupPlainAction = Exclude<CheckupAction, { action: 'book' } | { action: 'cancel_booking' }>

/** Booking input for "the company calendar" (no person). Absent = the visit's current / assigned person. */
export const COMPANY_CALENDAR = 'company'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Pure: a request body → an action, or why not. */
export function parseCheckupAction(body: unknown): CheckupAction | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 2000) : undefined
  switch (b.action) {
    case 'book': {
      if (!isYmd(b.date)) return { error: 'Pick a date' }
      const startTime = normalizeHm(b.startTime)
      const endTime = normalizeHm(b.endTime)
      if (!startTime || !endTime) return { error: 'Pick a start and end time' }
      // userId: a person's id, or the explicit 'company' (the company calendar). Key absent = default to who the visit already has.
      if (!('userId' in b)) return { action: 'book', date: b.date, startTime, endTime }
      if (b.userId == null || b.userId === '' || b.userId === COMPANY_CALENDAR) return { action: 'book', date: b.date, startTime, endTime, userId: COMPANY_CALENDAR }
      if (!(typeof b.userId === 'string' && UUID_RE.test(b.userId))) return { error: 'Pick a person from the list' }
      return { action: 'book', date: b.date, startTime, endTime, userId: b.userId }
    }
    case 'cancel_booking':
      return { action: 'cancel_booking' }
    case 'done':
      if (b.result !== undefined && !(CHECKUP_RESULTS as readonly unknown[]).includes(b.result)) return { error: 'Pick green, yellow or red' }
      return { action: 'done', result: b.result as CheckupResult | undefined, notes }
    case 'decline':
    case 'unreachable':
      return { action: b.action, notes }
    case 'reopen':
      return { action: 'reopen' }
    case 'contact': {
      const outcome = b.outcome
      if (typeof outcome !== 'string' || !['reached', 'voicemail', 'no_answer', 'sent', 'replied'].includes(outcome)) return { error: 'Unknown outcome' }
      return { action: 'contact', outcome: outcome as ContactOutcome, activityId: typeof b.activityId === 'string' ? b.activityId : null }
    }
    default:
      return { error: 'Unknown action' }
  }
}

/** Pure: the column changes for a plain action on a row, or why it is not allowed. */
export function checkupPatch(row: Pick<CheckupRow, 'kind' | 'status' | 'attempts'>, a: CheckupPlainAction, userId: string | null, now: Date): Record<string, unknown> | { error: string } {
  const open = OPEN_CHECKUP_STATUSES.includes(row.status)
  const base = { updated_at: now.toISOString(), updated_by: userId }
  switch (a.action) {
    case 'done':
      if (!open) return { error: 'This checkup is already closed' }
      if (row.kind === 'inspection' && !a.result) return { error: 'Pick how the roof looked: green, yellow or red' }
      return { ...base, status: 'done', result: row.kind === 'inspection' ? a.result : null, ...(a.notes !== undefined ? { notes: a.notes || null } : {}), done_at: now.toISOString(), done_by: userId }
    case 'decline':
    case 'unreachable':
      if (!open) return { error: 'This checkup is already closed' }
      return { ...base, status: a.action === 'decline' ? 'declined' : 'unreachable', ...(a.notes !== undefined ? { notes: a.notes || null } : {}), done_at: now.toISOString(), done_by: userId }
    case 'reopen':
      if (open) return { error: 'This checkup is already open' }
      return { ...base, status: 'due', result: null, done_at: null, done_by: null }
    case 'contact': {
      if (!open) return { error: 'This checkup is already closed' }
      const attempt = { attempts: row.attempts + 1, last_attempt_at: now.toISOString(), last_activity_id: a.activityId }
      // A check-in call is done once we get through; an inspection stays open until the visit is recorded.
      if (row.kind === 'touch' && contactConnected(a.outcome)) return { ...base, ...attempt, status: 'done', done_at: now.toISOString(), done_by: userId }
      return { ...base, ...attempt }
    }
  }
}

export type CheckupWriteResult = { ok: true; warning?: string | null; calendar?: CheckupCalendarState } | { ok: false; status: 400 | 404 | 409; error: string }

export async function applyCheckupAction(
  admin: SupabaseClient,
  orgId: string,
  id: string,
  a: CheckupAction,
  userId: string | null,
  now = new Date(),
  deps: ScheduleDeps = {}
): Promise<CheckupWriteResult> {
  if (a.action === 'book') {
    return scheduleCheckup(admin, orgId, id, { mode: 'book', date: a.date, startTime: a.startTime, endTime: a.endTime, userId: a.userId }, userId, { ...deps, now })
  }
  if (a.action === 'cancel_booking') return scheduleCheckup(admin, orgId, id, { mode: 'cancel' }, userId, { ...deps, now })

  let read: Awaited<ReturnType<typeof readBookingRow>>
  try {
    read = await readBookingRow(admin, orgId, id)
  } catch {
    return { ok: false, status: 409, error: 'Could not save' }
  }
  if (!read.row) return { ok: false, status: 404, error: 'Checkup not found' }
  const r = { ...read.row, attempts: read.row.attempts ?? 0 }
  const patch = checkupPatch(r, a, userId, now)
  if ('error' in patch) return { ok: false, status: 400, error: patch.error as string }
  // Reopening a done checkup also forgets the old booking (the calendar fields are cleared below, once the event is deleted).
  if (a.action === 'reopen') Object.assign(patch, { booked_for: null }, read.ready ? { booked_start: null, booked_end: null, booked_user_id: null, calendar_guest_invited: false } : {})
  // Optimistic: only if nobody changed it since we read it (two people tapping at once).
  const { data: updated, error } = await admin.from('job_checkups').update(patch).eq('id', id).eq('org_id', orgId).eq('updated_at', r.updated_at).select('id')
  if (error) return { ok: false, status: 409, error: 'Could not save' }
  if (!updated || updated.length === 0) return { ok: false, status: 409, error: 'Someone just changed this checkup — refresh and try again' }

  // A visit that will not happen comes off the calendar, whatever status the row had (a stored event is removed even if the
  // status was already closed); a reopened checkup drops its old event and calendar fields. (A finished one stays: it is history.)
  // After the commit a calendar failure only warns — the checkup is already saved.
  const leavesCalendar = a.action === 'decline' || a.action === 'unreachable' || a.action === 'reopen'
  if (leavesCalendar && read.ready && (r.calendar_event_id || (a.action === 'reopen' && r.calendar_error))) {
    try {
      const out = await reconcileCheckupCalendar(admin, orgId, id, deps.now ? deps : { ...deps, now })
      if (out.calendar === 'not_on_calendar') return { ok: true, warning: out.warning, calendar: out.calendar }
    } catch (e) {
      console.error('[checkups] could not remove the calendar event after closing', e)
      return { ok: true, warning: 'Saved, but the calendar event could not be removed. Remove it by hand.' }
    }
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// Booking + calendar: ONE writer. A booked checkup is a job_checkups row (status 'booked'), never a scheduled_appointments row.
// `scheduleCheckup` sets the booking (CAS on updated_at), then `reconcileCheckupCalendar` makes the calendar event match the
// row: create, update the SAME event, move it to another person's calendar, or delete it. A future AI texting flow calls
// scheduleCheckup with the person's chosen date / window and no user (default = the checkup's assignee).
// ---------------------------------------------------------------------------------------------------------------------

export type CheckupCalendarState = 'synced' | 'removed' | 'none' | 'pending' | 'not_on_calendar' | 'unavailable'

export type ScheduleCheckupInput =
  | {
      mode: 'book'
      date: string
      startTime: string
      endTime: string
      userId?: string | null
      /** Customer self-booking: never move a booking that is already there (a second tab / another time answers 409 `already_booked`). The same booking again is still a no-op. */
      refuseIfBooked?: boolean
    }
  | { mode: 'cancel' }

export type ScheduleCheckupResult =
  | { ok: true; booking: 'booked' | 'cancelled' | 'unchanged'; calendar: CheckupCalendarState; warning: string | null }
  | { ok: false; status: 400 | 404 | 409; error: string; code?: 'already_booked' }

export type ScheduleDeps = {
  /** A client for one user's connected calendar (default: lib/calendar/connection getCalendarClient). */
  getClient?: (admin: SupabaseClient, userId: string) => Promise<CalendarClient | null>
  /** The company install-scheduling account's client + calendar (default: lib/install-calendar resolveInstallCalendarConfig). */
  resolveInstall?: (admin: SupabaseClient, orgId: string, fallbackUserId: string) => Promise<{ client: CalendarClient | null; calendarId: string }>
  timeZone?: string
  now?: Date
  /** The event goes on the inspector's OWN calendar or nowhere — never the company / install calendar (customer self-booking). */
  ownCalendarOnly?: boolean
}

const LEASE_MS = 2 * 60_000
const BOOK_COLS = 'id, production_job_id, customer_id, kind, month_offset, status, booked_for, assigned_user_id, updated_at, attempts'
const CAL_COLS = 'booked_start, booked_end, booked_user_id, calendar_event_id, calendar_id, calendar_owner_user_id, calendar_error'

type BookingRow = {
  id: string
  production_job_id: string
  customer_id: string | null
  kind: 'inspection' | 'touch'
  month_offset: number
  status: CheckupStatus
  booked_for: string | null
  assigned_user_id: string | null
  updated_at: string
  attempts?: number
  booked_start?: string | null
  booked_end?: string | null
  booked_user_id?: string | null
  calendar_event_id?: string | null
  calendar_id?: string | null
  calendar_owner_user_id?: string | null
  calendar_error?: string | null
}

/** Migration 202612040040 is not applied: Postgres 42703 / PostgREST PGRST204 naming one of its columns. */
export function isCalendarColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
  return ['booked_start', 'booked_end', 'booked_user_id', 'calendar_event_id', 'calendar_id', 'calendar_owner_user_id', 'calendar_guest_invited', 'calendar_error', 'calendar_lease_at'].some((c) => isMissingColumn(error, c))
}

async function readBookingRow(admin: SupabaseClient, orgId: string, id: string): Promise<{ row: BookingRow | null; ready: boolean }> {
  const full = await admin.from('job_checkups').select(`${BOOK_COLS}, ${CAL_COLS}`).eq('id', id).eq('org_id', orgId).maybeSingle()
  if (!full.error) return { row: (full.data as BookingRow | null) ?? null, ready: true }
  if (!isCalendarColumnError(full.error)) throw full.error
  const base = await admin.from('job_checkups').select(BOOK_COLS).eq('id', id).eq('org_id', orgId).maybeSingle()
  if (base.error) throw base.error
  return { row: (base.data as BookingRow | null) ?? null, ready: false }
}

/**
 * ONE rule for "who may do a checkup visit": active, in this company, and not a field role (setter, canvasser, inside sales,
 * call center, field tech) by role slug OR custom-role name (`isFieldRoleLike`). Used by the picker and by the writer.
 */
export async function loadInspectorCandidates(admin: SupabaseClient, orgId: string, onlyUserId?: string): Promise<Array<{ id: string; name: string }>> {
  const { isFieldRoleLike } = await import('@/lib/permissions')
  let q = admin.from('users').select('id, full_name, role, custom_role_id').eq('org_id', orgId).eq('active', true)
  q = onlyUserId ? q.eq('id', onlyUserId) : q.order('full_name').limit(500)
  const { data, error } = await q
  if (error) throw error
  const users = (data ?? []) as Array<{ id: string; full_name: string | null; role: string | null; custom_role_id: string | null }>
  const crIds = Array.from(new Set(users.map((u) => u.custom_role_id).filter((x): x is string => !!x)))
  const roles = new Map<string, { name: string | null; display_name: string | null }>()
  if (crIds.length > 0) {
    const { data: crs, error: crErr } = await admin.from('custom_roles').select('id, name, display_name').eq('org_id', orgId).in('id', crIds)
    // Fail closed: a role we can't read might be a field role.
    if (crErr) return users.filter((u) => !u.custom_role_id && !isFieldRoleLike({ role: u.role, customRoleName: null, customRoleDisplayName: null })).map((u) => ({ id: u.id, name: u.full_name || 'Unnamed' }))
    for (const r of (crs ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) roles.set(r.id, r)
  }
  return users
    .filter((u) => {
      const cr = u.custom_role_id ? roles.get(u.custom_role_id) : null
      if (u.custom_role_id && !cr) return false
      return !isFieldRoleLike({ role: u.role, customRoleName: cr?.name ?? null, customRoleDisplayName: cr?.display_name ?? null })
    })
    .map((u) => ({ id: u.id, name: u.full_name || 'Unnamed' }))
}

export async function canBeInspector(admin: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  return (await loadInspectorCandidates(admin, orgId, userId)).length > 0
}

const hm = (v: string | null | undefined) => normalizeHm(v ?? null)
const bookingSig = (r: BookingRow) => [r.status, r.booked_for, hm(r.booked_start), hm(r.booked_end), r.booked_user_id ?? null].join('|')

/**
 * Book, reschedule or cancel a checkup visit, and keep its calendar event in step. Idempotent: the same request twice
 * (a double tap) is one booking and one event; a reschedule moves the SAME event; cancel deletes it. A calendar failure
 * never loses the booking — the row says "not on calendar" and the same call again retries just the calendar.
 */
export async function scheduleCheckup(
  admin: SupabaseClient,
  orgId: string,
  id: string,
  input: ScheduleCheckupInput,
  actorUserId: string | null,
  deps: ScheduleDeps = {}
): Promise<ScheduleCheckupResult> {
  const now = deps.now ?? new Date()
  const timeZone = deps.timeZone ?? (await (await import('@/lib/cron-orgs')).loadOrgTimeZone(admin, orgId))

  let window: ReturnType<typeof parseBookingWindow> | null = null
  if (input.mode === 'book') {
    window = parseBookingWindow({ date: input.date, startTime: input.startTime, endTime: input.endTime }, timeZone)
    if ('error' in window) return { ok: false, status: 400, error: window.error }
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const { row, ready } = await readBookingRow(admin, orgId, id)
    if (!row) return { ok: false, status: 404, error: 'Checkup not found' }
    const base = { updated_at: now.toISOString(), updated_by: actorUserId }
    const cas = async (patch: Record<string, unknown>) => {
      const { data, error } = await admin.from('job_checkups').update(patch).eq('id', id).eq('org_id', orgId).eq('updated_at', row.updated_at).select('id')
      if (error) throw error
      return (data ?? []).length > 0
    }

    if (input.mode === 'cancel') {
      if (row.status !== 'booked' && !row.calendar_event_id) return { ok: true, booking: 'unchanged', calendar: 'none', warning: null }
      if (row.status === 'booked') {
        const patch = ready
          ? { ...base, status: 'due', booked_for: null, booked_start: null, booked_end: null, booked_user_id: null }
          : { ...base, status: 'due', booked_for: null }
        if (!(await cas(patch))) continue // someone changed it between our read and write: look again
      }
      if (!ready) return { ok: true, booking: 'cancelled', calendar: 'unavailable', warning: NOT_READY_WARNING }
      const out = await safeReconcile(admin, orgId, id, { ...deps, timeZone, now })
      return { ok: true, booking: row.status === 'booked' ? 'cancelled' : 'unchanged', calendar: out.calendar, warning: out.warning }
    }

    // book / reschedule
    if (row.kind !== 'inspection') return { ok: false, status: 400, error: 'Only inspections are booked' }
    if (!OPEN_CHECKUP_STATUSES.includes(row.status)) return { ok: false, status: 400, error: 'This checkup is already closed' }
    const w = window as { date: string; start: string; end: string }
    if (input.refuseIfBooked && row.status === 'booked') {
      const sameSlot = row.booked_for === w.date && (!ready || (hm(row.booked_start) === w.start && hm(row.booked_end) === w.end))
      if (!sameSlot) return { ok: false, status: 409, error: 'This checkup is already booked', code: 'already_booked' }
    }
    // Who: 'company' = the company calendar (explicit); a person's id = that person (must be able to do a visit); absent = who the
    // visit already has, else its assignee — and if that default can't do visits any more, the company calendar (said in the reply).
    let inspectorId: string | null = null
    let defaultNote: string | null = null
    if (input.userId === COMPANY_CALENDAR) {
      inspectorId = null
    } else if (input.userId) {
      if (!(await canBeInspector(admin, orgId, input.userId))) return { ok: false, status: 400, error: 'Pick someone from your company who does inspections' }
      inspectorId = input.userId
    } else {
      const dflt = row.booked_user_id || row.assigned_user_id || null
      if (dflt && (await canBeInspector(admin, orgId, dflt))) inspectorId = dflt
      else if (dflt) defaultNote = 'The assigned inspector cannot take visits, so this went on the company calendar.'
    }
    const same =
      row.status === 'booked' &&
      row.booked_for === w.date &&
      (!ready || (hm(row.booked_start) === w.start && hm(row.booked_end) === w.end && (row.booked_user_id ?? null) === inspectorId))
    // A date before today (company clock) is refused. A booking already on that day keeps working (retrying its calendar).
    if (!same && w.date < ymdInZone(now, timeZone)) return { ok: false, status: 400, error: 'Pick today or a later date' }
    const withNote = (warning: string | null) => (warning && defaultNote ? `${defaultNote} ${warning}` : warning ?? defaultNote)
    if (!same) {
      const patch = ready
        ? { ...base, status: 'booked', booked_for: w.date, booked_start: w.start, booked_end: w.end, booked_user_id: inspectorId, calendar_guest_invited: false }
        : { ...base, status: 'booked', booked_for: w.date }
      if (!(await cas(patch))) continue
    } else if (ready && row.calendar_event_id && !row.calendar_error) {
      return { ok: true, booking: 'unchanged', calendar: 'synced', warning: null } // a double tap: nothing to do
    }
    if (!ready) return { ok: true, booking: same ? 'unchanged' : 'booked', calendar: 'unavailable', warning: NOT_READY_WARNING }
    const out = await safeReconcile(admin, orgId, id, { ...deps, timeZone, now })
    return { ok: true, booking: same ? 'unchanged' : 'booked', calendar: out.calendar, warning: withNote(out.warning) }
  }
  return { ok: false, status: 409, error: 'Someone just changed this checkup — refresh and try again' }
}

/** After the booking is committed a calendar problem only warns; it never turns a saved booking into an error. */
async function safeReconcile(admin: SupabaseClient, orgId: string, id: string, deps: ScheduleDeps): Promise<{ calendar: CheckupCalendarState; warning: string | null }> {
  try {
    return await reconcileCheckupCalendar(admin, orgId, id, deps)
  } catch (e) {
    console.error('[checkups] calendar sync failed after saving the booking', e)
    return { calendar: 'not_on_calendar', warning: 'Saved, but the calendar could not be updated. Tap "Add to calendar" to try again.' }
  }
}

const NOT_READY_WARNING = 'Saved, but not added to the calendar yet — the calendar feature needs a one-time database update.'

type Target = { client: CalendarClient; calendarId: string; ownerUserId: string | null }

/** `strict`: the person's own calendar or nothing (an event already lives there; never move it to the company account). */
async function targetFor(admin: SupabaseClient, orgId: string, userId: string | null, deps: ScheduleDeps, strict = false): Promise<Target | null> {
  const getClient = deps.getClient ?? (async (a: SupabaseClient, u: string) => (await import('@/lib/calendar/connection')).getCalendarClient(a, u))
  const resolveInstall = deps.resolveInstall ?? (async (a: SupabaseClient, o: string, f: string) => (await import('@/lib/install-calendar')).resolveInstallCalendarConfig(a, o, f))
  if (userId) {
    try {
      const client = await getClient(admin, userId)
      if (client) return { client, calendarId: 'primary', ownerUserId: userId }
    } catch (e) {
      console.warn('[checkups] could not open the inspector calendar', e)
    }
    if (strict) return null
  }
  try {
    // '' = no signed-in fallback: only the company's nominated install-scheduling account.
    const cfg = await resolveInstall(admin, orgId, '')
    if (cfg.client) return { client: cfg.client, calendarId: cfg.calendarId, ownerUserId: null }
  } catch (e) {
    console.warn('[checkups] could not open the install-scheduling calendar', e)
  }
  return null
}

/** The calendar a stored event lives on, from what was stored when it was made (the person's own, else the install account). */
async function storedTarget(admin: SupabaseClient, orgId: string, row: BookingRow, deps: ScheduleDeps): Promise<Target | null> {
  if (row.calendar_owner_user_id) {
    const getClient = deps.getClient ?? (async (a: SupabaseClient, u: string) => (await import('@/lib/calendar/connection')).getCalendarClient(a, u))
    const client = await getClient(admin, row.calendar_owner_user_id).catch(() => null)
    return client ? { client, calendarId: row.calendar_id || 'primary', ownerUserId: row.calendar_owner_user_id } : null
  }
  const t = await targetFor(admin, orgId, null, deps)
  return t ? { ...t, calendarId: row.calendar_id || t.calendarId } : null
}

type SyncOutcome = { calendar: CheckupCalendarState; warning: string | null; ids: { eventId: string | null; calendarId: string | null; ownerUserId: string | null }; error: string | null }

/** Make the calendar match the row once. Pure of leases and bookkeeping writes. */
async function syncOnce(admin: SupabaseClient, orgId: string, row: BookingRow, timeZone: string, deps: ScheduleDeps): Promise<SyncOutcome> {
  const keep = { eventId: row.calendar_event_id ?? null, calendarId: row.calendar_id ?? null, ownerUserId: row.calendar_owner_user_id ?? null }
  const cleared = { eventId: null, calendarId: null, ownerUserId: null }
  const { isStaleEventIdError } = await import('@/lib/calendar/provider')
  // Never email anyone from a checkup: every write goes through the one send door, asked for 'none'.
  const sendUpdates = await calendarSendUpdates(admin, orgId, 'none')
  const start = hm(row.booked_start)
  const end = hm(row.booked_end)
  const wantsEvent = row.status === 'booked' && !!row.booked_for && !!start && !!end

  if (!wantsEvent) {
    if (!row.calendar_event_id) return { calendar: 'none', warning: null, ids: cleared, error: null }
    const t = await storedTarget(admin, orgId, row, deps)
    if (!t) {
      const msg = 'The visit is cancelled, but its calendar event could not be removed (calendar not connected). Remove it by hand.'
      return { calendar: 'not_on_calendar', warning: msg, ids: keep, error: msg }
    }
    try {
      await t.client.deleteEvent(row.calendar_event_id, t.calendarId, sendUpdates)
    } catch (e) {
      if (!isStaleEventIdError(e, row.calendar_event_id, t.client.provider)) {
        console.error('[checkups] calendar delete failed', e)
        const msg = 'The visit is cancelled, but its calendar event could not be removed. Remove it by hand.'
        return { calendar: 'not_on_calendar', warning: msg, ids: keep, error: msg }
      }
    }
    return { calendar: 'removed', warning: null, ids: cleared, error: null }
  }

  // Event text: job number, customer name, address, phone, inspector. No money.
  const [{ data: job }, { data: cust }, { data: insp }] = await Promise.all([
    admin.from('production_jobs').select('job_number, address_text').eq('id', row.production_job_id).eq('org_id', orgId).maybeSingle(),
    row.customer_id ? admin.from('customers').select('name, phone, email').eq('id', row.customer_id).eq('org_id', orgId).maybeSingle() : Promise.resolve({ data: null }),
    row.booked_user_id ? admin.from('users').select('full_name').eq('id', row.booked_user_id).eq('org_id', orgId).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const j = job as { job_number: string | null; address_text: string | null } | null
  const c = cust as { name: string | null; phone: string | null; email: string | null } | null
  const inspectorName = (insp as { full_name: string | null } | null)?.full_name ?? null
  const text = checkupEventText({ label: checkupLabel(row), jobNumber: j?.job_number ?? null, customerName: c?.name ?? null, address: j?.address_text ?? null, phone: c?.phone ?? null, inspectorName })
  const event: CalendarEvent = {
    ...text,
    start: { dateTime: `${row.booked_for}T${start}:00`, timeZone },
    end: { dateTime: `${row.booked_for}T${end}:00`, timeZone },
  }

  // An event already on this person's own calendar stays theirs: if their calendar can't be opened, keep the booking and say so.
  const onTheirs = !!row.calendar_event_id && !!row.booked_user_id && row.calendar_owner_user_id === row.booked_user_id
  const ownOnly = onTheirs || (!!deps.ownCalendarOnly && !!row.booked_user_id)
  if (deps.ownCalendarOnly && !row.booked_user_id) {
    const msg = 'No inspector is set for this visit'
    return { calendar: 'not_on_calendar', warning: `Booked, but not on the calendar: ${msg}.`, ids: keep, error: msg }
  }
  const target = await targetFor(admin, orgId, row.booked_user_id ?? null, deps, ownOnly)
  if (!target && ownOnly) {
    const msg = `${inspectorName ?? 'The inspector'}'s calendar could not be opened (reconnect it)`
    return { calendar: 'not_on_calendar', warning: `Booked, but not on the calendar: ${msg}.`, ids: keep, error: msg }
  }
  if (!target) {
    const msg = `No calendar is connected for ${inspectorName ?? 'the inspector'} or the company`
    return { calendar: 'not_on_calendar', warning: `Booked, but not on the calendar: ${msg}.`, ids: keep, error: msg }
  }
  const ids = { eventId: null as string | null, calendarId: target.calendarId, ownerUserId: target.ownerUserId }

  const sameCalendar = !!row.calendar_event_id && (row.calendar_id ?? null) === target.calendarId && (row.calendar_owner_user_id ?? null) === target.ownerUserId
  let leftover = ''
  try {
    if (sameCalendar) {
      try {
        const res = await target.client.updateEvent(row.calendar_event_id as string, event, target.calendarId, sendUpdates)
        if ('skipped' in res && res.skipped) {
          const msg = 'Outlook would email the customer about this change, so the calendar event was not updated.'
          return { calendar: 'not_on_calendar', warning: `Booked, but not updated on the calendar: ${msg}`, ids: keep, error: msg }
        }
        return { calendar: 'synced', warning: null, ids: { ...ids, eventId: row.calendar_event_id as string }, error: null }
      } catch (e) {
        // A stored id the provider no longer has (deleted by hand, or another provider's id): make a new event instead.
        if (!isStaleEventIdError(e, row.calendar_event_id as string, target.client.provider)) throw e
      }
    } else if (row.calendar_event_id) {
      // The visit moved to a different person's calendar: take the old event off the old one first.
      const old = await storedTarget(admin, orgId, row, deps)
      try {
        if (!old) throw new Error('old calendar not connected')
        await old.client.deleteEvent(row.calendar_event_id, old.calendarId, sendUpdates)
      } catch (e) {
        if (!(old && isStaleEventIdError(e, row.calendar_event_id, old.client.provider))) {
          console.error('[checkups] could not remove the old calendar event', e)
          leftover = ' The old calendar event could not be removed — remove it by hand.'
        }
      }
    }
    const created = await target.client.createEvent(event, target.calendarId, sendUpdates)
    if (!created.id) throw new Error('The calendar did not return an event id')
    return { calendar: 'synced', warning: leftover ? `Booked.${leftover}` : null, ids: { ...ids, eventId: created.id }, error: null }
  } catch (e) {
    console.error('[checkups] calendar write failed', e)
    const msg = 'The calendar did not accept the event'
    return { calendar: 'not_on_calendar', warning: `Booked, but not on the calendar: ${msg}. Tap "Add to calendar" to try again.`, ids: keep, error: msg }
  }
}

/**
 * Bring the calendar event in line with the checkup row. Holds a 2-minute lease so two taps make one event; a tap that
 * cannot take the lease gets 'pending' (the other one is writing it). After writing, the row is re-read and, if the booking
 * changed meanwhile, synced once more — so the last booking always wins.
 */
export async function reconcileCheckupCalendar(
  admin: SupabaseClient,
  orgId: string,
  id: string,
  deps: ScheduleDeps = {}
): Promise<{ calendar: CheckupCalendarState; warning: string | null }> {
  const now = deps.now ?? new Date()
  const timeZone = deps.timeZone ?? (await (await import('@/lib/cron-orgs')).loadOrgTimeZone(admin, orgId))
  let last: SyncOutcome | null = null
  for (let pass = 0; pass < 3; pass++) {
    const stamp = now.toISOString()
    const release = () => admin.from('job_checkups').update({ calendar_lease_at: null }).eq('id', id).eq('org_id', orgId).eq('calendar_lease_at', stamp)
    const claimed = await admin
      .from('job_checkups')
      .update({ calendar_lease_at: stamp })
      .eq('id', id)
      .eq('org_id', orgId)
      .or(`calendar_lease_at.is.null,calendar_lease_at.lt.${new Date(now.getTime() - LEASE_MS).toISOString()}`)
      .select('id')
    if (claimed.error) {
      if (isCalendarColumnError(claimed.error)) return { calendar: 'unavailable', warning: NOT_READY_WARNING }
      throw claimed.error
    }
    if ((claimed.data ?? []).length === 0) return last ? { calendar: last.calendar, warning: last.warning } : { calendar: 'pending', warning: null }
    let sig = ''
    try {
      const { row } = await readBookingRow(admin, orgId, id)
      if (!row) return { calendar: 'none', warning: null }
      sig = bookingSig(row)
      last = await syncOnce(admin, orgId, row, timeZone, deps)
      // Calendar bookkeeping never bumps updated_at: a person's own change (compare-and-set on it) must not lose to it.
      const saved = await admin
        .from('job_checkups')
        .update({ calendar_event_id: last.ids.eventId, calendar_id: last.ids.calendarId, calendar_owner_user_id: last.ids.ownerUserId, calendar_error: last.error, calendar_lease_at: null })
        .eq('id', id)
        .eq('org_id', orgId)
        .eq('calendar_lease_at', stamp) // only while the lease is still ours
        .select('id')
      if (saved.error || (saved.data ?? []).length === 0) {
        console.error('[checkups] could not record the calendar result', saved.error)
        await release()
        return { calendar: 'not_on_calendar', warning: 'Booked, but the calendar result could not be saved. Tap "Add to calendar" to check it.' }
      }
    } catch (e) {
      await release()
      throw e
    }
    const again = await readBookingRow(admin, orgId, id)
    if (!again.row || bookingSig(again.row) === sig) break
  }
  return { calendar: last?.calendar ?? 'none', warning: last?.warning ?? null }
}

/**
 * What the booking sheet needs: people who can do a visit (`loadInspectorCandidates`), the company's time zone label and today
 * on the company's clock. Names only.
 */
export async function loadCheckupBookingContext(admin: SupabaseClient, orgId: string, now = new Date()): Promise<{ people: Array<{ id: string; name: string }>; tzLabel: string; today: string }> {
  const [{ loadOrgTimeZone }, { timeZoneLabel }] = await Promise.all([import('@/lib/cron-orgs'), import('@/lib/checkup-booking')])
  const timeZone = await loadOrgTimeZone(admin, orgId)
  const people = await loadInspectorCandidates(admin, orgId)
  return { people, tzLabel: timeZoneLabel(timeZone, now), today: ymdInZone(now, timeZone) }
}

/** A new assignee in Settings takes over every open checkup (closed ones keep who did them). */
export async function reassignOpenCheckups(admin: SupabaseClient, orgId: string, userId: string | null): Promise<void> {
  const { error } = await admin
    .from('job_checkups')
    .update({ assigned_user_id: userId, updated_at: new Date().toISOString() })
    .eq('org_id', orgId)
    .in('status', OPEN_CHECKUP_STATUSES as string[])
  if (error) throw error
}
