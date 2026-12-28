'use client'

/**
 * Jobs → Schedule → Week (was "Board"): crews down the side, the company's week across, Not assigned pinned on the right.
 * A job's crew that runs two days is ONE bar. Drag a card to another day and/or crew (or "Move…", the keyboard and phone way):
 * it goes through the existing writer (lib/dispatch-week.ts), with a capacity preview while held ("Fits · 2h spare" /
 * "Over by 2h") and Undo for 10 s (Cmd/Ctrl-Z too). Read-only people see the board without drag. Shared kit:
 * components/schedule/schedule-kit.tsx (Day and Month use the same moves, sheet and tray). No money on cards.
 */
import * as React from 'react'
import { useSearchParams } from 'next/navigation'

import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { RangeLabel, ScheduleToolbar, usePhoneDay, ScheduleWorkButton } from '@/components/schedule/ScheduleToolbar'
import { DayWeather, WeekWeatherNote } from '@/components/weather/WeatherBits'
import { useForecast } from '@/components/weather/useForecast'
import {
  CustomerNoticeSheet,
  CLAMP,
  PREVIEW_CHIP,
  FleetDownChip,
  LoadBar,
  useFleetDown,
  MoveSheet,
  NoCrewIcon,
  NotAssignedTray,
  ResizeHandle,
  isPhone,
  resizePreview,
  ScheduleCard,
  scheduleEditSlot,
  ScheduleJobPanel,
  ScheduleVisitPanel,
  colorOf,
  dayLabel,
  heldPreview,
  isWeekend,
  loadSchedule,
  trayItems,
  tradeOfCard,
  bestForCard,
  spareLabel,
  useCrewCalendars,
  useTrayDock,
  TrayTab,
  useHeld,
  useScheduleMoves,
  weekdayShort,
  withPendingQueue,
  ymdFmt,
  type MoveItem,
  type ScheduleData,
} from '@/components/schedule/schedule-kit'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { openInPanel, replaceAddress, useSidePanelUrl } from '@/components/ui/side-panel'
import { DEFAULT_CREW_DAY_HOURS, DEFAULT_SCHEDULE_WEEK_START } from '@/lib/crew-day'
import { UNASSIGNED, type DispatchCard } from '@/lib/dispatch'
import { cardsByDay, cellLoad, dropPreview, trayCards, weekDays, weekRows, weekStartOf, type BestFit, previewTone, offDayWords, type DropPreview } from '@/lib/dispatch-week'
import type { CustomerNotice } from '@/lib/dispatch-week'
import { formatPhone } from '@/lib/format'
import { calendarDaySpan } from '@/lib/job-trades'
import { addressedDay, comingWeekStart, isWeeksLastDay, linkNamesItsPlace, weekSearch, ymdParam } from '@/lib/schedule-opening'
import { EMPTY_FILTERS, filterOptions, filterWork, tradeColor, type ScheduleFilters, type WorkStatus } from '@/lib/schedule-filters'
import { addDaysYmd } from '@/lib/service-plans'
import { weekWeather } from '@/lib/weather-work'
import { rolledLabel } from '@/lib/work-order-rolls'

export type WeekBoardProps = {
  /** Inside Jobs → Schedule (the page draws Nav and the view tabs). Kept for the harness. */
  embedded?: boolean
  /** Today in the company's time zone, decided on the server. */
  today?: string
  /** 0 = Sunday … 6 = Saturday (Settings → Crews & subcontractors). */
  weekStartDay?: number
  dayHours?: number
  visitsOn?: boolean
  /** `jobs:edit`: drag and Move…. The writers check it again. */
  canEdit?: boolean
  canViewCosts?: boolean
  canViewBilling?: boolean
  initialDay?: string | null
  /** Fleet is on and this person manages it: a crew shows gear that is out of service today (read-only). */
  fleetOn?: boolean
  /** Opened by a weather warning (`?fix=spot`): the remembered filter is not restored. */
  weatherTap?: boolean
}

const LABEL_W = 140
/** A weekend day with nothing on it: narrow, so the whole week fits. */
const NARROW_W = 64
/** A working day is never thinner than this: the week scrolls sideways under the pinned crew names instead. */
const DAY_W = 140

/** The day column under `x` px into a week row. Columns: the crew names, then the days (`narrow` ones fixed, the rest equal). */
export function dayAt(x: number, width: number, days: readonly string[], narrow: ReadonlySet<string>): string | null {
  const wide = (width - LABEL_W - narrow.size * NARROW_W) / Math.max(1, days.length - narrow.size)
  let edge = LABEL_W
  if (x < edge) return null
  for (const d of days) {
    edge += narrow.has(d) ? NARROW_W : wide
    if (x < edge) return d
  }
  return null
}
const BUSY_HATCH: React.CSSProperties = { backgroundImage: 'repeating-linear-gradient(135deg, rgba(87,87,79,0.14) 0px, rgba(87,87,79,0.14) 3px, transparent 3px, transparent 11px)' }

/** The harness has no server: its "today" is the browser's. Real pages always pass the company's day. */
const browserToday = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function InstallScheduleClient({ today: todayProp, weekStartDay = DEFAULT_SCHEDULE_WEEK_START, dayHours = DEFAULT_CREW_DAY_HOURS, visitsOn = false, canEdit = true, canViewCosts = false, canViewBilling = false, initialDay = null, fleetOn = false, weatherTap = false }: WeekBoardProps = {}) {
  const today = todayProp ?? browserToday()
  // The address outlives the server's props (Back re-shows them as first sent), so a day named there wins.
  const params = useSearchParams()
  const [namedDay] = React.useState(() => addressedDay(params, today) ?? initialDay)
  const [start, setStart] = React.useState(() => weekStartOf(namedDay ?? today, weekStartDay))
  const days = React.useMemo(() => weekDays(start), [start])
  const [data, setData] = React.useState<ScheduleData | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [filters, setFilters] = React.useState<ScheduleFilters>(EMPTY_FILTERS)
  const [sheet, setSheet] = React.useState<{ card: DispatchCard; fromDay: string | null; openRecord?: boolean } | null>(null)
  const [trayOpen, setTrayOpen] = React.useState(false)
  const [notesOpen, setNotesOpen] = React.useState(false)
  const [target, setTarget] = React.useState<{ crew: string; day: string; preview: DropPreview } | null>(null)
  const [settled, setSettled] = React.useState<string | null>(null)
  // "Connect a calendar" can be hidden (remembered on this device); Settings keeps the way to connect.
  const [calNoteHidden, setCalNoteHidden] = React.useState(true)
  React.useEffect(() => {
    try {
      setCalNoteHidden(window.localStorage.getItem('sched-cal-note') === '1')
    } catch {
      setCalNoteHidden(false)
    }
  }, [])
  const hideCalNote = () => {
    setCalNoteHidden(true)
    try {
      window.localStorage.setItem('sched-cal-note', '1')
    } catch {
      // private mode: hidden for this visit
    }
  }
  const scroller = React.useRef<HTMLDivElement>(null)
  const reads = React.useRef(0)
  // Only on opening, and only when no link pointed anywhere: the week may move on by itself (lib/schedule-opening.ts).
  const opening = React.useRef(!namedDay && !weatherTap && !linkNamesItsPlace(params) && isWeeksLastDay(today, weekStartDay))
  /** A week picked by hand is written to the address, so reload and Back come back to it. */
  const goTo = React.useCallback((next: string) => {
    opening.current = false
    setStart(next)
    const q = weekSearch(window.location.search, next, today, weekStartDay)
    replaceAddress(q ? `${window.location.pathname}?${q}` : window.location.pathname)
  }, [today, weekStartDay])
  const panel = useSidePanelUrl()
  const { held, ref: heldRef, pick } = useHeld()
  const fleetDown = useFleetDown(fleetOn, today)

  const read = React.useCallback(async () => {
    const mine = ++reads.current
    const d = await loadSchedule(start, addDaysYmd(start, 6), visitsOn)
    if (mine !== reads.current) return
    if (opening.current) {
      opening.current = false
      // The week's last day with nobody working (Sunday): what matters is the coming week, not a finished one.
      const next = start === weekStartOf(today, weekStartDay) ? comingWeekStart(today, weekStartDay, d, dayHours) : null
      // The page's own choice is not written down: tomorrow it chooses again.
      if (next) return setStart(next)
    }
    setData(d)
    setError(null)
  }, [start, visitsOn, today, weekStartDay, dayHours])

  React.useEffect(() => {
    read().catch((e: Error) => setError(e.message))
  }, [read])
  // Busy days and invite replies, read again with each board read.
  const calendars = useCrewCalendars(start, addDaysYmd(start, 6), data?.start === start ? data : null)

  /** After a move: read the truth again and keep the place on screen (sideways scroll and page scroll). */
  const keepScroll = React.useCallback(async () => {
    const x = scroller.current?.scrollLeft ?? 0
    const y = window.scrollY
    await read().catch(() => undefined)
    requestAnimationFrame(() => {
      if (scroller.current) scroller.current.scrollLeft = x
      window.scrollTo({ top: y })
    })
  }, [read])

  const [notices, setNotices] = React.useState<CustomerNotice[] | null>(null)
  const overRef = React.useRef<(item: MoveItem) => number>(() => 0)
  const bestRef = React.useRef<(card: DispatchCard) => BestFit | null>(() => null)
  const moves = useScheduleMoves({ crews: data?.crews ?? [], canEdit, onChanged: keepScroll, onNotice: setNotices, trades: data?.trades, overOf: (item) => overRef.current(item), holidays: data?.holidays, bestOf: (card) => bestRef.current(card), onChange: (card) => setSheet({ card, fromDay: card.start }) })

  const shown = data && data.start === start ? data : null
  const trades = React.useMemo(() => shown?.trades ?? [], [shown])
  const label = React.useCallback((slug: string) => trades.find((t) => t.slug === slug)?.label ?? slug, [trades])

  // The shared filter bar narrows crews, cards and the tray (the tray ignores the crew filter: it has no crew).
  const filterRow = React.useCallback(
    (c: DispatchCard) => ({ c, trade: tradeOfCard(c, trades) ?? '', crewId: c.column === UNASSIGNED ? null : c.column, crewName: shown?.crews.find((x) => x.id === c.column)?.name ?? null, techId: null, customerId: null, customerName: c.customerName, statuses: [c.start ? 'scheduled' : 'needs_scheduling'] as WorkStatus[], text: [c.where, c.what, c.customerName, c.address].filter(Boolean).join(' ') }),
    [trades, shown]
  )

  const { byDay, weekKeys } = React.useMemo(() => {
    const out = new Map<string, DispatchCard[]>()
    // Every card of the week before filtering, for the "N hidden" count.
    const weekKeys = new Set<string>()
    if (!shown) return { byDay: out, weekKeys }
    const raw = cardsByDay({ days, today, scheduled: shown.scheduled, visits: shown.visits, tradeLabel: label, dayHours })
    const all = new Map<string, DispatchCard>()
    raw.forEach((cards) => cards.forEach((c) => all.set(c.key, c)))
    // A card being saved shows at its new place (crew and day) until the truth is read back.
    const cards = withPendingQueue(Array.from(all.values()), trayCards(shown.queue, today, label), moves.pending)
    for (const d of days) {
      const list = cards.filter((c) => c.start !== null && d >= c.start && d < addDaysYmd(c.start, c.kind === 'trade' ? calendarDaySpan(c.installDays) : 1))
      list.forEach((c) => weekKeys.add(c.key))
      out.set(d, filterWork(list.map(filterRow), filters).map((r) => r.c))
    }
    return { byDay: out, weekKeys }
  }, [shown, days, today, label, dayHours, moves.pending, filters, filterRow])

  const crews = React.useMemo(() => {
    const picked = filters.crew.split(',').filter(Boolean)
    return (shown?.crews ?? []).filter((c) => !picked.length || picked.includes(c.id))
  }, [shown, filters.crew])
  const rows = React.useMemo(() => weekRows(crews, days, byDay, true), [crews, days, byDay])
  const cellCardsOn = React.useCallback((day: string, crew: string) => (byDay.get(day) ?? []).filter((c) => c.column === crew), [byDay])

  const { tray, queueKeys } = React.useMemo(() => {
    if (!shown) return { tray: [], queueKeys: [] }
    const queueCards = trayCards(shown.queue, today, label).filter((c) => !moves.pending[c.key])
    const visible = filterWork(queueCards.map(filterRow), { ...filters, crew: '' }).map((r) => r.c)
    return { tray: trayItems(visible, shown.queue), queueKeys: trayItems(queueCards, shown.queue).map((t) => t.card.key) }
  }, [shown, today, label, moves.pending, filters, filterRow])

  const allCards = React.useMemo(() => {
    const m = new Map<string, DispatchCard>()
    byDay.forEach((cards) => cards.forEach((c) => m.set(c.key, c)))
    tray.forEach((t) => m.set(t.card.key, t.card))
    return m
  }, [byDay, tray])

  const fitDays = days.filter((d) => d >= today)
  // Weekend days with nothing booked fold to a narrow column.
  const narrow = new Set(days.filter((d) => isWeekend(d) && !(byDay.get(d)?.length)))
  const columns = `${LABEL_W}px ${days.map((d) => (narrow.has(d) ? `${NARROW_W}px` : `minmax(${DAY_W}px, 1fr)`)).join(' ')}`
  const gridMin = LABEL_W + narrow.size * NARROW_W + (days.length - narrow.size) * DAY_W
  // Not assigned stays open only where the whole week still fits beside it (until the person says otherwise).
  const [frame, setFrame] = React.useState<HTMLDivElement | null>(null)
  const [roomy, setRoomy] = React.useState<boolean | undefined>(undefined)
  // Judged when the board first appears and when the window is resized, never while it is in use (a new week or filter can
  // change the width the days need, and the panel must not move under the person's hand).
  const needs = React.useRef(gridMin)
  needs.current = gridMin
  const judged = React.useRef(false)
  React.useEffect(() => {
    if (!frame) return
    const fit = () => {
      // The panel's width (w-64, 2xl:w-80) and the gap beside it.
      const tray = (window.matchMedia?.('(min-width: 1536px)').matches ? 320 : 256) + 16
      if (!frame.clientWidth) return
      judged.current = true
      setRoomy(frame.clientWidth >= needs.current + tray + 2)
    }
    if (!judged.current) fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [frame])
  const dock = useTrayDock(roomy)
  // Days off screen are said, and one tap away.
  const headRef = React.useRef<HTMLDivElement>(null)
  const [more, setMore] = React.useState({ left: false, right: false })
  const measure = React.useCallback(() => {
    const el = scroller.current
    if (!el) return
    if (headRef.current) headRef.current.scrollLeft = el.scrollLeft
    const next = { left: el.scrollLeft > 4, right: el.scrollWidth - el.clientWidth - el.scrollLeft > 4 }
    setMore((m) => (m.left === next.left && m.right === next.right ? m : next))
  }, [])
  React.useEffect(() => {
    measure()
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  })
  // A phone's week is a list: it opens on today (or the day a link names). A weather tap points at its own jobs.
  const showDay = usePhoneDay(shown ? namedDay ?? today : null, weatherTap)
  // A day link tapped while the board is already up. Moving by hand drops `day`, so the same link counts again.
  const linkDay = ymdParam(params?.get('day'))
  const seenDay = React.useRef(linkDay)
  React.useEffect(() => {
    if (linkDay === seenDay.current) return
    seenDay.current = linkDay
    if (!linkDay) return
    opening.current = false
    setStart(weekStartOf(linkDay, weekStartDay))
    showDay(linkDay)
  }, [linkDay, weekStartDay, showDay])
  overRef.current = ({ card, target: t, lengthDays }: MoveItem) => (days.includes(t.day) ? dropPreview(lengthDays ? { ...card, installDays: lengthDays } : card, t, cellCardsOn, shown?.crews ?? [], today, dayHours).over : 0)
  const openRecord = (card: DispatchCard) => panel.open(card.jobId ?? card.key)
  const openCard = (card: DispatchCard) =>
    openInPanel(() => (canEdit && !card.locked && isPhone() ? (setTrayOpen(false), setSheet({ card, fromDay: card.start, openRecord: true })) : openRecord(card)))
  const panelCard = panel.id ? allCards.get(panel.id) ?? Array.from(allCards.values()).find((c) => c.jobId === panel.id) : undefined
  const jobId = panel.id && !panel.id.startsWith('visit:') ? panel.id : null

  const drop = async (crew: string, day: string) => {
    const h = heldRef.current
    pick(null)
    setTarget(null)
    if (!h || !canEdit) return
    if (h.resize) {
      const card = h.cards[0]
      const p = resizePreview(card, day)
      if (card.column !== crew) return
      if (!p.ok) return moves.refuse(p)
      return void (await moves.move([{ card, target: { fromDay: null, day: card.start as string, crew: null }, lengthDays: p.lengthDays }]))
    }
    const preview = heldPreview(h, { day, crew }, cellCardsOn, shown?.crews ?? [], today, dayHours, trades)
    if (!preview.ok) return moves.refuse(preview)
    // The "No crew yet" row moves the day and leaves the crew empty.
    const ok = await moves.move(h.cards.map((card) => ({ card, target: { fromDay: card.start ? h.fromDay : null, day, crew: crew === UNASSIGNED ? null : crew } })))
    if (ok) setSettled(h.cards[0]?.key ?? null)
  }

  /** The day under the pointer. The pinned crew names are no day, however far the week has scrolled under them. */
  const dayUnder = (e: React.DragEvent): string | null => {
    const view = scroller.current?.getBoundingClientRect()
    if (view?.width && e.clientX - view.left < LABEL_W) return null
    const rect = e.currentTarget.getBoundingClientRect()
    return dayAt(e.clientX - rect.left, rect.width, days, narrow)
  }

  const over = (e: React.DragEvent, row: { id: string; droppable: boolean }) => {
    const h = heldRef.current
    if (!h || !row.droppable || !canEdit) return
    const day = dayUnder(e)
    if (!day) return setTarget(null)
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (target?.crew === row.id && target.day === day) return
    setTarget({ crew: row.id, day, preview: h.resize ? resizePreview(h.cards[0], day) : heldPreview(h, { day, crew: row.id }, cellCardsOn, shown?.crews ?? [], today, dayHours, trades) })
  }

  // Weather: this board's own rows against the forecast (no second read of the schedule).
  const forecast = useForecast()
  const weather = React.useMemo(() => weekWeather(forecast.state === 'ready' ? forecast.data : null, shown, days), [forecast, shown, days])

  bestRef.current = (card: DispatchCard) => bestForCard(card, { crews: shown?.crews ?? [], trades, days, today, cellCardsOn, dayHours, holidays: shown?.holidays, busy: calendars.busy })
  const holidays = shown?.holidays ?? {}
  /** While one card is held: each crew-day's answer (gold good, red full / refused) and the tray's Best crew-day. */
  const hints = React.useMemo(() => {
    if (!held || held.resize || held.cards.length !== 1) return null
    const out = new Map<string, DropPreview>()
    for (const row of rows) if (row.droppable) for (const d of days) if (d >= today) out.set(`${row.id}|${d}`, heldPreview(held, { day: d, crew: row.id }, cellCardsOn, shown?.crews ?? [], today, dayHours, trades))
    const best = bestRef.current(held.cards[0])
    return { at: out, best: best ? `${best.crew}|${best.day}` : null }
  }, [held, rows]) // eslint-disable-line react-hooks/exhaustive-deps
  const goodPreview = (p: DropPreview) => previewTone(p) === 'ok'

  const workdays = days.filter((d) => !isWeekend(d)).length || 7

  // Everything the board has to say about itself, behind one small chip.
  const noForecast = forecast.state === 'error' || (forecast.state === 'ready' && forecast.data.status !== 'ok')
  const notices_ = [
    shown?.visitsFailed ? { key: 'visits', short: 'Visits missing', body: <p role="status">Visits couldn’t load, so hours here are job crews only.</p> } : null,
    calendars.source === 'no_token' && !calNoteHidden
      ? {
          key: 'calendar',
          short: 'Calendars off',
          body: (
            <p className="flex flex-wrap items-center gap-x-2">
              Crew availability isn’t shown: connect a calendar to see who’s already busy.
              <button type="button" onClick={hideCalNote} className="min-h-tap rounded-ui px-2 text-ui-sm font-semibold text-ink underline">Hide</button>
            </p>
          ),
        }
      : null,
    noForecast ? { key: 'weather', short: 'No forecast', body: <WeekWeatherNote forecast={forecast} /> } : null,
    shown?.moreVisits ? { key: 'more', short: 'Some visits not shown', body: <p role="status">Not every visit fits this week’s view. See the Visits tab for the full list.</p> } : null,
  ].filter((n): n is { key: string; short: string; body: React.ReactElement } => Boolean(n))
  // The last notice went away: the dialog stays shut when a new one turns up.
  if (notesOpen && !notices_.length) setNotesOpen(false)
  const noticeChip = notices_.length ? (
    <button
      type="button"
      onClick={() => setNotesOpen(true)}
      aria-haspopup="dialog"
      data-notices
      className={`inline-flex min-h-tap max-w-full items-center rounded-ui border px-2 text-left text-ui-sm font-semibold normal-case leading-tight tracking-normal ${shown?.visitsFailed ? 'border-amber-500 bg-amber-50 text-amber-900' : 'border-surface-line bg-surface text-ink'}`}
    >
      {notices_.length === 1 ? notices_[0].short : shown?.visitsFailed ? `Visits missing +${notices_.length - 1}` : `${notices_.length} notices`}
    </button>
  ) : null

  const cardFor = (card: DispatchCard, fromDay: string, opts: { clippedStart?: boolean; clippedEnd?: boolean; desktop: boolean }) => {
    const sched = shown?.scheduled.find((s) => s.id === card.id)
    const rsvp = calendars.rsvp?.[card.id] ?? null
    const movable = canEdit && !card.locked && !moves.saving(card.key)
    return (
      <ScheduleCard
        card={card}
        color={colorOf(card, trades)}
        dayHours={dayHours}
        canDrag={opts.desktop && movable}
        canEdit={canEdit}
        lifted={Boolean(held?.cards.some((c) => c.key === card.key))}
        saving={moves.saving(card.key)}
        clippedStart={opts.clippedStart}
        clippedEnd={opts.clippedEnd}
        className={settled === card.key ? 'sched-settle' : ''}
        onOpen={openCard(card)}
        onMove={movable ? () => setSheet({ card, fromDay }) : undefined}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', card.key)
          pick({ cards: [card], fromDay })
        }}
        onDragEnd={() => {
          pick(null)
          setTarget(null)
        }}
        icons={
          <>
            {rsvp === 'accepted' ? <span aria-label="Crew accepted the invite" title="Crew accepted the invite" className="font-bold text-emerald-800">· Accepted</span> : null}
            {rsvp === 'declined' ? <span aria-label="Crew declined the invite" title="Crew declined the invite" className="font-bold text-danger">· Declined</span> : null}
            {shown?.rollEnabled && rolledLabel(sched?.roll_count) ? <span className="text-ink-muted">· {rolledLabel(sched?.roll_count)}</span> : null}
          </>
        }
      />
    )
  }

  const trayEl = (className: string, inSheet = false) => (
    <NotAssignedTray
      inSheet={inSheet}
      onCollapse={inSheet ? undefined : () => dock.set(false)}
      calendars={calendars}
      holidays={shown?.holidays}
      items={tray}
      today={today}
      trades={trades}
      crews={shown?.crews ?? []}
      fitDays={fitDays}
      dayHours={dayHours}
      cellCardsOn={cellCardsOn}
      canEdit={canEdit}
      held={held}
      onPick={(h) => {
        pick(h)
        if (!h) setTarget(null)
      }}
      onOpen={openCard}
      onMoveOpen={(card) => {
        setTrayOpen(false)
        setSheet({ card, fromDay: card.start })
      }}
      onPlace={(items) => {
        setTrayOpen(false)
        void moves.move(items)
      }}
      pending={moves.pending}
      className={className}
    />
  )

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3 text-ink max-sm:pb-56">
      <ScheduleToolbar
        dates={{ unit: 'week', label: <RangeLabel from={days[0]} to={days[6]} />, onPrev: () => goTo(addDaysYmd(start, -7)), onNext: () => goTo(addDaysYmd(start, 7)), onToday: () => { goTo(weekStartOf(today, weekStartDay)); showDay(today) }, current: days.includes(today) }}
        filters={
          <ScheduleFilterBar
            value={filters}
            onChange={setFilters}
            options={{ ...filterOptions(Array.from(allCards.values()).map(filterRow)), crews: (shown?.crews ?? []).map((c) => ({ value: c.id, label: c.name })) }}
            trades={trades.map((t) => ({ slug: t.slug, label: t.label, color: tradeColor(t.slug, trades), active: t.active !== false }))}
            show={{ tech: false }}
            statusChoices={['needs_scheduling', 'scheduled']}
            viewsKey="sched_board"
            // A weather tap points at jobs: open unfiltered so none is hidden. The remembered filter is kept for the next visit.
            ignoreRemembered={weatherTap}
            total={shown ? new Set([...Array.from(weekKeys), ...queueKeys]).size : undefined}
            shown={shown ? allCards.size : undefined}
          />
        }
        actions={shown ? <ScheduleWorkButton count={tray.length} canEdit={canEdit} onOpen={() => dock.reveal(() => setTrayOpen(true))} /> : null}
      />

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-ui border border-surface-line bg-surface p-3 text-ui-sm font-semibold text-danger">
          {error}
          <Button variant="secondary" onClick={() => void read().catch((e: Error) => setError(e.message))}>Try again</Button>
        </div>
      ) : null}
      {!shown && !error ? <p className="text-ui-sm text-ink">Loading…</p> : null}
      {/* A phone has no grid header to hold the chip. */}
      {notices_.length ? <div className="lg:hidden">{noticeChip}</div> : null}
      {shown && shown.crews.length === 0 ? <p className="rounded-ui border border-surface-line bg-surface p-3 text-ui-sm text-ink">No crews yet. Add them under Settings, Crews &amp; subcontractors.</p> : null}

      {shown ? (
        <>
          {/* Phone and tablet: the week is a day-by-day list with "Move…"; Not assigned opens as a sheet from the toolbar. */}
          <div className="flex flex-col gap-3 [overflow-wrap:anywhere] lg:hidden">
            {days.map((d, di) => {
              const withWork = rows.filter((r) => r.byDay[di].length)
              const open = rows.filter((r) => r.droppable && r.id !== UNASSIGNED && !r.byDay[di].length)
              // A holiday or weekend says so instead of counting open crews.
              const offWord = holidays[d] ? 'Holiday' : isWeekend(d) ? 'Weekend' : null
              // An empty day is one line.
              if (!withWork.length)
                return (
                  <p key={d} data-phone-day={d} aria-label={dayLabel(d)} className={`scroll-mt-20 flex min-h-tap flex-wrap items-center justify-between gap-x-2 rounded-ui border border-surface-line bg-surface px-3 py-1 text-ui-sm text-ink ${offWord ? 'sched-cell-off' : ''}`}>
                    <span className="font-bold">{dayLabel(d)}</span>
                    <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{holidays[d] ? `${holidays[d]} · Holiday` : offWord ?? (open.length ? `${open.length} crew${open.length === 1 ? '' : 's'} open` : 'Nothing booked')}</span>
                    <DayWeather outlook={weather.get(d)} className="ml-auto" />
                  </p>
                )
              return (
                <section key={d} data-day={d} data-phone-day={d} aria-label={dayLabel(d)} className={`scroll-mt-20 sched-panel border border-surface-line bg-surface ${isWeekend(d) || holidays[d] ? 'sched-cell-off' : ''}`}>
                  <h3 className="flex flex-wrap items-center gap-2 border-b border-surface-line px-3 py-2 text-ui-base font-bold text-ink">
                    {dayLabel(d)}
                    {d === today ? <span /* ui-ok: today marker */ className="rounded-full bg-brand-200 px-2 text-ui-sm font-bold text-brand-900">Today</span> : null}
                    {holidays[d] ? <span className="min-w-0 text-ui-sm font-semibold text-ink [overflow-wrap:anywhere]">{holidays[d]}</span> : null}
                    <DayWeather outlook={weather.get(d)} className="ml-auto" />
                  </h3>
                  <div className="flex flex-col gap-3 p-3">
                    {withWork.map((r) => {
                      const load = cellLoad(r.byDay[di], d, dayHours)
                      return (
                        <div key={r.id} className="flex flex-col gap-2">
                          <div className="flex items-center justify-between gap-2">
                            <span title={r.name} className={`${CLAMP} text-ui-sm font-bold text-ink`}>{r.name}</span>
                            {r.id === UNASSIGNED ? null : <span className={`sched-num whitespace-nowrap text-ui-sm font-semibold ${load.over > 0 ? 'text-danger' : 'text-ink'}`}>{spareLabel(load.freeLabel, calendars.spareWord(r.id))}</span>}
                          </div>
                          {r.byDay[di].map((c) => <div key={c.key} data-fix={`${c.key}@${d}`}>{cardFor(c, d, { desktop: false })}</div>)}
                        </div>
                      )
                    })}
                    {open.length && !offWord ? (
                      <details className="text-ui-sm text-ink">
                        <summary className="min-h-tap cursor-pointer py-2 font-semibold">{open.length} crew{open.length === 1 ? '' : 's'} open</summary>
                        <p>{open.map((r) => r.name).join(', ')}</p>
                      </details>
                    ) : null}
                  </div>
                </section>
              )
            })}
          </div>

          {/* Desktop: crews × days, Not assigned pinned on the right. */}
          <div ref={setFrame} className="hidden items-start gap-4 lg:flex">
            <div className="sched-panel min-w-0 flex-1 border border-surface-line bg-surface">
              {/* The day names stay at the top of the window while the crews scroll under them. */}
              <div className="sticky top-0 z-30 rounded-t-[12px] bg-surface">
                <div ref={headRef} className="overflow-hidden">
                  <div style={{ minWidth: gridMin }}>
                    <div className="grid border-b border-surface-line" style={{ gridTemplateColumns: columns }}>
                      <div className={`sticky left-0 z-10 flex flex-col items-start justify-center gap-1 bg-surface px-4 py-2 text-ui-sm font-bold uppercase tracking-wide text-ink ${more.left ? 'border-r border-surface-line' : ''}`}>
                        Crew
                        {noticeChip}
                      </div>
                      {days.map((d) => (
                        <div key={d} data-day-head className={`flex min-w-0 flex-col items-center gap-0.5 border-l border-surface-line pt-2 ${/* A strip under the dates for the Earlier / More days buttons, so they cover none. */ more.left || more.right ? 'pb-12' : 'pb-2'} ${isWeekend(d) || holidays[d] ? 'sched-cell-off' : ''}`}>
                          <span className="text-ui-sm font-semibold uppercase tracking-wider text-ink">{weekdayShort(d)}</span>
                          <span aria-current={d === today ? 'date' : undefined} className={`sched-num inline-flex h-8 min-w-8 items-center justify-center px-2 text-ui-lg font-bold ${d === today ? 'rounded-full bg-brand-200 text-brand-900' : 'text-ink'}`}>
                            {ymdFmt(d, { day: 'numeric' })}
                          </span>
                          {holidays[d] ? <span title={holidays[d]} className={`${CLAMP} w-fit max-w-[calc(100%-0.5rem)] text-ui-sm font-semibold text-ink`}>{holidays[d]}</span> : null}
                          <DayWeather outlook={weather.get(d)} className="px-1" />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                {more.left ? <button type="button" onClick={() => scroller.current?.scrollBy({ left: -DAY_W * 3, behavior: 'smooth' })} style={{ left: LABEL_W }} className="absolute bottom-0 z-20 min-h-tap rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-bold text-ink shadow-md">‹ Earlier days</button> : null}
                {more.right ? <button type="button" onClick={() => scroller.current?.scrollBy({ left: DAY_W * 3, behavior: 'smooth' })} className="absolute bottom-0 right-0 z-10 min-h-tap rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-bold text-ink shadow-md">More days ›</button> : null}
              </div>
              <div ref={scroller} onScroll={measure} className="overflow-x-auto">
              <div style={{ minWidth: gridMin }}>
                {rows.map((row) => {
                  const crew = shown.crews.find((c) => c.id === row.id)
                  const avail = calendars.subs?.get(row.id)
                  const weekPlanned = days.reduce((a, d, i) => a + cellLoad(row.byDay[i], d, dayHours).planned, 0)
                  const weekCap = workdays * dayHours
                  // Quiet: a short amber label (the full words on hover), never red text in the grid.
                  // Nothing waiting for a crew: the row is one line, and still takes a drop.
                  const idle = row.id === UNASSIGNED && !row.bars.length
                  const warnings = [
                    // Calendar invites go to the scheduling address only; Send schedule can still use the crew's own (`canEmail`).
                    crew && !crew.schedulingEmail ? (crew.canEmail ? { label: 'No calendar invite', title: 'No scheduling email: calendar invites won’t reach this crew. Send schedule still can.' } : { label: 'No email on file', title: 'No email: calendar invites and Send schedule emails can’t reach this crew' }) : null,
                    avail && avail.shareStatus !== 'ok' && avail.shareStatus !== 'not_configured' ? (avail.shareStatus === 'error' ? { label: 'Calendar unavailable', title: 'Calendar unavailable right now' } : { label: 'Calendar not shared', title: 'Calendar not shared: busy days aren’t shown' }) : null,
                  ].filter((x): x is { label: string; title: string } => !!x)
                  return (
                    <div
                      key={row.id}
                      data-row={row.id}
                      onDragOver={(e) => over(e, row)}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(null)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        const day = dayUnder(e)
                        if (row.droppable && day) void drop(row.id, day)
                        else {
                          pick(null)
                          setTarget(null)
                        }
                      }}
                      className="relative grid border-b border-surface-line last:border-b-0"
                      style={{ gridTemplateColumns: columns, gridTemplateRows: `auto repeat(${row.lanes}, auto) 1fr`, minHeight: idle ? 44 : 112 }}
                    >
                      <div data-crew-label className={`sticky left-0 z-[25] flex min-w-0 flex-col gap-1.5 bg-surface px-3 [overflow-wrap:anywhere] ${idle ? 'justify-center py-1' : 'py-3'} ${more.left ? 'border-r border-surface-line' : ''}`} style={{ gridColumn: 1, gridRow: `1 / span ${row.lanes + 2}` }}>
                        <div className="flex items-start gap-2">
                          {/* No initials circle: the name gets the whole column, so it breaks between words only. */}
                          {row.id === UNASSIGNED && !idle ? <NoCrewIcon /> : null}
                          <span className={`line-clamp-2 min-w-0 flex-1 [overflow-wrap:break-word] text-ui-sm font-bold leading-5 text-ink`} title={[row.name, crew?.phone ? formatPhone(crew.phone) : null].filter(Boolean).join(' · ')}>{row.name}</span>
                        </div>
                        {crew?.services.length ? <span className="w-fit max-w-full break-words rounded-ui bg-surface-subtle px-1.5 text-ui-sm text-ink">{crew.services[0]}</span> : null}
                        {/* Said in words on the row, never a bare "!". */}
                        {warnings.map((w) => (
                          <span key={w.label} title={w.title} className="w-fit max-w-full break-words rounded-ui bg-amber-100 px-1.5 text-ui-sm font-semibold text-amber-900">{w.label}</span>
                        ))}
                        <FleetDownChip names={fleetDown[row.id]} />
                        {idle ? null : row.id === UNASSIGNED ? <span className="text-ui-sm text-ink">Has a day, needs a crew</span> : row.droppable ? <LoadBar planned={weekPlanned} dayHours={weekCap} label={`${Math.round(weekPlanned * 10) / 10}/${weekCap}h`} /> : <span className="text-ui-sm text-ink">{row.id.startsWith('person:') ? 'A person’s own visits' : 'Turned off'}</span>}
                      </div>
                      {days.map((d, i) => {
                        const isTarget = target?.crew === row.id && target.day === d
                        const hint = hints?.at.get(`${row.id}|${d}`)
                        // Held: good gold, full / refused red, a good weekend or holiday amber (it warns or asks).
                        const glow = isTarget ? ({ ok: holidays[d] ? 'sched-cell-warn' : 'sched-cell-target', warn: 'sched-cell-warn', bad: 'sched-cell-over' }[previewTone(target.preview)]) : hint ? (!goodPreview(hint) ? `sched-cell-${previewTone(hint)}` : holidays[d] || isWeekend(d) ? 'sched-cell-warn' : 'sched-cell-ok') : ''
                        return <div key={d} aria-hidden="true" className={`border-l border-surface-line ${isWeekend(d) || holidays[d] ? 'sched-cell-off' : ''} ${glow}`} style={{ gridColumn: i + 2, gridRow: `1 / span ${row.lanes + 2}`, ...(avail?.busy.has(d) ? BUSY_HATCH : {}) }} />
                      })}
                      {row.droppable
                        ? days.map((d, i) => {
                            const lane = row.id === UNASSIGNED
                            const load = cellLoad(row.byDay[i], d, dayHours)
                            const isTarget = target?.crew === row.id && target.day === d
                            const hint = hints?.at.get(`${row.id}|${d}`)
                            // A holiday that would otherwise read as a good drop says it will ask.
                            const asks = Boolean(holidays[d]) && (isTarget ? goodPreview(target.preview) : Boolean(hint && goodPreview(hint)))
                            return (
                              <div key={`cap-${d}`} className={`relative h-7 min-w-0 whitespace-nowrap pt-2 ${narrow.has(d) ? 'overflow-hidden px-0.5' : 'px-2'} ${isTarget ? 'z-20' : 'z-10'}`} style={{ gridColumn: i + 2, gridRow: 1 }}>
                                {isTarget ? (
                                  <span role="status" title={target.preview.text} className={`sched-num block truncate rounded-ui px-1 text-center text-ui-sm font-bold shadow-sm ${PREVIEW_CHIP[asks ? 'warn' : previewTone(target.preview)]}`}>{asks ? offDayWords(true) : target.preview.text}</span>
                                ) : hints?.best === `${row.id}|${d}` ? (
                                  <span /* ui-ok: best-day tag while dragging */ className="block rounded-full bg-brand-700 px-2 text-center text-ui-sm font-bold text-white">Best</span>
                                ) : !lane && hints?.at.get(`${row.id}|${d}`) && !goodPreview(hints.at.get(`${row.id}|${d}`) as DropPreview) ? (
                                  <span title={(hints.at.get(`${row.id}|${d}`) as DropPreview).text} className={`block truncate text-center text-ui-sm font-semibold ${previewTone(hints.at.get(`${row.id}|${d}`) as DropPreview) === 'warn' ? 'text-amber-900' : 'text-danger'}`}>{(hints.at.get(`${row.id}|${d}`) as DropPreview).text}</span>
                                ) : asks ? (
                                  <span className="block truncate text-center text-ui-sm font-semibold text-amber-900">{offDayWords(true)}</span>
                                ) : row.byDay[i].length && !lane ? (
                                  <LoadBar planned={load.planned} dayHours={dayHours} label={load.over > 0 ? load.freeLabel : load.unknown && !load.planned ? 'No hours' : `${Math.round(load.planned * 10) / 10}h`} />
                                ) : (
                                  <div className="h-5" />
                                )}
                              </div>
                            )
                          })
                        : null}
                      {row.bars.map((bar) => (
                        <div key={bar.card.key} data-bar={bar.card.key} data-fix={days.slice(bar.col, bar.col + bar.span).map((d) => `${bar.card.key}@${d}`).join(' ')} className="relative z-10 min-w-0 px-1 py-1" style={{ gridColumn: `${bar.col + 2} / span ${bar.span}`, gridRow: bar.lane + 2 }}>
                          {cardFor(bar.card, days[bar.col], { clippedStart: bar.clippedStart, clippedEnd: bar.clippedEnd, desktop: true })}
                          {canEdit && row.droppable && bar.card.kind === 'trade' && !bar.card.locked && !moves.saving(bar.card.key) && !bar.clippedStart && !bar.clippedEnd ? (
                            <ResizeHandle
                              card={bar.card}
                              onDragStart={() => pick({ cards: [bar.card], fromDay: days[bar.col], resize: true })}
                              onDragEnd={() => {
                                pick(null)
                                setTarget(null)
                              }}
                            />
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            </div>
            </div>
            {dock.open ? trayEl('sticky top-4 max-h-[calc(100vh-2rem)] w-64 shrink-0 2xl:w-80') : <TrayTab count={tray.length} onOpen={() => dock.set(true)} />}
          </div>
        </>
      ) : null}

      <Dialog open={notesOpen && notices_.length > 0} onOpenChange={setNotesOpen}>
        <DialogContent title="Notices" showClose>
          <div className="flex flex-col gap-3 text-ui-base text-ink">{notices_.map((n) => <React.Fragment key={n.key}>{n.body}</React.Fragment>)}</div>
        </DialogContent>
      </Dialog>

      <Dialog open={trayOpen} onOpenChange={setTrayOpen}>
        <DialogContent title={`Not assigned (${tray.length})`} showClose>
          {trayEl('max-h-[70dvh]', true)}
        </DialogContent>
      </Dialog>

      <MoveSheet
        visitsOn={visitsOn}
        busy={calendars.busy}
        trades={trades}
        holidays={shown?.holidays ?? {}}
        card={sheet?.card ?? null}
        fromDay={sheet?.fromDay ?? null}
        crews={shown?.crews ?? []}
        days={days}
        today={today}
        dayHours={dayHours}
        cellCardsOn={cellCardsOn}
        rollEnabled={Boolean(shown?.rollEnabled)}
        onOpenRecord={
          sheet?.openRecord
            ? (card) => {
                setSheet(null)
                openRecord(card)
              }
            : undefined
        }
        onMove={(item) => {
          setSheet(null)
          void moves.move([item])
        }}
        onUnschedule={
          canEdit
            ? (card) => {
                setSheet(null)
                void moves.unschedule(card)
              }
            : undefined
        }
        onRoll={(card, reason) => {
          setSheet(null)
          void moves.roll(card, reason)
        }}
        onClose={() => setSheet(null)}
      />

      <CustomerNoticeSheet notices={notices} onClose={() => setNotices(null)} />
      <ScheduleJobPanel jobId={jobId} canEditJobs={canEdit} tab={panel.tab} onTabChange={panel.setTab} onClose={panel.close} guard={panel.guard} canViewCosts={canViewCosts} canViewBilling={canViewBilling} schedule={canEdit ? scheduleEditSlot(Array.from(allCards.values()).filter((c) => c.jobId === jobId), (card) => setSheet({ card, fromDay: card.start })) : null} />
      <ScheduleVisitPanel
        open={Boolean(panel.id?.startsWith('visit:'))}
        card={panelCard}
        crewName={panelCard ? shown?.crews.find((c) => c.id === panelCard.column)?.name ?? (panelCard.columnName || 'Not assigned') : ''}
        onClose={panel.close}
        guard={panel.guard}
        recordKey={panel.id ?? undefined}
        edit={canEdit && panelCard ? scheduleEditSlot([panelCard], (card) => setSheet({ card, fromDay: card.start })) : null}
      />
    </div>
  )
}
