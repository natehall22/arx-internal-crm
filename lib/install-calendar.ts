/**
 * Google Calendar sync for install scheduling — one event PER TRADE.
 *
 * A job's crews (roofing, gutters, siding, …) are `work_orders` rows with
 * `trade` set (see `lib/job-trades.ts`). Each trade gets its own event, its own
 * guest (its sub) and its own crew photo link, so the gutter crew is never sent
 * the roofer's day and a reschedule of one trade leaves the others alone.
 *
 * The company uses subcontractor crews only (no in-house crews). A sub has no CRM login
 * and no Google OAuth of their own — instead they give the company whatever email they
 * already use (`sub_contractors.scheduling_email`), and that address goes on the
 * event as an ATTENDEE. Google then emails them the invite and every later
 * change. We never send the sub anything ourselves.
 *
 * IT DOES NOT HAVE TO BE A GOOGLE ACCOUNT. Google mails an invitation with a
 * standard `.ics` attachment to any attendee address — Gmail renders it inline
 * with RSVP buttons, and Outlook / iCloud / Yahoo open the attachment and offer
 * "add to calendar". Nothing here should ever tell ops the sub must create an
 * account first; that is a made-up onboarding step.
 *
 * LENGTH (`work_orders.install_days`, ops-selected): ½, 1, 1½ or 2 days.
 *   - 1, 1½ and 2 days are ALL-DAY events over 1, 2 and 2 calendar dates.
 *   - ½ day is a TIMED 4-hour block from `scheduled_time_start` (default 8:00
 *     AM), so the crew's calendar shows the afternoon free. Built as a wall-clock
 *     `dateTime` string plus an explicit IANA `timeZone` — never via a JS `Date`.
 *
 * THE MOST IMPORTANT RULE IN THIS FILE: `scheduled_date` is a bare SQL `DATE`
 * (`YYYY-MM-DD`). It must reach Google as that exact string and must NEVER be
 * round-tripped through a JS `Date` + `toISOString()` (which shifts across UTC
 * offsets) or any `America/New_York`-formatting helper (the codebase hardcodes
 * that timezone in ~150 places and it has already caused a production
 * double-timezone bug). All date arithmetic here is done with `date-fns`'s
 * `addDays` on a Date built from the raw `y/m/d` parts, then re-serialized with
 * `format(d, 'yyyy-MM-dd')`.
 *
 * Google's all-day `end.date` is EXCLUSIVE: a 1-day install on 2026-09-10 is
 * `start.date: '2026-09-10'`, `end.date: '2026-09-11'`; a 2-day install ends
 * `'2026-09-12'`. See `lib/__tests__/install-calendar.test.ts`.
 *
 * FAILURE POLICY — mirrors `lib/adjuster-meeting-calendar.ts`, not the
 * inspection scheduler:
 *
 *   Inspection scheduling                  | Install scheduling
 *   ---------------------------------------|------------------------------------
 *   DELETES the row if Google fails         | NEVER deletes; records for retry
 *   conflict/failure blocks the booking     | Google failure never blocks or
 *                                            | rolls back the database write
 *
 * The install board is the source of truth; Google is a one-way export. A
 * Google failure is recorded to the trade's `install_sync_failed_at` /
 * `install_sync_error` and the DB change stands. No Google token anywhere is
 * NOT an error either: the assignment simply succeeds with no calendar event.
 */

import { addDaysToDateOnly } from '@/lib/date-only'
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingEventError, isStaleEventIdError, type CalendarClient, type CalendarEvent } from '@/lib/calendar/provider'
import { getAppUrl } from '@/lib/app-url'
import { orgAppUrl } from '@/lib/company-links'
import { getCalendarClient } from '@/lib/calendar/connection'
import { CALENDAR_BUSINESS_TZ } from '@/lib/calendar-business-tz'
import {
  HALF_DAY_HOURS,
  calendarDaySpan,
  crewLinkUrl,
  formatWallClock12h,
  halfDayStartMinutes,
  installDaysOrDefault,
} from '@/lib/job-trades'
import { calendarSendUpdates } from '@/lib/demo-org'
import { DEFAULT_ORG_TRADES, loadOrgTrades, tradeLabel, type Trade } from '@/lib/org-trades'

/**
 * `sendUpdates` for create, update AND delete. Google defaults every one of
 * these to `none`, so each call site has to pass this explicitly or the sub is
 * never told anything after the first invite.
 */
export const INSTALL_SEND_UPDATES = 'all' as const

/**
 * A quiet schedule change (2026-12-23, owner: the crew's CALENDAR always moves; only our own texts / emails wait for
 * "Send schedule"). The least noise each calendar allows while still moving the guest's copy:
 *   - Google: `externalOnly`. A Google-calendar guest's event moves with no email; a guest on any other calendar (Outlook,
 *     iCloud, Yahoo) gets Google's standard updated invite (.ics), which is the only way their copy can move.
 *   - Outlook (Graph): Microsoft has no "don't notify" on an organizer's change, so the guest gets Outlook's standard
 *     meeting update / cancellation. Anything but 'none' makes the Outlook client PATCH (never skip), so no stale day.
 * A demo company or a support session still sends 'none' (calendarSendUpdates): there an Outlook guest event is not moved
 * and the trade records the sync failure, as before.
 */
export const INSTALL_QUIET_SEND_UPDATES = 'externalOnly' as const

/** The sendUpdates for an install write: quiet = INSTALL_QUIET_SEND_UPDATES, else every guest is told. */
async function installSendUpdates(adminClient: SupabaseClient, orgId: string, quiet: boolean | undefined) {
  return calendarSendUpdates(adminClient, orgId, quiet ? INSTALL_QUIET_SEND_UPDATES : INSTALL_SEND_UPDATES)
}

export function installJobPageUrl(jobId: string, appUrl?: string | null): string {
  return `${getAppUrl({ appUrl })}/ops/jobs/${jobId}`
}

/**
 * Everything install scheduling needs to talk to Google: WHICH ACCOUNT it acts
 * as, and WHICH OF ITS CALENDARS events land on. One org read answers both,
 * because there is no case where a caller wants one without the other.
 *
 * Appointment scheduling already answers "which account" per-user: a closer
 * connects their own Google on `/admin/scheduling` and their appointments land
 * on their own calendar. This reuses that exact plumbing (`user_google_tokens`,
 * `getValidAccessToken`) — installs just need a different answer to *which*
 * user, because an install belongs to the company and a subcontractor rather
 * than to whoever happened to click schedule.
 *
 * Using one nominated account for writes AND free/busy reads matters because:
 *
 *   1. Crews share their calendar with exactly one address. Reads from that
 *      account and writes from the clicker would never line up, and RSVP
 *      lookups would silently find nothing.
 *   2. Every install lands on ONE calendar instead of scattering across staff
 *      primaries, so the schedule survives someone leaving.
 *   3. An ops user who has never connected Google can still schedule and the
 *      crew still gets the invite.
 *
 * Both settings fall back safely: no nominated account uses the acting user's
 * own token, and no nominated calendar uses `GOOGLE_INSTALL_CALENDAR_ID` and
 * then that account's `primary`.
 */
export type InstallCalendarConfig = {
  /** A client for the nominated (else acting) user's connected calendar — Google or Outlook; null when none. */
  client: CalendarClient | null
  calendarId: string
}

export async function resolveInstallCalendarConfig(
  adminClient: SupabaseClient,
  orgId: string,
  fallbackUserId: string
): Promise<InstallCalendarConfig> {
  let nominatedUserId: string | null = null
  let nominatedCalendarId: string | null = null

  try {
    const { data: org } = await adminClient
      .from('orgs')
      .select('install_scheduling_user_id, install_scheduling_calendar_id')
      .eq('id', orgId)
      .maybeSingle()
    nominatedUserId = org?.install_scheduling_user_id ?? null
    nominatedCalendarId = org?.install_scheduling_calendar_id ?? null
  } catch (e) {
    console.warn('resolveInstallCalendarConfig: org lookup failed, falling back', e)
  }

  let client: CalendarClient | null = null
  if (nominatedUserId) {
    try {
      client = await getCalendarClient(adminClient, nominatedUserId, { useExpiredOnRefreshFailure: true })
    } catch (e) {
      console.warn('resolveInstallCalendarConfig: nominated account token failed', e)
    }
  }
  if (!client) {
    try {
      client = await getCalendarClient(adminClient, fallbackUserId, { useExpiredOnRefreshFailure: true })
    } catch (e) {
      console.warn('resolveInstallCalendarConfig: fallback token failed', e)
      client = null
    }
  }

  return {
    client,
    calendarId: nominatedCalendarId?.trim() || resolveInstallCalendarId(),
  }
}

/**
 * Which calendar an install event is written to:
 * `GOOGLE_INSTALL_CALENDAR_ID` when configured, else the scheduling user's
 * own `'primary'` calendar.
 */
export function resolveInstallCalendarId(): string {
  return process.env.GOOGLE_INSTALL_CALENDAR_ID || 'primary'
}

export { addDaysToDateOnly }

function minutesToWallClock(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`
}

function crewLengthLine(installDays: number, scheduledTimeStart?: string | null): string {
  switch (installDays) {
    case 0.5:
      return `½ day — starts ${formatWallClock12h(scheduledTimeStart)}`
    case 1.5:
      return '1½ days — plan on both days'
    case 2:
      return '2 days'
    default:
      return '1 day'
  }
}

export type BuildInstallEventInput = {
  jobId: string
  jobNumber: string
  customerName: string
  addressText?: string | null
  /** Which crew this event is for; defaults to the first default trade (roofing). */
  trade?: Trade | null
  /** The company's name for the trade (org_trades). Missing → the default list's label. */
  tradeLabel?: string | null
  /** Bare `YYYY-MM-DD` — never a parsed `Date`. */
  scheduledDate: string
  /** ½, 1, 1½ or 2; anything else is treated as 1. */
  installDays?: number | string | null
  /** `HH:mm[:ss]` wall clock — only used for a ½-day block. */
  scheduledTimeStart?: string | null
  /** Roofing only — a gutter crew does not care how many squares the roof is. */
  totalSquares?: number | null
  /** The sub's address (`sub_contractors.scheduling_email`); omitted when not on file. */
  schedulingEmail?: string | null
  /** The company's own number, so the crew has someone to call from the invite itself. */
  orgPhone?: string | null
  /** The company's short name (org brand) — "call <name>", "<name> staff only". Missing → "the office" (never a company's name). */
  orgShortName?: string | null
  /** The crew's photo link token; the line is omitted without one. */
  crewLinkToken?: string | null
  appUrl?: string | null
}

/**
 * Pure function — no I/O. Builds the Google event body for one trade's crew.
 *
 * WRITTEN FOR THE CREW, NOT FOR US. The person who opens this is a subcontractor
 * on a phone deciding where to drive tomorrow morning. So the body leads with the
 * address, how long they're booked, and the photo link they tap when they finish.
 *
 * The CRM job link is explicitly marked staff-only: the sub has no login, so for
 * them it is a dead end. It stays because the same event sits on the company's own
 * calendar, where ops can use it.
 */
export function buildInstallEvent(input: BuildInstallEventInput): CalendarEvent {
  const trade: Trade = input.trade ?? DEFAULT_ORG_TRADES[0].slug
  const label = input.tradeLabel?.trim() || tradeLabel(trade)
  const installDays = installDaysOrDefault(input.installDays)
  const halfDay = installDays === 0.5

  const squares =
    trade === 'roofing' && typeof input.totalSquares === 'number' && input.totalSquares > 0
      ? input.totalSquares
      : null

  const photoUrl = input.crewLinkToken ? crewLinkUrl(input.crewLinkToken, input.appUrl) : null
  const company = input.orgShortName?.trim() || 'the office'

  const descriptionLines = [
    input.addressText ? `📍 ${input.addressText}` : null,
    `${label}: ${crewLengthLine(installDays, input.scheduledTimeStart)}${squares != null ? ` · ${squares} sq` : ''}`,
    `Homeowner: ${input.customerName}`,
    '',
    photoUrl ? `📸 When you finish, take the job photos here: ${photoUrl}` : null,
    photoUrl ? '' : null,
    input.orgPhone ? `Questions or a problem on site — call ${company} at ${input.orgPhone}.` : `Questions or a problem on site — call ${company}.`,
    `Job #${input.jobNumber} (quote this when you call).`,
    '',
    `${company} staff only: ${installJobPageUrl(input.jobId, input.appUrl)}`,
  ].filter((line): line is string => line !== null)

  const schedulingEmail = (input.schedulingEmail ?? '').trim().toLowerCase()
  /**
   * ALWAYS present, empty when there is no address. Google's `events.patch`
   * leaves omitted fields untouched, so omitting this on a reassignment would
   * leave the PREVIOUS sub attached to the event as a guest — and email them the
   * details of a job that is no longer theirs while the new crew hears nothing.
   */
  const attendees = schedulingEmail ? [{ email: schedulingEmail }] : []

  let start: CalendarEvent['start']
  let end: CalendarEvent['end']
  let reminderAnchorMinutes: number
  if (halfDay) {
    const startMinutes = halfDayStartMinutes(input.scheduledTimeStart)
    // Explicit `date: null` / `dateTime: null`: the same body PATCHes an existing
    // event, and events.patch merges start/end field by field — a trade changed
    // from 1 day to ½ day would otherwise keep its old `date` beside the new
    // `dateTime` and Google rejects it (and the reverse for ½ day → 1 day).
    start = {
      dateTime: `${input.scheduledDate}T${minutesToWallClock(startMinutes)}`,
      timeZone: CALENDAR_BUSINESS_TZ,
      date: null,
    }
    end = {
      dateTime: `${input.scheduledDate}T${minutesToWallClock(startMinutes + HALF_DAY_HOURS * 60)}`,
      timeZone: CALENDAR_BUSINESS_TZ,
      date: null,
    }
    reminderAnchorMinutes = startMinutes
  } else {
    start = { date: input.scheduledDate, dateTime: null, timeZone: null }
    // Google's all-day `end.date` is EXCLUSIVE — see file header.
    end = { date: addDaysToDateOnly(input.scheduledDate, calendarDaySpan(installDays)), dateTime: null, timeZone: null }
    reminderAnchorMinutes = 0
  }

  return {
    summary: `${label} install — ${input.customerName}${squares != null ? ` (${squares} sq)` : ''}${halfDay ? ' (½ day)' : ''}`,
    description: descriptionLines.join('\n'),
    ...(input.addressText ? { location: input.addressText } : {}),
    start,
    end,
    // An event otherwise inherits whatever default the guest happens to have —
    // often nothing at all. A crew that isn't reminded doesn't show up. Both
    // reminders fire the day before (when a crew plans the day and loads the
    // truck): 9:00 AM and 5:00 PM. Google counts all-day reminders back from
    // midnight of the start date and timed ones back from the start time, so
    // the offset is measured from whichever anchor applies.
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: reminderAnchorMinutes + 15 * 60 },
        { method: 'popup', minutes: reminderAnchorMinutes + 7 * 60 },
      ],
    },
    attendees,
  }
}

/**
 * The explicit nulls in {@link buildInstallEvent} exist only to clear fields on
 * a PATCH. A brand-new event has nothing to clear, so insert sends the plain shape.
 */
export function withoutClearedTimeFields(event: CalendarEvent): CalendarEvent {
  const strip = (t: CalendarEvent['start']): CalendarEvent['start'] =>
    Object.fromEntries(Object.entries(t).filter(([, v]) => v !== null)) as CalendarEvent['start']
  return { ...event, start: strip(event.start), end: strip(event.end) }
}

/** The subset of a trade (`work_orders` row + its job) the sync layer needs. */
export type InstallSyncTradeRow = {
  /** The work order id. */
  id: string
  org_id: string
  job_id: string
  job_number: string
  trade: Trade
  address_text: string | null
  /** Bare `YYYY-MM-DD`, or null if the trade somehow has no date. */
  scheduled_date: string | null
  scheduled_time_start: string | null
  install_days: number | string | null
  install_google_event_id: string | null
  install_calendar_id: string | null
  crew_link_token: string | null
}

export type SyncInstallToCalendarParams = {
  trade: InstallSyncTradeRow
  customerName: string
  totalSquares?: number | null
  /** The sub's address; omitted when the sub has none on file. */
  schedulingEmail?: string | null
  /** The ops user performing the assignment — fallback Google token. */
  schedulingUserId: string
  orgPhone?: string | null
  orgShortName?: string | null
  appUrl?: string | null
  /** Schedule changes once crews are told by the batched notices: least-noise update (INSTALL_QUIET_SEND_UPDATES); the guest's calendar still moves. */
  quiet?: boolean
}

export type InstallCalendarSyncOutcome = 'synced' | 'no_token' | 'failed'

export type InstallCalendarSyncResult = {
  outcome: InstallCalendarSyncOutcome
  eventId: string | null
  calendarId: string | null
  error?: string | null
}

async function recordInstallSyncFailure(
  adminClient: SupabaseClient,
  trade: InstallSyncTradeRow,
  message: string
): Promise<void> {
  try {
    await adminClient
      .from('work_orders')
      .update({
        install_sync_failed_at: new Date().toISOString(),
        install_sync_error: message.slice(0, 2000),
      })
      .eq('id', trade.id)
      .eq('org_id', trade.org_id)
  } catch (e) {
    // Never let recording the failure become a second failure.
    console.warn('syncInstallToCalendar: could not record sync failure', e)
  }
}

/**
 * Push one trade's install to the calendar (Google or Outlook): creates the event when the trade
 * has no `install_google_event_id` yet, PATCHes it in place otherwise (so
 * rescheduling never leaves a duplicate invite behind). Persists the event id /
 * calendar id onto the trade on success.
 *
 * NON-DESTRUCTIVE BY CONTRACT: the caller must commit the `work_orders`
 * scheduling write BEFORE calling this. Nothing here rolls that back, and no
 * failure path deletes an existing event — see file header.
 */
export async function syncInstallToCalendar(
  adminClient: SupabaseClient,
  params: SyncInstallToCalendarParams
): Promise<InstallCalendarSyncResult> {
  const { trade } = params

  if (!trade.scheduled_date) {
    const message = 'Trade has no scheduled_date to sync.'
    await recordInstallSyncFailure(adminClient, trade, message)
    return { outcome: 'failed', eventId: trade.install_google_event_id, calendarId: trade.install_calendar_id, error: message }
  }

  const { client, calendarId: defaultCalendarId } = await resolveInstallCalendarConfig(
    adminClient,
    trade.org_id,
    params.schedulingUserId
  )

  if (!client) {
    // Not an error — the assignment is fully valid without a calendar event.
    return {
      outcome: 'no_token',
      eventId: trade.install_google_event_id,
      calendarId: trade.install_calendar_id,
    }
  }

  const orgTrades = await loadOrgTrades(adminClient, trade.org_id)

  // The trade's own stored calendar wins so an update or delete finds the event
  // it actually created, even if the org setting has changed since.
  const calendarId = trade.install_calendar_id || defaultCalendarId

  try {
    // Built inside the try: a missing app address (crew link) is recorded as this trade's sync failure, not a 500.
    // The crew photo link and the staff job link open on this company's own address.
    const appUrl = params.appUrl ?? (await orgAppUrl(trade.org_id))
    const event = buildInstallEvent({
      jobId: trade.job_id,
      jobNumber: trade.job_number,
      customerName: params.customerName,
      addressText: trade.address_text,
      trade: trade.trade,
      tradeLabel: tradeLabel(trade.trade, orgTrades),
      scheduledDate: trade.scheduled_date,
      installDays: trade.install_days,
      scheduledTimeStart: trade.scheduled_time_start,
      totalSquares: params.totalSquares,
      schedulingEmail: params.schedulingEmail,
      orgPhone: params.orgPhone,
      orgShortName: params.orgShortName,
      crewLinkToken: trade.crew_link_token,
      appUrl,
    })
    let eventId = trade.install_google_event_id
    if (eventId) {
      try {
        // A PATCH that switches an all-day event to a timed one (1 day → ½ day)
        // is accepted by Google as long as start and end change together, which
        // `buildInstallEvent` always sends.
        const updated = await client.updateEvent(eventId, event, calendarId, await installSendUpdates(adminClient, trade.org_id, params.quiet))
        if (updated?.skipped) {
          // Only a demo company / support session ('none'): Outlook cannot update a guest's event without mailing them.
          const message = 'Outlook event not updated: it has guests and invites are turned off here. Update it with invites on.'
          await recordInstallSyncFailure(adminClient, trade, message)
          return { outcome: 'failed', eventId, calendarId: trade.install_calendar_id, error: message }
        }
      } catch (e) {
        // The event is gone — somebody deleted it out of the calendar directly — or its id came from the OTHER provider
        // (the account switched Google <-> Outlook; that id is "invalid", HTTP 400, here). Without this, the stale id is
        // retried forever and the trade's sync is wedged.
        if (!isStaleEventIdError(e, eventId, client.provider)) throw e
        console.warn(
          isMissingEventError(e)
            ? 'syncInstallToCalendar: stored event is gone, recreating'
            : 'syncInstallToCalendar: stored event id is not valid for this calendar (provider switched?), recreating',
          eventId
        )
        eventId = null
      }
    }
    if (!eventId) {
      const created = await client.createEvent(withoutClearedTimeFields(event), calendarId, await installSendUpdates(adminClient, trade.org_id, params.quiet))
      eventId = created?.id ?? null
      if (!eventId) {
        const message = 'The calendar accepted the event but returned no id.'
        await recordInstallSyncFailure(adminClient, trade, message)
        return { outcome: 'failed', eventId: null, calendarId, error: message }
      }
    }

    await adminClient
      .from('work_orders')
      .update({
        install_google_event_id: eventId,
        install_calendar_id: calendarId,
        install_sync_failed_at: null,
        install_sync_error: null,
      })
      .eq('id', trade.id)
      .eq('org_id', trade.org_id)

    return { outcome: 'synced', eventId, calendarId }
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e)
    console.error('syncInstallToCalendar: Google sync failed', message)
    await recordInstallSyncFailure(adminClient, trade, message)
    return {
      outcome: 'failed',
      eventId: trade.install_google_event_id,
      calendarId: trade.install_calendar_id,
      error: message,
    }
  }
}

/**
 * Remove a trade's calendar event (unassign / remove trade). Best-effort against
 * the calendar: the unassign itself never fails, but the stored ids are cleared
 * only when the event is really gone (deleted, missing, or an id from the other
 * provider). A failed delete keeps them so it can be retried, and the caller gets
 * a warning.
 */
export async function removeInstallFromCalendar(
  adminClient: SupabaseClient,
  params: {
    trade: Pick<InstallSyncTradeRow, 'id' | 'org_id' | 'install_google_event_id' | 'install_calendar_id'>
    schedulingUserId: string
    quiet?: boolean
  }
): Promise<{ ok: boolean; warning?: string | null; /** The stored event ids were cleared (the event is gone). */ cleared: boolean }> {
  const { trade } = params
  if (!trade.install_google_event_id) {
    return { ok: true, cleared: false }
  }

  let warning: string | null = null
  // Stored ids are cleared only once the event is really gone from the calendar (deleted, missing, or an id this
  // calendar never issued). Any other outcome keeps them, so the event can still be found and removed later.
  let eventGone = false
  const { client, calendarId: defaultCalendarId } = await resolveInstallCalendarConfig(
    adminClient,
    trade.org_id,
    params.schedulingUserId
  )

  if (!client) {
    warning = 'No connected calendar for this user; the existing event was not removed from the calendar.'
  } else {
    try {
      const result = await client.deleteEvent(
        trade.install_google_event_id,
        trade.install_calendar_id || defaultCalendarId,
        // The sub is an attendee — cancelling without telling them means a crew
        // drives to a job that is no longer theirs. Quiet = INSTALL_QUIET_SEND_UPDATES (their copy is still removed).
        await installSendUpdates(adminClient, trade.org_id, params.quiet)
      )
      if (result && 'skipped' in result) {
        warning = 'The Outlook event has guests and invites are turned off here, so it was not removed from the calendar.'
      } else {
        eventGone = true
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e)
      if (isStaleEventIdError(e, trade.install_google_event_id, client.provider)) {
        if (!isMissingEventError(e)) console.warn('removeInstallFromCalendar: stored event id is not valid for this calendar (provider switched?)', trade.install_google_event_id)
        eventGone = true
      } else {
        console.warn('removeInstallFromCalendar: delete failed (keeping stored ids)', message)
        warning = `Calendar delete failed: ${message}`
      }
    }
  }

  if (!eventGone) return { ok: true, warning, cleared: false }

  await adminClient
    .from('work_orders')
    .update({
      install_google_event_id: null,
      install_calendar_id: null,
      install_sync_failed_at: null,
      install_sync_error: null,
    })
    .eq('id', trade.id)
    .eq('org_id', trade.org_id)

  return { ok: true, warning, cleared: true }
}
