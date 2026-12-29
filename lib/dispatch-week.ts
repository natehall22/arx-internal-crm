/**
 * Schedule → Week, Month and the Day view's moves (pure, client-safe). Built on lib/dispatch.ts (cards, crew load) and, like
 * it, has NO loader and NO writer of its own:
 *   - rows come from GET /api/ops/install-schedule (trade crews + the to-be-scheduled tray) and, for companies with service
 *     plans, GET /api/ops/visits;
 *   - a move posts to the existing writers only: /api/ops/install-schedule/assign (→ assignInstallTradeAsStaff), and for a visit
 *     /api/ops/visits/[id] `move` (day) and `assign` (crew) (→ applyVisitAction). Undo posts the same writers back (a trade that
 *     came off the tray goes back through /api/ops/install-schedule/unassign). Permission checks, the move log
 *     (`work_order_moves`) and the job / plan history are written by those functions.
 * Unassigned work has ONE home on every view: the "Not assigned" tray on the right (never a crew row).
 * Days are the company's calendar days (bare YYYY-MM-DD): no clock math, so DST cannot shift a column.
 */
import { DEFAULT_CREW_DAY_HOURS } from '@/lib/crew-day'
import { STATES } from '@/lib/jobber-import/values'
import { capacityTone, crewLoad, dispatchCards, UNASSIGNED, type CrewLoad, type DayVisitRow, type DispatchCard, type QueueTradeRow, type ScheduledTradeRow } from '@/lib/dispatch'
import { calendarDaySpan, installDaysOrDefault, type InstallDays } from '@/lib/job-trades'
import { subServicesMatchTrade } from '@/lib/org-trades'
import { addDaysYmd, daysBetweenYmd, weekdayOfYmd } from '@/lib/service-plans'
import { lastWorkDay, papersRefuse, papersWarning, type CrewPapers } from '@/lib/trade-papers'

export const WEEK_LENGTH = 7
/** Monday: the week start when the company has not picked one (Settings → Crews & subcontractors). */
export const DEFAULT_WEEK_START_DAY = 1

/** The first day of the week holding `day`, for a week that starts on `startDay` (0 = Sunday … 6 = Saturday). */
export function weekStartOf(day: string, startDay: number): string {
  return addDaysYmd(day, -((weekdayOfYmd(day) - startDay + 7) % 7))
}

export const isWeekend = (ymd: string): boolean => [0, 6].includes(weekdayOfYmd(ymd))

export function weekDays(start: string): string[] {
  return Array.from({ length: WEEK_LENGTH }, (_, i) => addDaysYmd(start, i))
}

/** The weeks (rows of 7 days) that hold the month of `day`, starting on the company's week start. */
export function monthWeeks(day: string, startDay: number): string[][] {
  const first = `${day.slice(0, 7)}-01`
  const month = first.slice(0, 7)
  const weeks: string[][] = []
  for (let s = weekStartOf(first, startDay); s.slice(0, 7) <= month && weeks.length < 6; s = addDaysYmd(s, 7)) weeks.push(weekDays(s))
  return weeks
}

/** The first day of the month next to `day`'s (dir ±1). */
export function shiftMonth(day: string, dir: number): string {
  const [y, m] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + dir, 1, 12)).toISOString().slice(0, 10)
}

/** A card placed on a run of days: one bar per booking, spanning the days it covers inside the run. */
export type DayBar = {
  card: DispatchCard
  /** Column index where the bar starts inside the run, and how many columns it covers. */
  col: number
  span: number
  /** The booking starts before / runs past the days on screen. */
  clippedStart: boolean
  clippedEnd: boolean
  lane: number
}

export type WeekRow = {
  /** A crew id, `person:<id>` or an inactive crew id. Never UNASSIGNED: that work lives in the tray. */
  id: string
  name: string
  /** An active crew: may take a drop. */
  droppable: boolean
  bars: DayBar[]
  lanes: number
  /** Each day's cards (a multi-day booking is in every day it covers): capacity and the phone list read these. */
  byDay: DispatchCard[][]
}

/** Every scheduled card on each of `days` (a 2-day crew is in both days, as the same card). The undated tray is {@link trayCards}. */
export function cardsByDay(input: {
  days: readonly string[]
  today: string
  scheduled: readonly ScheduledTradeRow[]
  visits: readonly DayVisitRow[]
  tradeLabel: (slug: string) => string
  dayHours?: number
}): Map<string, DispatchCard[]> {
  const byDay = new Map<string, DispatchCard[]>()
  for (const day of input.days) {
    byDay.set(day, dispatchCards({ day, today: input.today, scheduled: input.scheduled, queue: [], visits: input.visits, tradeLabel: input.tradeLabel, dayHours: input.dayHours }))
  }
  return byDay
}

/** Sold / ready trade work with no day yet (dispatchCards' own queue cards). */
export function trayCards(queue: readonly QueueTradeRow[], today: string, tradeLabel: (slug: string) => string): DispatchCard[] {
  return dispatchCards({ day: today, today, scheduled: [], queue, visits: [], tradeLabel })
}

/** Bars for the cards over a run of days: a multi-day booking is ONE bar; overlapping bars get their own lane. */
export function barsFor(days: readonly string[], byDay: ReadonlyArray<readonly DispatchCard[]>): { bars: DayBar[]; lanes: number } {
  const seen = new Map<string, { first: number; last: number; card: DispatchCard }>()
  byDay.forEach((cards, i) => {
    for (const card of cards) {
      const s = seen.get(card.key)
      if (s) s.last = i
      else seen.set(card.key, { first: i, last: i, card })
    }
  })
  const bars: DayBar[] = Array.from(seen.values()).map(({ first, last, card }) => {
    const startIdx = card.start ? daysBetweenYmd(days[0], card.start) : first
    const endIdx = card.start && card.kind === 'trade' ? startIdx + calendarDaySpan(card.installDays) - 1 : last
    return { card, col: first, span: last - first + 1, clippedStart: startIdx < first, clippedEnd: endIdx > last, lane: 0 }
  })
  bars.sort((a, b) => a.col - b.col || b.span - a.span || (a.card.time ?? '99').localeCompare(b.card.time ?? '99') || a.card.where.localeCompare(b.card.where, undefined, { numeric: true }) || a.card.key.localeCompare(b.card.key))
  const laneEnds: number[] = []
  for (const bar of bars) {
    let lane = laneEnds.findIndex((end) => end < bar.col)
    if (lane === -1) {
      lane = laneEnds.length
      laneEnds.push(bar.col + bar.span - 1)
    } else laneEnds[lane] = bar.col + bar.span - 1
    bar.lane = lane
  }
  return { bars, lanes: Math.max(1, laneEnds.length) }
}

/**
 * Week rows: active crews in list order, then anyone else holding work this week (a turned-off crew, a person's own visit).
 * `noCrewLane` adds the "No crew yet" row first: work with a day and no crew.
 */
export function weekRows(crews: ReadonlyArray<{ id: string; name: string }>, days: readonly string[], byDay: Map<string, DispatchCard[]>, noCrewLane = false): WeekRow[] {
  const rows: WeekRow[] = crews.map((c) => ({ id: c.id, name: c.name, droppable: true, bars: [], lanes: 1, byDay: days.map(() => []) }))
  if (noCrewLane) rows.unshift({ id: UNASSIGNED, name: 'No crew yet', droppable: true, bars: [], lanes: 1, byDay: days.map(() => []) })
  const byId = new Map(rows.map((r) => [r.id, r]))
  days.forEach((day, i) => {
    for (const card of byDay.get(day) ?? []) {
      if (card.column === UNASSIGNED && !noCrewLane) continue
      let row = byId.get(card.column)
      if (!row) {
        row = { id: card.column, name: card.columnName ?? 'Inactive crew', droppable: false, bars: [], lanes: 1, byDay: days.map(() => []) }
        byId.set(row.id, row)
        rows.push(row)
      }
      row.byDay[i].push(card)
    }
  })
  for (const row of rows) Object.assign(row, barsFor(days, row.byDay))
  return rows
}

/** Hours a card takes on `day`: a trade's share of the crew day (½ = 4 of 8; day 2 of 1½ = 4), a visit's own hours (null = unknown). */
export function hoursOnDay(card: DispatchCard, day: string, dayHours = DEFAULT_CREW_DAY_HOURS): number | null {
  if (card.kind === 'visit') return !card.start || card.start === day ? card.hours : 0
  const start = card.start ?? day
  const index = daysBetweenYmd(start, day)
  if (index < 0 || index >= calendarDaySpan(card.installDays)) return 0
  return Math.min(1, installDaysOrDefault(card.installDays) - index) * dayHours
}

/** One crew-day's load (hours planned vs the company's crew day). */
export function cellLoad(cards: readonly DispatchCard[], day: string, dayHours = DEFAULT_CREW_DAY_HOURS): CrewLoad {
  return crewLoad(cards.map((c) => hoursOnDay(c, day, dayHours)), dayHours)
}

export type DayTone = 'fits' | 'over' | 'empty'

/**
 * A whole day across every crew (the month dot): over = any active crew over its crew day, or more planned than all crews
 * hold; near = 80% or more of all crews' hours; fits otherwise; empty = nothing on the day. Work with no crew counts toward
 * the day's total, not toward a crew.
 */
export function dayTone(cards: readonly DispatchCard[], day: string, crewIds: readonly string[], dayHours = DEFAULT_CREW_DAY_HOURS): { tone: DayTone; planned: number; capacity: number; spare: number; /** Of `planned`, the hours with a day and no crew. */ crewless: number; /** Crews over their own crew day. */ crewsOver: number; /** Items nobody set hours for: in no hours figure, never counted as room. */ unknown: number } {
  const capacity = crewIds.length * dayHours
  const crewsOver = crewIds.filter((id) => cellLoad(cards.filter((c) => c.column === id), day, dayHours).over > 0).length
  const planned = cards.reduce((a, c) => a + (hoursOnDay(c, day, dayHours) ?? 0), 0)
  const spare = Math.max(0, capacity - planned)
  const crewless = cards.filter((c) => c.column === UNASSIGNED).reduce((a, c) => a + (hoursOnDay(c, day, dayHours) ?? 0), 0)
  const tone: DayTone = cards.length === 0 ? 'empty' : crewsOver ? 'over' : capacityTone(planned, capacity)
  const unknown = cards.filter((c) => hoursOnDay(c, day, dayHours) === null).length
  return { tone, planned, capacity, spare, crewless, crewsOver, unknown }
}

export type DropTarget = {
  /** The day the card was picked up from (a multi-day bar keeps its offset: grab day 2, drop on Thu → it starts Wed). */
  fromDay: string | null
  day: string
  /** The crew it goes to; null = keep its crew, or stay without one. */
  crew: string | null
}

/** Where a booking would start after the drop. */
export function newStartFor(card: DispatchCard, t: DropTarget): string {
  if (card.kind !== 'trade' || !card.start || !t.fromDay) return t.day
  return addDaysYmd(t.day, -Math.max(0, daysBetweenYmd(card.start, t.fromDay)))
}

/** The one refusal for booking onto a past day (the boards, and the staff door on the server). */
export const DAY_PASSED = 'That day has passed'

const crewOf = (card: DispatchCard, t: DropTarget) => t.crew ?? card.column

/** Why this drop can't happen (plain words), or null. A drop onto the place it already is returns 'same' (nothing to send). */
export function dropRefusal(card: DispatchCard, t: DropTarget, crews: ReadonlyArray<{ id: string }>, today: string): string | null {
  if (card.locked && !(card.start === null && card.kind === 'trade')) return card.locked
  const crew = crewOf(card, t)
  const keepsNoCrew = t.crew === null && crew === UNASSIGNED
  if (!keepsNoCrew && !crews.some((c) => c.id === crew)) return 'Pick a crew'
  const start = newStartFor(card, t)
  if (start < today) return DAY_PASSED
  if (card.column === crew && card.start === start) return 'same'
  return null
}

const fmt = (n: number) => `${Math.round(n * 100) / 100}h`

export type DropPreview = { ok: boolean; over: number; text: string; /** Red glow for something other than hours (a crew not listed for the trade). Never blocks. */ warn?: boolean }

/**
 * The words a cell shows while a card is held over it ("Fits · 2h spare" / "Over by 2h" / the refusal), counted against the
 * company crew day on every day the booking would cover (the worst day speaks). The card's own hours are not counted twice.
 * `cellCardsOn(day, crew)` = what that crew already has that day.
 */
export function dropPreview(card: DispatchCard, t: DropTarget, cellCardsOn: (day: string, crew: string) => readonly DispatchCard[], crews: ReadonlyArray<{ id: string }>, today: string, dayHours = DEFAULT_CREW_DAY_HOURS): DropPreview {
  const refused = dropRefusal(card, t, crews, today)
  if (refused === 'same') return { ok: false, over: 0, text: 'Already here' }
  if (refused) return { ok: false, over: 0, text: refused }
  const crew = crewOf(card, t)
  const start = newStartFor(card, t)
  if (crew === UNASSIGNED) return { ok: true, over: 0, text: card.start ? 'Moves the day · needs crew' : 'Needs crew' }
  const moved: DispatchCard = { ...card, start, column: crew }
  const span = card.kind === 'trade' ? calendarDaySpan(moved.installDays) : 1
  let worst: CrewLoad | null = null
  for (let i = 0; i < span; i++) {
    const day = addDaysYmd(start, i)
    const others = cellCardsOn(day, crew).filter((c) => c.key !== card.key)
    const load = crewLoad([...others.map((c) => hoursOnDay(c, day, dayHours)), hoursOnDay(moved, day, dayHours)], dayHours)
    if (!worst || load.over > worst.over || (worst.over === 0 && load.free < worst.free)) worst = load
  }
  const w = worst as CrewLoad
  if (w.over > 0) return { ok: true, over: w.over, text: `Over by ${fmt(w.over)}` }
  if (moved.kind === 'visit' && moved.hours === null) return { ok: true, over: 0, text: `No hours set · ${fmt(w.free)} spare` }
  return { ok: true, over: 0, text: w.unknown ? `Fits · up to ${fmt(w.free)} spare` : w.free === 0 ? 'Fits · fills day' : `Fits · ${fmt(w.free)} spare` }
}

/** One colour per preview: amber is a warning that still books (wrong trade, Book asks), red is over hours or refused. */
export const previewTone = (p: DropPreview): 'ok' | 'warn' | 'bad' => (p.warn ? 'warn' : p.ok && p.over === 0 ? 'ok' : 'bad')

/** What a cell says while a card is held over a day off (Week and Month): it still books, and asks on a holiday. */
export const offDayWords = (holiday: unknown): string => (holiday ? 'Holiday · will ask' : 'Weekend')

export type MoveRequest = { url: string; body: Record<string, unknown> }

/**
 * The writes for one drop, in order. A trade is ONE assign (crew and day together; `lengthDays`, else the length already on it,
 * else 1; on a scheduled trade `lengthDays` stretches or shrinks it; no crew = `subId: null`). A visit is `move` (day) and/or
 * `assign` (crew). Every write carries `expect` = where the card was when the board read it, so a change someone else made since
 * is refused, never overwritten. Nothing to change = [] (a second drop on the same place sends nothing).
 */
export function moveRequests(card: DispatchCard, t: DropTarget, lengthDays?: number): MoveRequest[] {
  const start = newStartFor(card, t)
  const crew = crewOf(card, t)
  if (card.kind === 'trade') {
    const length = card.start ? (lengthDays !== undefined && lengthDays !== card.installDays ? lengthDays : null) : (lengthDays ?? card.installDays)
    if (card.column === crew && card.start === start && length === null) return []
    // A crew change on the same day sends no date (a pure reassignment keeps the trade's day, so a stale page never moves it back).
    const date = card.start === start ? {} : { scheduledDate: start }
    // A waiting trade is only checked for still having no day (it may carry an old crew the tray does not show).
    const expect = card.start ? { scheduledDate: card.start, subId: crewOrNull(card.column) } : { scheduledDate: null }
    return [{ url: '/api/ops/install-schedule/assign', body: { workOrderId: card.id, subId: crew === UNASSIGNED ? null : crew, ...date, ...(length === null ? {} : { installDays: length }), expect } }]
  }
  const out: MoveRequest[] = []
  const was = { date: card.start, subId: crewOrNull(card.column) }
  if (card.start !== start) out.push({ url: `/api/ops/visits/${card.id}`, body: { action: 'move', date: start, expect: was } })
  if (card.column !== crew) out.push({ url: `/api/ops/visits/${card.id}`, body: { action: 'assign', subId: crew, expect: { ...was, date: start } } })
  return out
}

const crewOrNull = (id: string | null) => (id && id !== UNASSIGNED && !id.startsWith('person:') ? id : null)

/**
 * The writes that put it back, for the requests that DID land (`applied`, in the order sent), newest first. Each carries
 * `expect`: where the move left it (crew and day). The writer refuses (409 changed_since) if anyone changed it since, so an
 * Undo never overwrites a newer change.
 */
export function undoRequests(card: DispatchCard, applied: readonly MoveRequest[], target: DropTarget): MoveRequest[] {
  const out: MoveRequest[] = []
  const newStart = newStartFor(card, target)
  const newCrew = crewOrNull(crewOf(card, target))
  const oldCrew = crewOrNull(card.column)
  if (card.kind === 'trade') {
    if (!applied.some((r) => r.url === '/api/ops/install-schedule/assign')) return out
    const expect = { scheduledDate: newStart, subId: newCrew }
    // Had a day, and either had a crew or still has none: the same writer puts day, crew and length back.
    if (card.start && (oldCrew || !newCrew)) out.push({ url: '/api/ops/install-schedule/assign', body: { workOrderId: card.id, subId: oldCrew, scheduledDate: card.start, installDays: card.installDays, expect } })
    // Dated but no crew (from Not assigned): back to no crew on its OWN day; the undated tray: back to no day.
    else if (card.start) out.push({ url: '/api/ops/install-schedule/unassign', body: { workOrderId: card.id, keepDate: true, scheduledDate: card.start, ...(card.rawStatus === 'scheduled' ? { status: 'scheduled' } : {}), expect } })
    else out.push({ url: '/api/ops/install-schedule/unassign', body: { workOrderId: card.id, expect } })
    return out
  }
  const moved = applied.some((r) => r.body.action === 'move')
  const assigned = applied.some((r) => r.body.action === 'assign')
  // Where it is now, walked back one write at a time.
  const cur = { date: moved ? newStart : card.start, subId: assigned ? newCrew : oldCrew }
  for (const req of [...applied].reverse()) {
    if (req.body.action === 'assign') {
      out.push({ url: req.url, body: { action: 'assign', subId: oldCrew, expect: { ...cur } } })
      cur.subId = oldCrew
    } else if (req.body.action === 'move' && card.start) {
      out.push({ url: req.url, body: { action: 'move', date: card.start, expect: { ...cur } } })
      cur.date = card.start
    }
  }
  return out
}

export type PostResult = { ok: boolean; status: number; body: Record<string, unknown> | null }

/** Sends the requests one after another and stops at the first refusal. `applied` = the ones that landed (what undo reverses). */
export async function runRequests(reqs: readonly MoveRequest[], post: (req: MoveRequest) => Promise<PostResult>): Promise<{ applied: MoveRequest[]; error: string | null; last: PostResult | null }> {
  const applied: MoveRequest[] = []
  let last: PostResult | null = null
  for (const req of reqs) {
    try {
      last = await post(req)
    } catch {
      return { applied, error: 'Couldn’t reach the server. Check your connection.', last }
    }
    if (!last.ok) return { applied, error: (typeof last.body?.error === 'string' && last.body.error) || 'Couldn’t move it', last }
    applied.push(req)
  }
  return { applied, error: null, last }
}

/** One write at a time per card: a double drop, a second tap or a retry while the first is out sends nothing. */
export function createMoveGate() {
  const busy = new Set<string>()
  return {
    async run<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
      if (busy.has(key)) return null
      busy.add(key)
      try {
        return await fn()
      } finally {
        busy.delete(key)
      }
    },
    busy: (key: string) => busy.has(key),
  }
}

export type TraySort = 'oldest' | 'town' | 'trade'

const ZIP = String.raw`(\s+\d{5}(-\d{4})?)?\s*$`
const STATE_CODE = new RegExp(String.raw`\s*\b([A-Z]{2})\b` + ZIP)
const STATE_NAME = new RegExp(String.raw`(?:^|\s+)(${Object.keys(STATES).sort((a, b) => b.length - a.length).join('|')})` + ZIP, 'i')

/** The state at the end of an address part, as a code, and what is left of the part. A spelled-out name counts when a ZIP
 *  follows it or it is a whole part after street and town ("Washington" alone can be a town). */
function endState(part: string, wholePartCounts: boolean): { state: string | null; rest: string } {
  const code = STATE_CODE.exec(part)
  if (code) return { state: code[1], rest: part.slice(0, code.index).trim() }
  const name = STATE_NAME.exec(part)
  if (name && (name[2] || (wholePartCounts && name.index === 0))) return { state: STATES[name[1].toLowerCase()], rest: part.slice(0, name.index).trim() }
  return { state: null, rest: part }
}

/** Comma-separated parts, without a trailing country and with a ZIP written on its own put back after the state. */
function addressParts(address: string | null | undefined): string[] {
  const parts = (address ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (parts.length > 2 && /^(usa|u\.s\.a\.|united states)$/i.test(parts[parts.length - 1])) parts.pop()
  if (parts.length > 2 && /^\d{5}(-\d{4})?$/.test(parts[parts.length - 1])) parts.splice(-2, 2, parts.slice(-2).join(' '))
  return parts
}

/** The town of an address ("12 Elm St, Concord NC 28025" or "..., Concord, North Carolina 28025" → "Concord"); null when it can't be told. */
export function townOf(address: string | null | undefined): string | null {
  const parts = addressParts(address)
  if (parts.length < 2) return null
  const last = endState(parts[parts.length - 1], parts.length > 2).rest
  return last || (parts.length > 2 ? parts[parts.length - 2] : null)
}

/** The state at the end of an address, as two letters (also from a spelled-out name, or an office address on two lines); null when there is none. */
export function stateOf(address: string | null | undefined): string | null {
  const parts = addressParts(address)
  return parts.length ? endState(parts[parts.length - 1], parts.length > 2).state : null
}

/** Days since a date (sold), never negative; null = unknown. */
export function daysWaiting(soldAt: string | null | undefined, today: string): number | null {
  return soldAt && /^\d{4}-\d{2}-\d{2}/.test(soldAt) ? Math.max(0, daysBetweenYmd(soldAt.slice(0, 10), today)) : null
}

export function sortTray<T extends { card: DispatchCard; soldAt: string | null; trade: string }>(items: readonly T[], by: TraySort): T[] {
  const key = (x: T) => (by === 'town' ? townOf(x.card.address) ?? '\uffff' : by === 'trade' ? x.trade : x.soldAt ?? '\uffff')
  // Emergencies always lead Not assigned, whatever the sort.
  return [...items].sort((a, b) => Number(!!b.card.emergency) - Number(!!a.card.emergency) || key(a).localeCompare(key(b), undefined, { numeric: true }) || (a.soldAt ?? '\uffff').localeCompare(b.soldAt ?? '\uffff') || a.card.key.localeCompare(b.card.key))
}

export type FitCrew = { id: string; name: string; services?: readonly string[] | null; papers?: CrewPapers }

export type BestFit = { crew: string; crewName: string; day: string; free: number }

/**
 * The days a crew is suggested on (0 = Sunday … 6 = Saturday): the usual ones first; an `ask` day only when none of those
 * fits, and then worded as a question. A day in neither list is never suggested. Booking any day by hand stays allowed. A
 * company setting can replace this later.
 */
export const SUGGEST_DAYS: { usual: readonly number[]; ask: readonly number[] } = { usual: [1, 2, 3, 4, 5], ask: [6] }

/** Every date a booking starting on `day` works: a 1½ or 2 day job also takes the next one. */
export function jobDates(card: DispatchCard, day: string): string[] {
  return card.kind === 'trade' && calendarDaySpan(card.installDays) > 1 ? [day, addDaysYmd(day, 1)] : [day]
}

/** The least spare hours a crew has over the job's dates, or null when any date has no room (or holds work with no hours set). */
function roomFor(card: DispatchCard, crew: string, day: string, cellCardsOn: (day: string, crew: string) => readonly DispatchCard[], dayHours: number): number | null {
  const placed: DispatchCard = { ...card, start: day }
  let spare = dayHours
  for (const date of jobDates(card, day)) {
    const needed = card.kind === 'trade' ? (hoursOnDay(placed, date, dayHours) ?? 0) : (card.hours ?? 0)
    const load = cellLoad(cellCardsOn(date, crew).filter((c) => c.key !== card.key), date, dayHours)
    if (load.unknown > 0 || load.free < needed) return null
    spare = Math.min(spare, load.free)
  }
  return spare
}

/**
 * "Best: Landscape Crew A · Thu (3h free)" for a tray card: the soonest start (today or later, from `days`), then the crew with
 * the most spare hours, among crews `matches` accepts (the Board's own rule, `subServicesMatchTrade`) that have room on every
 * date the job works and are not `busy` on their calendar for any of them. A crew-day holding work with no hours set is skipped
 * (never assumed free), and a crew the owner's papers setting would refuse is never offered. Looks at exactly the start days given, any weekday. Pure. null = nobody has room.
 */
export function bestFit(input: {
  card: DispatchCard
  crews: readonly FitCrew[]
  matches: (crew: FitCrew) => boolean
  days: readonly string[]
  today: string
  cellCardsOn: (day: string, crew: string) => readonly DispatchCard[]
  dayHours?: number
  /** The one calendar test (the tray's suggestion, the Month drop, the Move sheet). */
  busy?: (crewId: string, day: string) => boolean
}): BestFit | null {
  const dayHours = input.dayHours ?? DEFAULT_CREW_DAY_HOURS
  const crews = input.crews.filter(input.matches)
  for (const day of input.days) {
    if (day < input.today) continue
    let best: BestFit | null = null
    for (const crew of crews) {
      if (input.busy && jobDates(input.card, day).some((d) => input.busy?.(crew.id, d))) continue
      // Never suggested when the booking would be refused (the owner's papers setting).
      if (input.card.kind === 'trade' && papersRefuse(crew.papers, lastWorkDay(day, input.card.installDays))) continue
      const free = roomFor(input.card, crew.id, day, input.cellCardsOn, dayHours)
      if (free === null) continue
      if (!best || free > best.free) best = { crew: crew.id, crewName: crew.name, day, free }
    }
    if (best) return best
  }
  return null
}

/** `ask` = the job would work an ask day (Saturday): shown as a question; 'full' = no usual-day start fits, 'none' = none is left. */
export type Suggestion = BestFit & { ask?: 'full' | 'none' }

/**
 * The crew and start day to SUGGEST for waiting work (pure): `bestFit` over starts whose every date is a usual day and not a
 * company holiday; only when none fits, over starts that also work an ask day (Saturday). Every date the job works must be one
 * of `days` (its room and calendar were loaded), and no date is ever outside the two lists (Sunday). An ask day is offered only
 * when its week's usual days are all known: the whole week is on screen, or they are past or holidays. null = suggest nothing.
 */
export function suggestFit(input: Parameters<typeof bestFit>[0] & { holidays?: Readonly<Record<string, string>> }): Suggestion | null {
  const bookable = (d: string) => d >= input.today && !input.holidays?.[d]
  const usualDay = (d: string) => SUGGEST_DAYS.usual.includes(weekdayOfYmd(d))
  const askDay = (d: string) => SUGGEST_DAYS.ask.includes(weekdayOfYmd(d))
  const loaded = new Set(input.days)
  const starts = input.days.filter((d) => jobDates(input.card, d).every((x) => loaded.has(x) && bookable(x)))
  const usual = starts.filter((d) => jobDates(input.card, d).every(usualDay))
  const fit = bestFit({ ...input, days: usual })
  if (fit) return fit
  // The usual days of the week that ends at this ask day (the six days before it).
  const weekBefore = (d: string) => Array.from({ length: 6 }, (_, i) => addDaysYmd(d, -(i + 1))).filter(usualDay)
  const known = (d: string) => input.days.length >= WEEK_LENGTH || weekBefore(d).every((w) => !bookable(w))
  const ask = starts.filter((d) => {
    const dates = jobDates(input.card, d)
    return dates.every((x) => usualDay(x) || askDay(x)) && dates.some(askDay) && dates.filter(askDay).every(known)
  })
  const last = bestFit({ ...input, days: ask })
  return last ? { ...last, ask: usual.length ? 'full' : 'none' } : null
}

/**
 * A Month drop, day only (pure). A dated card keeps its crew. A waiting trade gets the crew: among those that fit its trade and
 * are not busy on their calendar, the one with the most free hours that day (`bestFit`); nobody fits = no crew, never refused.
 * Cards dropped together each count what the ones before took.
 */
export function monthDrop(
  cards: readonly DispatchCard[],
  day: string,
  fromDay: string | null,
  input: { crews: readonly FitCrew[]; matches: (card: DispatchCard, crew: FitCrew) => boolean; busy?: (crewId: string, day: string) => boolean; today: string; dayHours?: number; cellCardsOn: (day: string, crew: string) => readonly DispatchCard[] }
): Array<{ card: DispatchCard; target: DropTarget; auto?: boolean }> {
  const taken: DispatchCard[] = []
  return cards.map((card) => {
    if (card.start || card.kind !== 'trade') return { card, target: { fromDay: card.start ? fromDay : null, day, crew: null } }
    const fit = bestFit({ card, crews: input.crews, matches: (c) => input.matches(card, c), busy: input.busy, days: [day], today: input.today, dayHours: input.dayHours, cellCardsOn: (d, crew) => [...input.cellCardsOn(d, crew), ...taken.filter((c) => c.column === crew)] })
    if (fit) taken.push({ ...card, column: fit.crew, start: day })
    return { card, target: { fromDay: null, day, crew: fit?.crew ?? null }, auto: Boolean(fit) }
  })
}

/**
 * Why a waiting trade dropped on a day lands with no crew, in words. "full" only at real capacity: no crew listed for the trade
 * = "No crew set"; the ones with room are all busy on their calendar = "Calendars busy"; room but hours unknown = "Needs crew".
 */
export function crewlessReason(input: {
  card: DispatchCard
  crews: readonly FitCrew[]
  matches: (crew: FitCrew) => boolean
  busy: (crewId: string, day: string) => boolean
  day: string
  cellCardsOn: (day: string, crew: string) => readonly DispatchCard[]
  dayHours?: number
  tradeName: string
}): string {
  const dayHours = input.dayHours ?? DEFAULT_CREW_DAY_HOURS
  const listed = input.crews.filter(input.matches)
  if (!listed.length) return 'No crew set'
  const roomy = listed.filter((c) => roomFor(input.card, c.id, input.day, input.cellCardsOn, dayHours) !== null)
  if (!roomy.length) return input.tradeName ? `${input.tradeName} crews full` : 'Crews full'
  return roomy.every((c) => jobDates(input.card, input.day).some((d) => input.busy(c.id, d))) ? 'Calendars busy' : 'Needs crew'
}

export type TrayGroupBy = 'none' | 'builder' | 'town'

/** Lot work groups as "Builder › Development"; other work by town. Groups keep the items' order; "Other" last. */
export function groupTray<T extends { card: DispatchCard; builder: string | null; development: string | null }>(items: readonly T[], by: TrayGroupBy): Array<{ label: string; items: T[] }> {
  if (by === 'none') return [{ label: '', items: [...items] }]
  const groups = new Map<string, T[]>()
  for (const it of items) {
    const label = by === 'builder' ? (it.development ? [it.builder, it.development].filter(Boolean).join(' › ') : it.builder ?? 'Other') : townOf(it.card.address) ?? 'Other'
    groups.set(label, [...(groups.get(label) ?? []), it])
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b, undefined, { numeric: true })))
    .map(([label, list]) => ({ label, items: list }))
}

/** "Waiting 9 days" once work has waited a week (amber); null before. (No promised date exists in the data yet.) */
export function waitingTag(days: number | null): string | null {
  return days !== null && days >= 7 ? `Waiting ${days} days` : null
}

/** Several cards' moves in order (one batch = one undo). Stops at the first refusal; `done` lists what landed. */
export async function runBatch<C>(moves: ReadonlyArray<{ card: C; reqs: MoveRequest[] }>, post: (req: MoveRequest) => Promise<PostResult>): Promise<{ done: Array<{ card: C; applied: MoveRequest[] }>; error: string | null }> {
  const done: Array<{ card: C; applied: MoveRequest[] }> = []
  for (const m of moves) {
    const r = await runRequests(m.reqs, post)
    if (r.applied.length) done.push({ card: m.card, applied: r.applied })
    if (r.error) return { done, error: r.error }
  }
  return { done, error: null }
}

export type CustomerNotice = { jobId: string; customerName: string; firstName: string; trade: string; day: string; moved: boolean }

/**
 * After a drop that changes a homeowner's day: one notice per customer (a batch offers each once). Lot work (a builder's lot) and
 * visits are left out: a builder is not told by a homeowner message, and a moved visit already gets the company's own visit
 * reminder (docs/rules/messages.md). Nothing here sends; the person reviews the drafted "To customer" reply and sends it.
 */
export function customerNotices(done: ReadonlyArray<{ card: DispatchCard; target: DropTarget }>): CustomerNotice[] {
  const out = new Map<string, CustomerNotice>()
  for (const { card, target } of done) {
    if (card.kind !== 'trade' || !card.jobId || !card.customerName) continue
    const lot = card.where !== card.address && card.where !== card.customerName
    if (lot) continue
    const day = newStartFor(card, target)
    if (card.start === day) continue
    if (!out.has(card.jobId)) out.set(card.jobId, { jobId: card.jobId, customerName: card.customerName, firstName: card.customerName.trim().split(/\s+/)[0], trade: card.what.split(' · ')[0], day, moved: card.start !== null })
  }
  return Array.from(out.values())
}

/** The drafted message: short, plain, in the company's own name. The person edits it before sending. */
export function customerNoticeText(n: CustomerNotice, company: string): string {
  const when = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${n.day}T12:00:00Z`))
  return `Hi ${n.firstName}, your ${n.trade.toLowerCase()} work ${n.moved ? 'moved to' : 'is scheduled for'} ${when}. Reply here with any questions. – ${company}`
}

/** The length a bar becomes when its right edge is dropped `columns` days from its start. A booking covers 1 or 2 days only. */
export function resizedLength(current: number, columns: number): InstallDays {
  const span = columns >= 2 ? 2 : 1
  const now = installDaysOrDefault(current)
  return calendarDaySpan(now) === span ? now : span
}

/** The ONE trade-eligibility rule (drag, Move sheet, Best, Month drop): a crew with no Services listed does every trade. */
export const crewDoesTrade = (card: DispatchCard, crew: FitCrew, trades: ReadonlyArray<{ slug: string; label: string }>): boolean => wrongTradeNote(card, crew, trades) === null

/** The crew is not listed for this trade (its Services): the words to warn with, else null. Never blocks. */
export function wrongTradeNote(card: DispatchCard, crew: FitCrew | undefined, trades: ReadonlyArray<{ slug: string; label: string }>): string | null {
  if (!crew?.services?.length) return null
  // A job names its trade first in `what`; a visit carries the slug.
  const trade = trades.find((t) => (card.kind === 'trade' ? t.label === card.what.split(' · ')[0] : t.slug === card.trade))
  return trade && !subServicesMatchTrade(crew.services as string[], trade) ? `${crew.name} isn’t listed for ${trade.label}` : null
}

/**
 * The crew's papers for a JOB's crew work: the words to warn with, and whether the owner's setting refuses the booking. Null = nothing to
 * say. A service visit is never asked about (docs/rules/scheduling.md), so it never warns and is never refused.
 */
export const crewPapersWarning = (card: DispatchCard, crew: FitCrew | undefined, start: string, lengthDays?: number): { text: string; refused: boolean } | null =>
  card.kind === 'trade' && crew?.papers ? papersWarning(crew.name, crew.papers, lastWorkDay(start, lengthDays ?? card.installDays)) : null
