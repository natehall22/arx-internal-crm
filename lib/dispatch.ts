/**
 * Dispatch = the Schedule's day view by crew (pure, client-safe). It has NO loader and NO writer of its own:
 *   - rows come from the screens' own APIs: GET /api/ops/install-schedule (trade crews + the to-be-scheduled queue) and, for companies
 *     with service plans, GET /api/ops/visits;
 *   - a move posts to the screens' own write routes through lib/dispatch-week.ts `moveRequests` (the one request builder for Day,
 *     Week and Month): /api/ops/install-schedule/assign (→ assignInstallTradeAsStaff) or /api/ops/visits/[id] (→ applyVisitAction).
 * Days are the company's calendar days (bare YYYY-MM-DD), so the arithmetic here cannot be shifted by DST.
 */
import { daysBetweenDateOnly } from '@/lib/schedule-window'
import { lotHeading, lotLabel, type LotHead } from '@/lib/properties'
import { DEFAULT_CREW_DAY_HOURS } from '@/lib/crew-day'
import { calendarDaySpan, installDaysOrDefault } from '@/lib/job-trades'
import { addDaysYmd, isYmd, ymdInZone } from '@/lib/service-plans'

export const UNASSIGNED = 'unassigned'

/** The day on screen: the asked day when it is a real YYYY-MM-DD, else today in the company's time zone. */
export function dispatchDay(asked: string | null | undefined, now: Date, timeZone: string): string {
  if (asked && isYmd(asked) && addDaysYmd(asked, 0) === asked) return asked
  return ymdInZone(now, timeZone)
}

/** Hours a trade takes ON `day`: `install_days` is a share of the company's crew day (8h: ½ = 4, 1½ = 8 then 4). 0 = not on that day. */
export function tradeHoursOn(start: string, installDays: unknown, day: string, dayHours = DEFAULT_CREW_DAY_HOURS): number {
  const index = daysBetweenDateOnly(start, day)
  if (index < 0 || index >= calendarDaySpan(installDays)) return 0
  return Math.min(1, installDaysOrDefault(installDays) - index) * dayHours
}

export type CrewLoad = { planned: number; unknown: number; over: number; free: number; pct: number; label: string; freeLabel: string }

const h = (n: number) => `${Math.round(n * 100) / 100}h`

/** `hours` of each card in one crew's column; null = nobody set hours for it (never counted as zero work). */
export function crewLoad(hours: ReadonlyArray<number | null>, dayHours = DEFAULT_CREW_DAY_HOURS): CrewLoad {
  const planned = hours.reduce<number>((a, n) => a + (n ?? 0), 0)
  const unknown = hours.filter((n) => n === null).length
  const over = Math.max(0, planned - dayHours)
  const free = Math.max(0, dayHours - planned)
  return {
    planned,
    unknown,
    over,
    free,
    pct: Math.min(100, Math.round((planned / dayHours) * 100)),
    label: `${h(planned)} planned${unknown ? ` · ${unknown} with no hours` : ''}`,
    freeLabel: over > 0 ? `${h(over)} over` : unknown ? `up to ${h(free)} free` : free === 0 ? 'Full' : `${h(free)} free`,
  }
}

export type CapacityTone = 'fits' | 'over'
/** One scale for every capacity bar: over the hours = over; anything up to a full day, full included, fits. */
export function capacityTone(planned: number, capacity: number): CapacityTone {
  return planned > capacity ? 'over' : 'fits'
}

export type DispatchTone = 'waiting' | 'scheduled' | 'on_site' | 'done' | 'skipped'

export type DispatchCard = {
  /** `wo:<id>` or `visit:<id>`. */
  key: string
  id: string
  kind: 'trade' | 'visit'
  /** UNASSIGNED, a crew (sub) id, or `person:<userId>` for a visit that is a person's own step. */
  column: string
  columnName: string | null
  jobId: string | null
  /** null = no hours set. */
  hours: number | null
  /** 'HH:MM' or null. A visit's = its arrival window start (company-zone wall clock). */
  time: string | null
  /** A visit's arrival window end ('HH:MM'); absent / null = no window. */
  timeEnd?: string | null
  /** An Emergency visit: red badge, first in Not assigned. */
  emergency?: boolean
  /** A still-to-do visit with no window that was moved / rolled, or an Emergency: the card says "Set a time". */
  needsTime?: boolean
  where: string
  /** A builder's lot: "Lot 204" leads the card on every view, the development and builder under it. Absent = an ordinary job. */
  lot?: LotHead
  /** Gate / access notes of the property. */
  access?: string
  what: string
  status: string
  tone: DispatchTone
  /** Why it cannot change crew; null = it can. */
  locked: string | null
  note: string | null
  /** The trade's first day; null = not on the schedule yet (the queue). */
  start: string | null
  installDays: number
  customerName: string | null
  address: string | null
  workOrderNumber: string | null
  /** The row's own status as read (what an Undo puts back). */
  rawStatus?: string
  routePosition?: number
  /** A visit's trade slug (its crew must do it, as for a job). */
  trade?: string
  /** A visit's customer phone (a job's is read by its own panel). */
  phone?: string
  /** A visit's saved property pin (a job's is read by its own panel). */
  lat?: number
  lng?: number
}

export type ScheduledTradeRow = {
  id: string
  job_id: string
  job_number: string
  trade: string
  customer_name: string | null
  address_text: string | null
  lot_label?: string | null
  /** The development and lot number of a builder's lot. */
  community?: string | null
  lot?: string | null
  access_notes?: string | null
  scheduled_date: string
  scheduled_time_start: string | null
  install_days: number
  /** null = dated, no crew yet (shown under Not assigned with its day). */
  assigned_sub_id: string | null
  status: string
}

export type QueueTradeRow = {
  id: string
  job_id: string
  job_number: string
  trade: string
  customer_name: string | null
  address_text: string | null
  lot_label?: string | null
  /** The development and lot number of a builder's lot. */
  community?: string | null
  lot?: string | null
  access_notes?: string | null
  job_status: string
  /** A length already on the trade (an estimate); absent = 1 day. */
  install_days?: number | null
}

export type DayVisitRow = {
  id: string
  workOrderNumber: string | null
  planName: string
  stepLabel: string | null
  step: string
  status: string
  scheduledDate: string
  /** The visit's trade slug (weather warnings). */
  trade?: string
  customerName: string | null
  address: string | null
  /** The development and lot number of a builder's lot. */
  community?: string | null
  lot?: string | null
  /** Gate / access notes, when the viewer may see them. */
  accessNotes?: string | null
  customerPhone?: string | null
  lat?: number | null
  lng?: number | null
  subId: string | null
  subName: string | null
  userId: string | null
  userName: string | null
  estimatedHours?: number | null
  /** The saved stop number on its crew's day (what the crew page and the printed sheet sort by). */
  routePosition?: number | null
  /** Arrival window ('HH:MM', company zone) and Emergency; absent before migration 202612220210 = any time, not an emergency. */
  arriveStart?: string | null
  arriveEnd?: string | null
  emergency?: boolean
  /** Sits on another day than planned / times rolled (a move clears the window). */
  moved?: boolean
  rolls?: number
}

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : s)
const DONE = 'Done work stays with its crew'
export const STARTED = 'Work has started: change it on the job'
const PAST_DAY = 'Go to today or later to schedule it'
const SKIPPED = 'Skipped visits are not moved'
const PERSONS_VISIT = 'This visit is a person’s, not a crew’s'

/** A locked card's reason in the few words shown on it (the one mapping). An unmapped reason is shown as it is. */
const LOCK_LABELS: Record<string, string> = {
  [DONE]: 'Done: can’t move',
  [STARTED]: 'Started: can’t move',
  [PAST_DAY]: 'Past day: move to today or later',
  [SKIPPED]: 'Skipped: can’t move',
  [PERSONS_VISIT]: 'Person’s visit: can’t move',
}
export const lockLabel = (reason: string) => LOCK_LABELS[reason] ?? reason

export const NEEDS_CREW = 'Needs crew'
/** A trade with a day and no crew, not finished or started: every view shows the amber "Needs crew" chip for it. */
export function needsCrew(card: Pick<DispatchCard, 'kind' | 'column' | 'start' | 'tone'>): boolean {
  return card.kind === 'trade' && card.column === UNASSIGNED && Boolean(card.start) && card.tone !== 'done' && card.tone !== 'on_site'
}

const lotOf = (row: { community?: string | null; lot?: string | null }, builder: string | null): { lot?: LotHead } => {
  const lot = lotHeading(row, builder)
  return lot ? { lot } : {}
}
/** Lots sort by development, then lot number (as a builder walks them), not by the lot-first label. */
const placeKey = (c: DispatchCard) => (c.lot ? [c.lot.under, c.lot.lead].filter(Boolean).join(' ') : c.where)

export function dispatchCards(input: {
  day: string
  today: string
  scheduled: readonly ScheduledTradeRow[]
  queue: readonly QueueTradeRow[]
  visits: readonly DayVisitRow[]
  tradeLabel: (slug: string) => string
  dayHours?: number
}): DispatchCard[] {
  const { day, today, tradeLabel } = input
  const out: DispatchCard[] = []
  for (const t of input.scheduled) {
    const hours = tradeHoursOn(t.scheduled_date, t.install_days, day, input.dayHours)
    if (!hours) continue
    const tone: DispatchTone = t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'on_site' : 'scheduled'
    const span = calendarDaySpan(t.install_days)
    out.push({
      key: `wo:${t.id}`, id: t.id, kind: 'trade', column: t.assigned_sub_id ?? UNASSIGNED, columnName: null, jobId: t.job_id, hours,
      time: t.install_days === 0.5 && t.scheduled_time_start ? t.scheduled_time_start.slice(0, 5) : null,
      where: t.lot_label || t.address_text || t.customer_name || t.job_number,
      ...lotOf(t, t.customer_name),
      ...(t.access_notes ? { access: t.access_notes } : {}),
      what: [tradeLabel(t.trade), t.job_number].filter(Boolean).join(' · '),
      // ONE status rule for every view (Week, Month, Day, Not assigned): a dated trade with no crew is "Needs crew" (`needsCrew`).
      status: tone === 'done' ? 'Done' : tone === 'on_site' ? 'On site' : t.assigned_sub_id ? 'Scheduled' : NEEDS_CREW, tone,
      locked: tone === 'done' ? DONE : tone === 'on_site' ? STARTED : null,
      note: span > 1 ? `Day ${daysBetweenDateOnly(t.scheduled_date, day) + 1} of ${span} · moving it moves both days` : null,
      start: t.scheduled_date, installDays: t.install_days, customerName: t.customer_name, address: t.address_text, workOrderNumber: null, rawStatus: t.status,
    })
  }
  for (const t of input.queue) {
    out.push({
      key: `wo:${t.id}`, id: t.id, kind: 'trade', column: UNASSIGNED, columnName: null, jobId: t.job_id, hours: null, time: null,
      where: t.lot_label || t.address_text || t.customer_name || t.job_number,
      ...lotOf(t, t.customer_name),
      ...(t.access_notes ? { access: t.access_notes } : {}),
      what: [tradeLabel(t.trade), t.job_number].filter(Boolean).join(' · '),
      status: sentence(t.job_status), tone: 'waiting',
      locked: day < today ? PAST_DAY : null,
      note: null, start: null, installDays: installDaysOrDefault(t.install_days), customerName: t.customer_name, address: t.address_text, workOrderNumber: null,
    })
  }
  for (const v of input.visits) {
    if (v.status === 'cancelled' || v.scheduledDate !== day) continue
    const tone: DispatchTone = v.status === 'completed' ? 'done' : v.status === 'skipped' ? 'skipped' : v.subId || v.userId ? 'scheduled' : 'waiting'
    const person = !v.subId && v.userId ? v.userId : null
    out.push({
      trade: v.trade, key: `visit:${v.id}`, id: v.id, kind: 'visit', column: v.subId ?? (person ? `person:${person}` : UNASSIGNED), columnName: v.subId ? v.subName : person ? (v.userName ?? 'Staff') : null,
      jobId: null, hours: tone === 'skipped' ? 0 : (v.estimatedHours ?? null), time: v.arriveStart && v.arriveEnd ? v.arriveStart : null,
      ...(v.arriveStart && v.arriveEnd ? { timeEnd: v.arriveEnd } : {}), ...(v.emergency ? { emergency: true } : {}),
      // "Set a time": a still-to-do visit with no window that was moved or rolled (a day change clears it), or an Emergency (a one-off's
      // plan moves with its visit, so `moved` alone misses it; an emergency with no time is exactly when one matters).
      ...((v.moved || (v.rolls ?? 0) > 0 || v.emergency) && !(v.arriveStart && v.arriveEnd) && v.status === 'scheduled' ? { needsTime: true } : {}),
      where: lotLabel(v.community ? v : null) || v.address || v.customerName || 'Visit',
      ...lotOf(v, v.customerName),
      ...(v.accessNotes ? { access: v.accessNotes } : {}),
      ...(v.customerPhone ? { phone: v.customerPhone } : {}),
      ...(v.lat != null && v.lng != null ? { lat: v.lat, lng: v.lng } : {}),
      what: [v.step !== 'service' && v.stepLabel ? v.stepLabel : null, v.planName].filter(Boolean).join(' · '),
      status: tone === 'done' ? 'Done' : tone === 'skipped' ? 'Skipped' : tone === 'waiting' ? 'Needs a crew' : 'Scheduled', tone,
      locked: tone === 'done' ? DONE : tone === 'skipped' ? SKIPPED : person ? PERSONS_VISIT : null,
      note: null, start: v.scheduledDate, installDays: 1, customerName: v.customerName, address: v.address, workOrderNumber: v.workOrderNumber,
      ...(v.routePosition ? { routePosition: v.routePosition } : {}),
    })
  }
  // The saved stop order first, as the crew's page and sheet number it; what has no number (job trades) follows, by time.
  return out.sort((a, b) => (a.routePosition ?? 10_000) - (b.routePosition ?? 10_000) || (a.time ?? '99').localeCompare(b.time ?? '99') || placeKey(a).localeCompare(placeKey(b), undefined, { numeric: true }) || a.key.localeCompare(b.key))
}

export type DispatchColumn = { id: string; name: string; droppable: boolean; cards: DispatchCard[] }

/**
 * Active crews in their list order, then anyone else holding work that day (a turned-off crew, a person's visit), then
 * "Not assigned". Nothing on the day is ever dropped for lack of a column.
 */
export function dispatchColumns(crews: ReadonlyArray<{ id: string; name: string }>, cards: readonly DispatchCard[]): DispatchColumn[] {
  const cols: DispatchColumn[] = crews.map((c) => ({ id: c.id, name: c.name, droppable: true, cards: [] }))
  const byId = new Map(cols.map((c) => [c.id, c]))
  const waiting: DispatchColumn = { id: UNASSIGNED, name: 'No crew yet', droppable: false, cards: [] }
  for (const card of cards) {
    let col = card.column === UNASSIGNED ? waiting : byId.get(card.column)
    if (!col) {
      col = { id: card.column, name: card.columnName ?? 'Inactive crew', droppable: false, cards: [] }
      byId.set(col.id, col)
      cols.push(col)
    }
    col.cards.push(card)
  }
  // Emergencies first in Not assigned (stable: the rest keep their order).
  waiting.cards.sort((a, b) => Number(!!b.emergency) - Number(!!a.emergency))
  return [...cols, waiting]
}

/** May this card go to that crew? (Same crew = nothing to do, so a second drop sends nothing.) */
export function canMoveTo(card: DispatchCard, crewId: string, crews: ReadonlyArray<{ id: string }>): boolean {
  return !card.locked && card.column !== crewId && crews.some((c) => c.id === crewId)
}

/** What happened to the crew's calendar invite, from the assign route's answer (the Board and Dispatch say it the same way). */
export function assignOutcomeMessage(body: { calendar?: string; subNotified?: boolean; quiet?: boolean } | null | undefined, crewName: string): { message: string; tone: 'success' | 'warning' } {
  if (body?.quiet && (body.calendar === 'synced' || body.calendar === 'none' || body.calendar === 'pending')) return { message: `Scheduled with ${crewName}.`, tone: 'success' }
  if (body?.quiet && body.calendar === 'failed') return { message: `Scheduled with ${crewName}, but their calendar did not update and may still show the old day.`, tone: 'warning' }
  if (body?.calendar === 'synced') {
    // A synced event only reaches the sub if they are an attendee on it, which requires a scheduling email on file.
    return body.subNotified
      ? { message: `Scheduled — ${crewName} was emailed the calendar invite.`, tone: 'success' }
      : { message: `Scheduled, but ${crewName} was not notified — add a scheduling email to their record to send install invites.`, tone: 'warning' }
  }
  if (body?.calendar === 'no_token') return { message: 'Job scheduled — no calendar invite was sent because the scheduling user hasn’t connected a calendar.', tone: 'warning' }
  if (body?.calendar === 'failed') return { message: 'Job scheduled, but the calendar invite failed to send.', tone: 'warning' }
  return { message: 'Job scheduled.', tone: 'success' }
}

/** The days of a booking on which the crew's shared calendar already shows busy (warn, never block). */
export function busyDatesInRange(busy: ReadonlySet<string> | undefined, startIso: string, installDays: unknown): string[] {
  if (!busy || busy.size === 0) return []
  return Array.from({ length: calendarDaySpan(installDays) }, (_, i) => addDaysYmd(startIso, i)).filter((d) => busy.has(d))
}
