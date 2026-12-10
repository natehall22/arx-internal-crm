/**
 * Customer self-booking for checkups (Nathan, 2026-12-10). A past customer with a due inspection gets a link
 * (`/book/<token>`), picks a time, and the visit lands on the inspector's own calendar and in the CRM as booked.
 *
 * - Link: random 256-bit token, only its SHA-256 stored on the checkup (`job_checkups.booking_token_hash`, migration
 *   202612100010). Hashing and shape checks are the payment link's (lib/online-payments/links.ts): one way to hash a customer
 *   token. One live link per checkup; a live link is only replaced on purpose (`rotate`). Ends after the company's
 *   `linkDays` (Settings → Customer checkups).
 * - The inspector is the company's checkup assignee (Settings → Customer checkups). Busy = their calendar free/busy
 *   (`CalendarClient.getFreeBusy`, which is lib/google-calendar `getFreeBusy` for Google) + their other booked checkups + their
 *   `scheduled_appointments`. Conflicts use the shared buffer rule (lib/scheduling-buffer via lib/checkup-booking `slotIsBusy`).
 *   Anything unreadable = fail closed ("online booking isn't available"), never unchecked times.
 * - Booking goes through the ONE writer `scheduleCheckup` (lib/checkups.ts) with `refuseIfBooked` and `ownCalendarOnly`:
 *   the event goes on the inspector's own calendar or the booking is undone and the page refuses.
 */
import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { CHECKUP_OVERLAP_FLAG, availableSlots, bookingDays, busyWindow, daySlots, slotIsBusy, slotStartsInTime, zonedInstant, type BookingSlot, type SlotBusy } from '@/lib/checkup-booking'
import { canBeInspector, loadCheckupSettings, scheduleCheckup, type ScheduleDeps } from '@/lib/checkups'
import { checkupLabel, type BookingRules } from '@/lib/checkups-settings'
import type { CalendarClient } from '@/lib/calendar/provider'
import { hashLinkToken, isWellFormedLinkToken } from '@/lib/online-payments/links'
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

/** The public path prefix (lib/public-paths.ts). */
export const BOOKING_PATH = '/book/'

export const NOT_READY_ERROR = 'Booking links need a one-time database update first.'

export type BookingLinkRow = { id: string; org_id: string; booking_link_created_at: string | null; booking_link_expires_at: string | null }

export type SelfBookingDeps = {
  now?: Date
  timeZone?: string
  /** The inspector's calendar client (default lib/calendar/connection getCalendarClient). */
  getClient?: (admin: SupabaseClient, userId: string) => Promise<CalendarClient | null>
  /** The company's address for links (default lib/company-links orgAppUrl). */
  appUrl?: (orgId: string) => Promise<string>
}

const getClientOf = (deps: SelfBookingDeps) =>
  deps.getClient ?? (async (a: SupabaseClient, u: string) => (await import('@/lib/calendar/connection')).getCalendarClient(a, u))
const timeZoneOf = async (admin: SupabaseClient, orgId: string, deps: SelfBookingDeps) =>
  deps.timeZone ?? (await (await import('@/lib/cron-orgs')).loadOrgTimeZone(admin, orgId))

// ---------------------------------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------------------------------

export type IssueLinkResult =
  | { ok: true; url: string; expiresAt: string }
  | { ok: false; status: 400 | 404 | 503; error: string }
  /** A link that still works was already made: making a new one would kill the one the customer may already have. */
  | { ok: false; status: 409; error: string; code: 'live_link'; createdAt: string }

/**
 * Pure: does a link still work at `now`? Its end is the instant stored when it was made (`booking_link_expires_at`), never
 * worked out from today's setting (raising the setting must not bring an old link back). No stored end = not working.
 */
export function linkStillWorks(expiresAt: string | null | undefined, now: Date): boolean {
  return !!expiresAt && Date.parse(expiresAt) > now.getTime()
}

/**
 * THE one way to make a booking link (staff "Copy booking link", the batch script). Only an open inspection gets one. A link
 * that still works is never replaced silently (only its hash is stored, so it cannot be shown again): without `rotate` the
 * answer is 409 `live_link` with when it was made; with `rotate` the old link stops working and a new one is made.
 */
export async function issueCheckupBookingLink(
  admin: SupabaseClient,
  orgId: string,
  checkupId: string,
  actorUserId: string | null,
  deps: SelfBookingDeps & { rotate?: boolean } = {}
): Promise<IssueLinkResult> {
  const now = deps.now ?? new Date()
  const { assertNoSupportSend } = await import('@/lib/support/send-guard')
  await assertNoSupportSend('checkup_booking_link', { orgId, checkupId }) // a support session makes no customer links
  const db = orgDb(admin, orgId)
  const { data: row, error: readErr } = await db.from('job_checkups').select('id, kind, status, booking_token_hash, booking_link_created_at, booking_link_expires_at').eq('id', checkupId).maybeSingle()
  if (readErr) {
    if (isMissingColumn(readErr, 'booking_')) return { ok: false, status: 503, error: NOT_READY_ERROR }
    throw readErr
  }
  const r = row as { id: string; kind: string; status: string; booking_token_hash: string | null; booking_link_created_at: string | null; booking_link_expires_at: string | null } | null
  if (!r) return { ok: false, status: 404, error: 'Checkup not found' }
  if (r.kind !== 'inspection') return { ok: false, status: 400, error: 'Only inspections can be booked online' }
  if (r.status !== 'due' && r.status !== 'booked') return { ok: false, status: 400, error: 'This checkup is closed' }
  const { booking } = await loadCheckupSettings(admin, orgId)
  const liveLink = (createdAt: string | null) =>
    ({ ok: false, status: 409, code: 'live_link', createdAt: createdAt ?? now.toISOString(), error: 'A booking link for this checkup was already made. Making a new one stops the old one from working.' }) as const
  if (!deps.rotate && r.booking_token_hash && linkStillWorks(r.booking_link_expires_at, now)) return liveLink(r.booking_link_created_at)
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + booking.linkDays * 86_400_000).toISOString()
  // Not a booking change: updated_at stays, so a person's booking (compare-and-set on it) never loses to a link copy.
  // Conditional on the hash we read: two issuers at once can't both pass the check above and one silently replace the other.
  const write = db
    .from('job_checkups')
    .update({ booking_token_hash: hashLinkToken(token), booking_link_created_at: now.toISOString(), booking_link_expires_at: expiresAt, booking_link_created_by: actorUserId })
    .eq('id', checkupId)
  const { data: saved, error } = await (r.booking_token_hash ? write.eq('booking_token_hash', r.booking_token_hash) : write.is('booking_token_hash', null)).select('id')
  if (error) {
    if (isMissingColumn(error, 'booking_')) return { ok: false, status: 503, error: NOT_READY_ERROR }
    throw error
  }
  if (!saved || saved.length === 0) {
    // Someone else made a link between our read and our write: theirs stands.
    const { data: now2 } = await db.from('job_checkups').select('booking_link_created_at').eq('id', checkupId).maybeSingle()
    if (!now2) return { ok: false, status: 404, error: 'Checkup not found' }
    return liveLink((now2 as { booking_link_created_at: string | null }).booking_link_created_at)
  }
  const base = deps.appUrl ? await deps.appUrl(orgId) : await (await import('@/lib/company-links')).orgAppUrl(orgId)
  return { ok: true, url: `${base}${BOOKING_PATH}${token}`, expiresAt }
}

/** The checkup a token opens (any status), or null: malformed, unknown, rotated away, or past the end stored when it was made. */
export async function resolveCheckupBookingLink(admin: SupabaseClient, token: unknown, now: Date = new Date()): Promise<BookingLinkRow | null> {
  if (!isWellFormedLinkToken(token)) return null
  // org-scope-ok: lookup by a secret token's hash — the row it finds names its own company
  const { data, error } = await admin.from('job_checkups').select('id, org_id, booking_link_created_at, booking_link_expires_at').eq('booking_token_hash', hashLinkToken(token)).maybeSingle()
  if (error) return null // migration not applied, or a read error: the link is simply not active
  const row = data as BookingLinkRow | null
  if (!row) return null
  return linkStillWorks(row.booking_link_expires_at, now) ? row : null
}

/** Same, for a web request: also refused when opened on another company's address. */
export async function resolvePublicCheckupBookingLink(admin: SupabaseClient, token: unknown): Promise<BookingLinkRow | null> {
  const link = await resolveCheckupBookingLink(admin, token)
  if (!link) return null
  const [{ fenceAllowsOrg }, { getRequestHostFence }] = await Promise.all([import('@/lib/company-host'), import('@/lib/company-host-server')])
  return fenceAllowsOrg(await getRequestHostFence(), link.org_id) ? link : null
}

// ---------------------------------------------------------------------------------------------------------------------
// What the customer page shows
// ---------------------------------------------------------------------------------------------------------------------

export type BookedWhen = { date: string; start: string | null; end: string | null }

/** Customer-safe facts only: never notes, results, job numbers, prices or staff names. */
export type BookingPageState =
  | { state: 'inactive' }
  | { state: 'closed'; address: string | null }
  | { state: 'booked'; address: string | null; title: string; booked: BookedWhen }
  | { state: 'open'; address: string | null; title: string }

type CheckupFacts = {
  id: string
  production_job_id: string
  kind: 'inspection' | 'touch'
  month_offset: number
  status: string
  booked_for: string | null
  booked_start: string | null
  booked_end: string | null
}

async function loadFacts(admin: SupabaseClient, link: BookingLinkRow): Promise<CheckupFacts | null> {
  const { data } = await orgDb(admin, link.org_id)
    .from('job_checkups')
    .select('id, production_job_id, kind, month_offset, status, booked_for, booked_start, booked_end')
    .eq('id', link.id)
    .maybeSingle()
  return (data as CheckupFacts | null) ?? null
}

const hm5 = (v: string | null) => (v ? v.slice(0, 5) : null)

export async function loadBookingPageState(admin: SupabaseClient, link: BookingLinkRow | null): Promise<BookingPageState> {
  if (!link) return { state: 'inactive' }
  const settings = await loadCheckupSettings(admin, link.org_id)
  if (!settings.enabled) return { state: 'inactive' }
  const c = await loadFacts(admin, link)
  if (!c || c.kind !== 'inspection') return { state: 'inactive' }
  const { data: job } = await orgDb(admin, link.org_id).from('production_jobs').select('address_text').eq('id', c.production_job_id).maybeSingle()
  const address = ((job as { address_text: string | null } | null)?.address_text ?? '').trim() || null
  const title = checkupLabel(c)
  if (c.status === 'booked' && c.booked_for) return { state: 'booked', address, title, booked: { date: c.booked_for, start: hm5(c.booked_start), end: hm5(c.booked_end) } }
  if (c.status !== 'due') return { state: 'closed', address }
  return { state: 'open', address, title }
}

// ---------------------------------------------------------------------------------------------------------------------
// Busy times + slots
// ---------------------------------------------------------------------------------------------------------------------

type BookedRow = { id: string; booked_for: string; booked_start: string | null; booked_end: string | null }

/** The busy block of a booked checkup: its window, or the whole day when it has no time (we cannot tell when it is). */
function bookedBlock(r: BookedRow, rules: BookingRules, timeZone: string): SlotBusy {
  const s = hm5(r.booked_start)
  const e = hm5(r.booked_end)
  const start = s ? zonedInstant(r.booked_for, s, timeZone) : zonedInstant(r.booked_for, '00:00', timeZone)
  const end = s && e ? zonedInstant(r.booked_for, e, timeZone) : zonedInstant(addDaysYmd(r.booked_for, 1), '00:00', timeZone)
  return { start: start.toISOString(), end: end.toISOString(), bufferAfterMinutes: rules.bufferMinutes }
}

/**
 * The inspector's booked checkups between two company days (other than `excludeId`), or null on a read error. "Theirs" =
 * booked to them, OR booked to nobody while assigned to them (rows booked before `booked_user_id` existed, or the company
 * calendar): those still take the assignee's time.
 */
async function inspectorBookedCheckups(admin: SupabaseClient, orgId: string, inspectorId: string, fromDay: string, toDay: string, excludeId?: string): Promise<BookedRow[] | null> {
  const db = orgDb(admin, orgId)
  const cols = 'id, booked_for, booked_start, booked_end'
  const [mine, unassigned] = await Promise.all([
    db.from('job_checkups').select(cols).eq('status', 'booked').eq('booked_user_id', inspectorId).gte('booked_for', fromDay).lte('booked_for', toDay),
    db.from('job_checkups').select(cols).eq('status', 'booked').is('booked_user_id', null).eq('assigned_user_id', inspectorId).gte('booked_for', fromDay).lte('booked_for', toDay),
  ])
  if (mine.error || unassigned.error) return null
  return [...((mine.data ?? []) as BookedRow[]), ...((unassigned.data ?? []) as BookedRow[])].filter((r) => r.id !== excludeId && !!r.booked_for)
}

/**
 * Everything that makes the inspector busy between two instants, or null when any part cannot be read (fail closed).
 * `excludeCheckupId` = the checkup being booked (its own old time is not "busy"). The calendar is read with the STRICT
 * free/busy (a client without it counts as unreadable).
 */
export async function loadInspectorBusy(
  admin: SupabaseClient,
  orgId: string,
  inspectorId: string,
  window: { from: Date; to: Date },
  opts: { client: CalendarClient; rules: BookingRules; timeZone: string; excludeCheckupId?: string }
): Promise<SlotBusy[] | null> {
  const busy: SlotBusy[] = []
  if (!opts.client.getFreeBusyStrict) return null
  try {
    busy.push(...(await opts.client.getFreeBusyStrict(window.from, window.to)))
  } catch (e) {
    console.error('[checkup booking] calendar free/busy could not be read', e instanceof Error ? e.message : 'unknown')
    return null
  }
  const fromDay = addDaysYmd(ymdInZone(window.from, opts.timeZone), -1)
  const toDay = addDaysYmd(ymdInZone(window.to, opts.timeZone), 1)
  const booked = await inspectorBookedCheckups(admin, orgId, inspectorId, fromDay, toDay, opts.excludeCheckupId)
  if (!booked) return null
  for (const r of booked) busy.push(bookedBlock(r, opts.rules, opts.timeZone))
  const appts = await orgDb(admin, orgId)
    .from('scheduled_appointments')
    .select('scheduled_for, duration_minutes, buffer_after_minutes')
    .eq('closer_user_id', inspectorId)
    .in('status', ['scheduled', 'confirmed'])
    .gte('scheduled_for', new Date(window.from.getTime() - 24 * 3_600_000).toISOString())
    .lte('scheduled_for', window.to.toISOString())
  if (appts.error) return null
  for (const a of (appts.data ?? []) as Array<{ scheduled_for: string; duration_minutes: number | null; buffer_after_minutes: number | null }>) {
    const start = new Date(a.scheduled_for)
    busy.push({ start: start.toISOString(), end: new Date(start.getTime() + (a.duration_minutes || 60) * 60_000).toISOString(), bufferAfterMinutes: a.buffer_after_minutes ?? 0 })
  }
  return busy
}

type Ready = { ok: true; inspectorId: string; rules: BookingRules; timeZone: string; client: CalendarClient } | { ok: false }

/** Who does the visit and whether their calendar can be opened. Anything missing = not available (fail closed). */
async function readyToBook(admin: SupabaseClient, orgId: string, deps: SelfBookingDeps): Promise<Ready> {
  const settings = await loadCheckupSettings(admin, orgId)
  const inspectorId = settings.assigneeUserId
  if (!settings.enabled || !inspectorId) return { ok: false }
  if (!(await canBeInspector(admin, orgId, inspectorId).catch(() => false))) return { ok: false }
  let client: CalendarClient | null = null
  try {
    client = await getClientOf(deps)(admin, inspectorId)
  } catch (e) {
    console.error('[checkup booking] could not open the inspector calendar', e)
  }
  if (!client) return { ok: false }
  return { ok: true, inspectorId, rules: settings.booking, timeZone: await timeZoneOf(admin, orgId, deps), client }
}

export type SlotsResult = { ok: true; days: Array<{ date: string; slots: Array<Pick<BookingSlot, 'start' | 'end'>> }> } | { ok: false; reason: 'unavailable' | 'not_open' }

/** The times this customer may pick right now. */
export async function loadBookingSlots(admin: SupabaseClient, link: BookingLinkRow, deps: SelfBookingDeps = {}): Promise<SlotsResult> {
  const now = deps.now ?? new Date()
  const c = await loadFacts(admin, link)
  if (!c || c.kind !== 'inspection' || c.status !== 'due') return { ok: false, reason: 'not_open' }
  const ready = await readyToBook(admin, link.org_id, deps)
  if (!ready.ok) return { ok: false, reason: 'unavailable' }
  const days = bookingDays(ready.rules, ymdInZone(now, ready.timeZone))
  const window = busyWindow(ready.rules, days, ready.timeZone)
  if (!window) return { ok: true, days: [] }
  const busy = await loadInspectorBusy(admin, link.org_id, ready.inspectorId, window, { client: ready.client, rules: ready.rules, timeZone: ready.timeZone, excludeCheckupId: c.id })
  if (!busy) return { ok: false, reason: 'unavailable' }
  const out = availableSlots({ rules: ready.rules, timeZone: ready.timeZone, now, busy })
  return { ok: true, days: out.map((d) => ({ date: d.date, slots: d.slots.map((s) => ({ start: s.start, end: s.end })) })) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Book
// ---------------------------------------------------------------------------------------------------------------------

export type BookResult =
  | { ok: true; booked: BookedWhen; already: boolean }
  | { ok: false; reason: 'already_booked'; booked: BookedWhen }
  | { ok: false; reason: 'closed' | 'unavailable' | 'taken' | 'bad_time' }

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * The customer picked a time. Checked again on the server (someone may have taken it since the page loaded), booked through
 * `scheduleCheckup` (customer action: `updated_by` NULL, `customer_booked_at` stamped), put on the inspector's own calendar
 * or undone. A double tap / retry of the same time is one booking; another time once booked answers `already_booked`.
 *
 * Two customers taking overlapping times at once: after committing, a booking that now overlaps ANY other booked checkup of
 * the inspector undoes itself (symmetric: both may yield, never both stay). Anything that overlapped before the commit was
 * already refused by the pre-check, so an overlap seen afterwards is a booking that landed in between.
 */
export async function bookFromLink(
  admin: SupabaseClient,
  link: BookingLinkRow,
  pick: { date: unknown; start: unknown },
  deps: SelfBookingDeps & { sleep?: (ms: number) => Promise<void>; schedule?: typeof scheduleCheckup } = {}
): Promise<BookResult> {
  const now = deps.now ?? new Date()
  const sleep = deps.sleep ?? realSleep
  const schedule = deps.schedule ?? scheduleCheckup
  const orgId = link.org_id
  const c = await loadFacts(admin, link)
  if (!c || c.kind !== 'inspection' || (c.status !== 'due' && c.status !== 'booked')) return { ok: false, reason: 'closed' }
  const date = typeof pick.date === 'string' ? pick.date : ''
  const start = typeof pick.start === 'string' ? pick.start : ''
  const bookedNow = (f: CheckupFacts): BookedWhen => ({ date: f.booked_for as string, start: hm5(f.booked_start), end: hm5(f.booked_end) })
  if (c.status === 'booked' && c.booked_for) {
    const same = c.booked_for === date && hm5(c.booked_start) === start
    return same ? { ok: true, booked: bookedNow(c), already: true } : { ok: false, reason: 'already_booked', booked: bookedNow(c) }
  }

  const ready = await readyToBook(admin, orgId, deps)
  if (!ready.ok) return { ok: false, reason: 'unavailable' }
  const { rules, timeZone, inspectorId, client } = ready
  // The time must be one the page could have offered: an allowed day, on the slot grid, far enough ahead.
  if (!bookingDays(rules, ymdInZone(now, timeZone)).includes(date)) return { ok: false, reason: 'bad_time' }
  const slot = daySlots(rules, date, timeZone).find((s) => s.start === start)
  if (!slot || !slotStartsInTime(slot, now, rules.bufferMinutes)) return { ok: false, reason: 'bad_time' }

  const window = busyWindow(rules, [date], timeZone) as { from: Date; to: Date }
  const busy = await loadInspectorBusy(admin, orgId, inspectorId, window, { client, rules, timeZone, excludeCheckupId: c.id })
  if (!busy) return { ok: false, reason: 'unavailable' }
  if (slotIsBusy(slot, busy, rules.bufferMinutes)) return { ok: false, reason: 'taken' }

  const scheduleDeps: ScheduleDeps = { now, timeZone, ownCalendarOnly: true, getClient: async () => client }
  const res = await schedule(admin, orgId, c.id, { mode: 'book', date, startTime: slot.start, endTime: slot.end, userId: inspectorId, refuseIfBooked: true }, null, scheduleDeps)
  if (!res.ok) {
    if (res.code === 'already_booked') {
      const again = await loadFacts(admin, link)
      if (again?.status === 'booked' && again.booked_for) return { ok: false, reason: 'already_booked', booked: bookedNow(again) }
    }
    if (res.status === 400 && /closed/i.test(res.error)) return { ok: false, reason: 'closed' }
    return { ok: false, reason: 'taken' }
  }
  const mine: BookedWhen = { date, start: slot.start, end: slot.end }
  const stillMine = (f: CheckupFacts | null) => !!f && f.status === 'booked' && f.booked_for === date && hm5(f.booked_start) === slot.start

  /**
   * Take the booking back (cancel through the one writer), one retry. If it cannot be taken back the booking STANDS, so the
   * customer is told the truth ("booked"), never "not booked"; the office sees it on Checkups (and why, in the log).
   */
  const undoOrStand = async (why: 'taken' | 'unavailable'): Promise<BookResult> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await schedule(admin, orgId, c.id, { mode: 'cancel' }, null, scheduleDeps).catch((e) => {
        console.error('[checkup booking] undo threw', e)
        return null
      })
      if (out?.ok) return { ok: false, reason: why }
    }
    console.error(`[checkup booking] COULD NOT UNDO a customer booking (${why}); it stands and needs a person`, { orgId, checkupId: c.id })
    const f = await loadFacts(admin, link)
    if (stillMine(f)) {
      // An overlap is flagged where staff see it (Jobs → Checkups, on the booked visit); the next booking change clears it.
      // ('unavailable' = not on the calendar: the calendar result already says so in the same place.)
      await orgDb(admin, orgId).from('job_checkups').update(why === 'taken' ? { customer_booked_at: now.toISOString(), calendar_error: CHECKUP_OVERLAP_FLAG } : { customer_booked_at: now.toISOString() }).eq('id', c.id)
      return { ok: true, booked: mine, already: false }
    }
    return { ok: false, reason: why }
  }

  // 'pending' = another tap of this same booking is writing the calendar event now. Wait for it to settle; report booked only
  // once the row is committed booked to this time AND its event is on the calendar (or it is still being written).
  if (res.calendar === 'pending') {
    for (let i = 0; i < 10; i++) {
      await sleep(300)
      const { data } = await orgDb(admin, orgId).from('job_checkups').select('status, booked_for, booked_start, calendar_event_id, calendar_error, calendar_lease_at').eq('id', c.id).maybeSingle()
      const f = data as { status: string; booked_for: string | null; booked_start: string | null; calendar_event_id: string | null; calendar_error: string | null; calendar_lease_at: string | null } | null
      if (!f || f.status !== 'booked' || f.booked_for !== date || hm5(f.booked_start) !== slot.start) return { ok: false, reason: 'unavailable' }
      if (f.calendar_event_id && !f.calendar_error) return { ok: true, booked: mine, already: true }
      if (!f.calendar_lease_at) return { ok: false, reason: 'unavailable' } // the other tap finished without an event (and undoes it)
    }
    return { ok: true, booked: mine, already: true } // still being written by the other tap; the booking is committed to this time
  }
  if (res.calendar !== 'synced') {
    console.error('[checkup booking] not on the inspector calendar; undoing the booking', res.warning)
    return undoOrStand('unavailable')
  }

  // Also for 'unchanged' (a second tap of this same booking): it must reach the same answer as the first tap.
  const others = await inspectorBookedCheckups(admin, orgId, inspectorId, date, date, c.id)
  if (!others) return undoOrStand('unavailable')
  if (slotIsBusy(slot, others.map((o) => bookedBlock(o, rules, timeZone)), rules.bufferMinutes)) return undoOrStand('taken')
  if (res.booking === 'booked') await orgDb(admin, orgId).from('job_checkups').update({ customer_booked_at: now.toISOString() }).eq('id', c.id)
  return { ok: true, booked: mine, already: res.booking !== 'booked' }
}
