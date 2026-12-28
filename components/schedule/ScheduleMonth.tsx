'use client'

/**
 * Jobs → Schedule → Month (was "Calendar"): the company's month, a dot per day for how full it is across all crews (green fits,
 * red over), up to three cards a day ("+N more" opens the Day view), a job's crew that runs two days as ONE bar.
 * Drag a card to another day = the same move as the Week (crew unchanged; Undo 10 s). A Not assigned card dropped on a day is
 * scheduled right there, never a dialog: the trade's crew with the most free hours that day (the tray's own "Best" rule,
 * `bestFit`), else no crew and a "Needs crew" chip. Drag a bar's right edge to add or remove a day. Phone: tap a day, then tap
 * the card. Shared kit: schedule-kit.tsx.
 */
import * as React from 'react'
import Link from 'next/link'

import {
  CustomerNoticeSheet,
  CLAMP,
  PREVIEW_CHIP,
  MoveSheet,
  NotAssignedTray,
  ResizeHandle,
  ScheduleCard,
  scheduleEditSlot,
  ScheduleJobPanel,
  ScheduleVisitPanel,
  CAPACITY_FILL,
  bestForCard,
  useCrewCalendars,
  useTrayDock,
  useTrayFits,
  TrayTab,
  colorOf,
  dayLabel,
  isPhone,
  isWeekend,
  loadSchedule,
  resizePreview,
  tradeOfCard,
  trayItems,
  useHeld,
  useScheduleMoves,
  weekdayShort,
  withPendingQueue,
  ymdFmt,
  type MoveItem,
  type ScheduleData,
} from '@/components/schedule/schedule-kit'
import { MonthLabel, ScheduleToolbar, ScheduleWorkButton } from '@/components/schedule/ScheduleToolbar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { DEFAULT_CREW_DAY_HOURS, DEFAULT_SCHEDULE_WEEK_START } from '@/lib/crew-day'
import { UNASSIGNED, type DispatchCard } from '@/lib/dispatch'
import { capacityTone } from '@/lib/dispatch'
import { barsFor, cardsByDay, crewDoesTrade, crewlessReason, dayTone, dropPreview, hoursOnDay, monthDrop, monthWeeks, shiftMonth, trayCards, type BestFit, type DayTone, previewTone, offDayWords, DAY_PASSED, type DropPreview } from '@/lib/dispatch-week'
import type { CustomerNotice } from '@/lib/dispatch-week'
import { calendarDaySpan } from '@/lib/job-trades'
import { addDaysYmd } from '@/lib/service-plans'

export type ScheduleMonthProps = {
  today: string
  weekStartDay?: number
  dayHours?: number
  visitsOn: boolean
  canEdit: boolean
  canViewCosts: boolean
  canViewBilling: boolean
  initialDay?: string | null
}

/** Cards shown per day before "+N more". */
const SHOWN_LANES = 3
/** A month column is never thinner than a week's day (px) while Not assigned is open beside it. */
const MONTH_DAY_W = 140
const DOT_WORD: Record<DayTone, string> = { fits: 'room left', over: 'over', empty: 'nothing planned' }

export default function ScheduleMonth({ today, weekStartDay = DEFAULT_SCHEDULE_WEEK_START, dayHours = DEFAULT_CREW_DAY_HOURS, visitsOn, canEdit, canViewCosts, canViewBilling, initialDay = null }: ScheduleMonthProps) {
  const [anchor, setAnchor] = React.useState(() => `${(initialDay ?? today).slice(0, 7)}-01`)
  const weeks = React.useMemo(() => monthWeeks(anchor, weekStartDay), [anchor, weekStartDay])
  const days = React.useMemo(() => weeks.flat(), [weeks])
  const start = days[0]
  const end = days[days.length - 1]
  const [data, setData] = React.useState<ScheduleData | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [sheet, setSheet] = React.useState<{ card: DispatchCard; fromDay: string | null; openRecord?: boolean } | null>(null)
  const [trayOpen, setTrayOpen] = React.useState(false)
  const [tapped, setTapped] = React.useState<string | null>(null)
  const [target, setTarget] = React.useState<{ day: string; preview: DropPreview } | null>(null)
  const reads = React.useRef(0)
  const panel = useSidePanelUrl()
  const { held, ref: heldRef, pick } = useHeld()

  const read = React.useCallback(async () => {
    const mine = ++reads.current
    const d = await loadSchedule(start, end, visitsOn)
    if (mine === reads.current) {
      setData(d)
      setError(null)
    }
  }, [start, end, visitsOn])
  React.useEffect(() => {
    read().catch((e: Error) => setError(e.message))
  }, [read])
  const [notices, setNotices] = React.useState<CustomerNotice[] | null>(null)
  const overRef = React.useRef<(item: MoveItem) => number>(() => 0)
  const bestRef = React.useRef<(card: DispatchCard) => BestFit | null>(() => null)
  const moves = useScheduleMoves({ crews: data?.crews ?? [], canEdit, onChanged: () => read().catch(() => undefined), onNotice: setNotices, trades: data?.trades, overOf: (item) => overRef.current(item), onChange: (card) => setSheet({ card, fromDay: card.start }), holidays: data?.holidays, bestOf: (card) => bestRef.current(card) })
  /** The crews' shared calendars: the drop's crew pick and the suggestion both skip a busy crew. */
  const calendars = useCrewCalendars(start, end, data?.start === start && data.end === end ? data : null)
  // Not assigned folds where the seven days would be thinner than the week's (as in Week).
  const [setFrame, roomy] = useTrayFits(7 * MONTH_DAY_W)
  const dock = useTrayDock(roomy)

  const shown = data && data.start === start ? data : null
  const trades = React.useMemo(() => shown?.trades ?? [], [shown])
  const label = React.useCallback((slug: string) => trades.find((t) => t.slug === slug)?.label ?? slug, [trades])
  const byDay = React.useMemo(() => {
    const out = new Map<string, DispatchCard[]>()
    if (!shown) return out
    const all = new Map<string, DispatchCard>()
    cardsByDay({ days, today, scheduled: shown.scheduled, visits: shown.visits, tradeLabel: label, dayHours }).forEach((cards) => cards.forEach((c) => all.set(c.key, c)))
    const cards = withPendingQueue(Array.from(all.values()), trayCards(shown.queue, today, label), moves.pending)
    for (const d of days) out.set(d, cards.filter((c) => c.start !== null && d >= c.start && d < addDaysYmd(c.start, c.kind === 'trade' ? calendarDaySpan(c.installDays) : 1)))
    return out
  }, [shown, days, today, label, dayHours, moves.pending])
  const cellCardsOn = React.useCallback((day: string, crew: string) => (byDay.get(day) ?? []).filter((c) => c.column === crew), [byDay])
  const crewIds = React.useMemo(() => (shown?.crews ?? []).map((c) => c.id), [shown])
  const tray = React.useMemo(() => (shown ? trayItems(trayCards(shown.queue, today, label).filter((c) => !moves.pending[c.key]), shown.queue) : []), [shown, today, label, moves.pending])
  const allCards = React.useMemo(() => {
    const m = new Map<string, DispatchCard>()
    byDay.forEach((cards) => cards.forEach((c) => m.set(c.key, c)))
    tray.forEach((t) => m.set(t.card.key, t.card))
    return m
  }, [byDay, tray])
  const openRecord = (card: DispatchCard) => panel.open(card.jobId ?? card.key)
  const openCard = (card: DispatchCard) =>
    openInPanel(() => (canEdit && !card.locked && isPhone() ? (setTrayOpen(false), setSheet({ card, fromDay: card.start, openRecord: true })) : openRecord(card)))
  const panelCard = panel.id ? allCards.get(panel.id) ?? Array.from(allCards.values()).find((c) => c.jobId === panel.id) : undefined
  const jobId = panel.id && !panel.id.startsWith('visit:') ? panel.id : null
  const month = anchor.slice(0, 7)
  // A phone reads the month as a strip with one day's list under it, so a day is always picked there (today, else the 1st).
  const picked = tapped && days.includes(tapped) ? tapped : shown && isPhone() ? (today.startsWith(month) ? today : anchor) : null
  const agendaRef = React.useRef<HTMLElement>(null)
  const pickDay = (d: string) => {
    if (!isPhone()) return setTapped(picked === d ? null : d)
    setTapped(d)
    // The list is under the strip: bring it up when the strip pushes it off the screen.
    requestAnimationFrame(() => {
      const el = agendaRef.current
      if (el && el.getBoundingClientRect().top > window.innerHeight - 200) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }

  overRef.current = ({ card, target: t, lengthDays }: MoveItem) => {
    if (!days.includes(t.day)) return 0
    const sized = lengthDays ? { ...card, installDays: lengthDays } : card
    if ((t.crew ?? sized.column) !== UNASSIGNED) return dropPreview(sized, t, cellCardsOn, shown?.crews ?? [], today, dayHours).over
    // No crew: does the day still fit what all crews can hold?
    const total = dayTone((byDay.get(t.day) ?? []).filter((c) => c.key !== card.key), t.day, crewIds, dayHours)
    return total.capacity ? Math.max(0, total.planned + (hoursOnDay({ ...sized, start: t.day }, t.day, dayHours) ?? 0) - total.capacity) : 0
  }

  /**
   * Where Month drops go. A card keeps its own crew. Waiting work: among crews listed for the trade, not busy and with room that
   * day, the one with the most free hours (`bestFit`, the tray's own rule); nobody fits = no crew. Several dropped together each
   * count what the ones before took.
   */
  const itemsFor = (cards: readonly DispatchCard[], day: string, fromDay: string | null): MoveItem[] =>
    monthDrop(cards, day, fromDay, {
      crews: shown?.crews ?? [],
      matches: (card, c) => crewDoesTrade(card, c, trades),
      busy: calendars.busy,
      today,
      dayHours,
      cellCardsOn,
    })
  /** The tray's "Best" for a waiting card (same rule and days as the tray): tagged while it is dragged, and said if dropped elsewhere. */
  bestRef.current = (card: DispatchCard) => bestForCard(card, { crews: shown?.crews ?? [], trades, days, today, cellCardsOn, dayHours, holidays: shown?.holidays, busy: calendars.busy })
  const holidays = shown?.holidays ?? {}
  const drop = async (day: string) => {
    const h = heldRef.current
    pick(null)
    setTarget(null)
    if (!h || !canEdit) return
    const preview = previewFor(day, h)
    if (!preview.ok) return moves.refuse(preview)
    if (h.resize) {
      const card = h.cards[0]
      return void (await moves.move([{ card, target: { fromDay: null, day: card.start as string, crew: null }, lengthDays: resizePreview(card, day).lengthDays }]))
    }
    await moves.move(itemsFor(h.cards, day, h.fromDay))
  }
  const previewFor = (day: string, h = heldRef.current): DropPreview => {
    if (!h) return { ok: false, over: 0, text: '' }
    if (h.resize) return resizePreview(h.cards[0], day)
    if (h.cards.length > 1) return day < today ? { ok: false, over: 0, text: DAY_PASSED } : { ok: true, over: 0, text: `${h.cards.length} jobs` }
    const [item] = itemsFor(h.cards, day, h.fromDay)
    const p = dropPreview(item.card, item.target, cellCardsOn, shown?.crews ?? [], today, dayHours)
    if (!p.ok) return p
    const crewless = (item.target.crew ?? item.card.column) === UNASSIGNED
    const over = crewless ? overRef.current(item) : p.over
    const name = item.auto ? shown?.crews.find((c) => c.id === item.target.crew)?.name : null
    return { ...p, over, text: crewless && over > 0 ? `Needs crew · day over by ${Math.round(over * 10) / 10}h` : name ? `${name} · ${p.text}` : p.text }
  }

  /** While a card is held: every day's answer (good = gold, full or refused = red with the reason) and the best day. */
  const hints = React.useMemo(() => {
    if (!held || held.resize || held.cards.length !== 1) return null
    const out = new Map<string, DropPreview & { tone: 'ok' | 'warn' | 'bad' }>()
    const card = held.cards[0]
    for (const d of days) {
      if (d < today) continue
      const p = previewFor(d, held)
      // A waiting trade no crew can take that day lands with no crew: say why ("full" only at real capacity).
      const crewless = !card.start && card.kind === 'trade' && p.ok && itemsFor([card], d, null)[0]?.target.crew === null
      const trade = trades.find((t) => t.slug === tradeOfCard(card, trades))
      const reason = crewless
        ? crewlessReason({ card, crews: shown?.crews ?? [], matches: (c) => crewDoesTrade(card, c, trades), busy: calendars.busy, day: d, cellCardsOn, dayHours, tradeName: trade?.label ?? card.what.split(' · ')[0] })
        : null
      const off = holidays[d] || isWeekend(d)
      const tone = p.warn ? 'warn' : !p.ok || p.over > 0 || reason?.toLowerCase().endsWith('crews full') ? 'bad' : off || reason ? 'warn' : 'ok'
      const text = reason ?? (tone === 'warn' ? offDayWords(holidays[d]) : p.text)
      out.set(d, { ...p, text, tone })
    }
    const best = bestRef.current(card)
    return { byDay: out, best: best?.day ?? null, bestCrew: best ? best.crewName.split(/\s+/)[0] : null }
  }, [held, byDay]) // eslint-disable-line react-hooks/exhaustive-deps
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
      fitDays={days.filter((d) => d >= today)}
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

  const pickedCards = picked ? byDay.get(picked) ?? [] : []

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3 text-ink max-sm:pb-56">
      <ScheduleToolbar
        dates={{ unit: 'month', label: <MonthLabel text={ymdFmt(anchor, { month: 'long', year: 'numeric' })} />, onPrev: () => setAnchor(shiftMonth(anchor, -1)), onNext: () => setAnchor(shiftMonth(anchor, 1)), onToday: () => setAnchor(`${today.slice(0, 7)}-01`), current: month === today.slice(0, 7) }}
        actions={shown ? <ScheduleWorkButton count={tray.length} canEdit={canEdit} onOpen={() => dock.reveal(() => setTrayOpen(true))} /> : null}
      />
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-ui border border-surface-line bg-surface p-3 text-ui-sm font-semibold text-danger">
          {error}
          <Button variant="secondary" onClick={() => void read().catch((e: Error) => setError(e.message))}>Try again</Button>
        </div>
      ) : null}
      {!shown && !error ? <p className="text-ui-sm text-ink">Loading…</p> : null}
      {shown?.moreVisits ? <p role="status" className="text-ui-sm font-semibold text-ink">Not every visit fits the month view. See the Visits tab for the full list.</p> : null}
      {shown ? (
        <>
          <div ref={setFrame} className="flex items-start gap-4">
            {/* The smallest phones let the month reach the edges, so each of its seven days is still a 44px tap. */}
            <div className="sched-panel min-w-0 flex-1 overflow-hidden border border-surface-line bg-surface max-[359px]:-mx-2.5">
              <div className="grid grid-cols-7 border-b border-surface-line">
                {weeks[0].map((d) => (
                  <div key={d} className="py-2 text-center text-ui-sm font-semibold uppercase tracking-wider text-ink">{weekdayShort(d)}</div>
                ))}
              </div>
              {weeks.map((week) => {
                const { bars, lanes } = barsFor(week, week.map((d) => byDay.get(d) ?? []))
                // One over shows rather than a "+1 more" that takes the same room.
                const shownLanes = lanes === SHOWN_LANES + 1 ? lanes : Math.min(lanes, SHOWN_LANES)
                const visible = bars.filter((b) => b.lane < shownLanes)
                // A week gone by with nothing on it stays short.
                const quiet = week.every((d) => d < today && !byDay.get(d)?.length)
                return (
                  <div
                    key={week[0]}
                    className={`relative grid grid-cols-7 border-b border-surface-line last:border-b-0 ${quiet ? '' : 'lg:min-h-[120px]'}`}
                    style={{ gridTemplateRows: `auto repeat(${shownLanes}, auto) auto 1fr` }}
                    onDragOver={(e) => {
                      if (!heldRef.current || !canEdit) return
                      const rect = e.currentTarget.getBoundingClientRect()
                      const idx = Math.floor(((e.clientX - rect.left) / rect.width) * 7)
                      const day = week[idx]
                      if (!day) return
                      e.preventDefault()
                      if (target?.day !== day) setTarget({ day, preview: previewFor(day) })
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(null)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const rect = e.currentTarget.getBoundingClientRect()
                      const day = week[Math.floor(((e.clientX - rect.left) / rect.width) * 7)] ?? target?.day
                      if (day) void drop(day)
                    }}
                  >
                    {week.map((d, i) => {
                      const cards = byDay.get(d) ?? []
                      const tone = dayTone(cards, d, crewIds, dayHours)
                      const hidden = cards.filter((c) => !visible.some((b) => b.card.key === c.key)).length
                      const isTarget = target?.day === d
                      const hint = hints?.byDay.get(d)
                      const good = (p: DropPreview) => previewTone(p) === 'ok'
                      /** The day under the pointer: a holiday or weekend stays amber there too (it still books, and asks). */
                      const heldTone = (p: DropPreview, day: 'ok' | 'warn' | 'bad' | undefined) => (p.warn ? 'warn' : !good(p) || day === 'bad' ? 'bad' : day ?? 'ok')
                      // Held: every good day gold, every full / refused day red; the one under the pointer is stronger.
                      const glow = isTarget ? { ok: 'sched-cell-target', warn: 'sched-cell-warn', bad: 'sched-cell-over' }[heldTone(target.preview, hint?.tone)] : hint ? `sched-cell-${hint.tone}` : ''
                      const holiday = holidays[d]
                      const off = Boolean(holiday) || isWeekend(d)
                      const dim = d.slice(0, 7) !== month || d < today
                      // Visits nobody gave hours are said in words: a day of them never reads "0/56h" or "room left".
                      const noHours = tone.unknown ? `${tone.unknown} ${tone.unknown === 1 ? 'visit' : 'visits'}, no hours set` : ''
                      const hours = Math.round(tone.planned * 10) / 10
                      const share = tone.capacity ? Math.min(100, Math.round((tone.planned / tone.capacity) * 100)) : 100
                      /** Nothing but unset hours: no bar, no figure. */
                      const unsized = Boolean(noHours) && !tone.planned
                      return (
                        <React.Fragment key={d}>
                          <div aria-hidden="true" className={`${i ? 'border-l' : ''} border-surface-line ${off ? 'sched-cell-off' : ''} ${glow} ${picked === d ? 'ring-2 ring-inset ring-ink' : ''}`} style={{ gridColumn: i + 1, gridRow: `1 / -1` }} />
                          <button
                            type="button"
                            onClick={() => pickDay(d)}
                            aria-label={`${dayLabel(d)}: ${cards.length} item${cards.length === 1 ? '' : 's'}, ${noHours && tone.tone === 'fits' ? noHours : noHours ? `${DOT_WORD[tone.tone]}, ${noHours}` : DOT_WORD[tone.tone]}${holiday ? `, ${holiday}` : ''}${tone.crewsOver ? `, ${tone.crewsOver} ${tone.crewsOver === 1 ? 'crew' : 'crews'} over` : ''}`}
                            aria-pressed={picked === d}
                            data-day={d}
                            className={`relative flex min-h-tap scroll-mt-20 flex-col items-stretch px-1 pt-1 text-left max-lg:items-center lg:px-2 ${quiet ? '' : 'max-lg:min-h-[4.25rem]'} ${isTarget || hint ? 'z-30' : 'z-10'}`}
                            style={{ gridColumn: i + 1, gridRow: 1 }}
                          >
                            <span className="flex items-center justify-between gap-1">
                              {/* The one today marker: the gold circle. A phone's holiday is a small amber mark; the list names it. */}
                              <span className={`sched-num inline-flex h-7 min-w-7 items-center justify-center px-1.5 text-ui-sm font-bold ${d === today ? 'rounded-full bg-brand-200 text-brand-900' : dim ? 'text-ink-muted' : 'text-ink'}`}>{ymdFmt(d, { day: 'numeric' })}</span>
                              {holiday ? <span aria-hidden="true" title={holiday} data-testid="holiday-mark" className="h-2 w-2 shrink-0 rounded-full bg-amber-600 lg:hidden" /> : null}
                              {holiday ? <span title={holiday} className={`${CLAMP} flex-1 text-ui-sm font-semibold leading-tight text-ink max-lg:hidden`}>{holiday}</span> : null}
                            </span>
                            {/* While a card is held, each day's answer lies over the cell: picking a card up moves nothing. */}
                            <span className="pointer-events-none absolute inset-x-0.5 top-9 hidden text-ui-sm font-semibold leading-tight lg:block">
                              {isTarget && target.preview.text ? (
                                <span role="status" className={`sched-num block break-words rounded-ui px-1 font-bold ${PREVIEW_CHIP[heldTone(target.preview, hint?.tone)]}`}>
                                  {hint && hint.tone !== 'ok' && hint.text ? hint.text : target.preview.text}
                                </span>
                              ) : hints?.best === d ? (
                                <span /* ui-ok: best-day tag while dragging */ className={`${CLAMP} rounded-ui bg-brand-700 px-1.5 font-bold text-white`}>Best · {hints.bestCrew}</span>
                              ) : hint && hint.tone !== 'ok' && hint.text ? (
                                <span className={`block break-words rounded-ui bg-surface px-1 ${hint.tone === 'bad' ? 'text-danger' : 'text-amber-900'}`}>{hint.text}</span>
                              ) : null}
                            </span>
                          </button>
                          {cards.length ? (
                            // Phone: how many jobs, as a filled badge at the foot of the cell (never read as part of the date).
                            <span aria-hidden="true" /* ui-ok: phone job-count badge */ className={`sched-num pointer-events-none relative z-10 mb-2 inline-flex h-5 min-w-5 items-center justify-center self-end justify-self-center rounded-full ${tone.crewsOver ? 'bg-danger' : 'bg-brand-700'} px-1 text-ui-sm font-bold text-white lg:hidden`} style={{ gridColumn: i + 1, gridRow: 1 }}>
                              {cards.length}
                            </span>
                          ) : null}
                          {tone.tone !== 'empty' && !unsized ? (
                            // Phone: the same bar, thin, under the count.
                            <span aria-hidden="true" data-testid="phone-load" className="pointer-events-none relative z-10 mx-1 mb-0.5 block h-1 self-end overflow-hidden rounded-full bg-surface-line lg:hidden" style={{ gridColumn: i + 1, gridRow: 1 }}>
                              <span className={`block h-1 rounded-full ${CAPACITY_FILL[capacityTone(tone.planned, tone.capacity)]}`} style={{ width: `${share}%` }} />
                            </span>
                          ) : null}
                          {tone.tone !== 'empty' ? (
                            // How full the day is, at the foot of the cell (never under the date, where it read as a second today marker).
                            <span title={unsized ? noHours : noHours ? `${hours}h planned, plus ${noHours}` : `${hours} of ${tone.capacity}h planned`} className="relative z-10 mx-2 mb-1 hidden flex-wrap items-center gap-x-1 self-end lg:flex" style={{ gridColumn: i + 1, gridRow: '-2 / -1' }}>
                              {unsized ? null : (
                                <span aria-hidden="true" className="block h-1 min-w-4 flex-1 overflow-hidden rounded-full bg-surface-line">
                                  <span className={`block h-1 rounded-full ${CAPACITY_FILL[capacityTone(tone.planned, tone.capacity)]}`} style={{ width: `${share}%` }} />
                                </span>
                              )}
                              {/* The bar is the day's total; one crew over its own day is said in words, not by turning a half-full bar red. */}
                              {tone.crewsOver ? <span className="whitespace-nowrap text-ui-sm font-semibold text-danger">{tone.crewsOver} {tone.crewsOver === 1 ? 'crew' : 'crews'} over</span> : unsized ? null : <span className="sched-num whitespace-nowrap text-ui-sm font-semibold text-ink">{noHours ? `${hours}h` : `${hours}/${tone.capacity}h`}</span>}
                              {noHours ? <span data-testid="no-hours" className="basis-full text-ui-sm font-semibold leading-tight text-ink">{noHours}</span> : null}
                            </span>
                          ) : null}
                          {hidden > 0 ? (
                            <Link href={`/ops/schedule?view=day&day=${d}`} className="relative z-10 mx-1 mb-1 hidden min-h-[28px] items-center rounded-ui px-1.5 text-ui-sm font-semibold text-ink hover:bg-surface-subtle lg:inline-flex" style={{ gridColumn: i + 1, gridRow: shownLanes + 2 }}>
                              +{hidden} more
                            </Link>
                          ) : null}
                        </React.Fragment>
                      )
                    })}
                    {visible.map((bar) => {
                      const card = bar.card
                      const movable = canEdit && !card.locked && !moves.saving(card.key)
                      return (
                        <div key={card.key} data-bar={card.key} className="relative z-10 hidden min-w-0 px-1 py-0.5 lg:block" style={{ gridColumn: `${bar.col + 1} / span ${bar.span}`, gridRow: bar.lane + 2 }}>
                          <ScheduleCard
                            card={card}
                            color={colorOf(card, trades)}
                            dayHours={dayHours}
                            compact
                            crewName={card.column === UNASSIGNED ? null : shown.crews.find((c) => c.id === card.column)?.name ?? card.columnName ?? null}
                            canDrag={movable}
                            canEdit={canEdit}
                            lifted={Boolean(held?.cards.some((c) => c.key === card.key))}
                            saving={moves.saving(card.key)}
                            clippedStart={bar.clippedStart}
                            clippedEnd={bar.clippedEnd}
                            onOpen={openCard(card)}
                            onDragStart={(e) => {
                              e.dataTransfer.effectAllowed = 'move'
                              e.dataTransfer.setData('text/plain', card.key)
                              pick({ cards: [card], fromDay: week[bar.col] })
                            }}
                            onDragEnd={() => {
                              pick(null)
                              setTarget(null)
                            }}
                          />
                          {movable && card.kind === 'trade' && !bar.clippedEnd && !bar.clippedStart ? (
                            <ResizeHandle
                              card={card}
                              onDragStart={() => pick({ cards: [card], fromDay: week[bar.col], resize: true })}
                              onDragEnd={() => {
                                pick(null)
                                setTarget(null)
                              }}
                            />
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
            {dock.open ? trayEl('sticky top-4 hidden max-h-[calc(100vh-2rem)] w-64 shrink-0 lg:flex 2xl:w-80') : <TrayTab count={tray.length} onOpen={() => dock.set(true)} />}
          </div>
          {picked ? (
            <section ref={agendaRef} aria-label={dayLabel(picked)} className="sched-panel flex flex-col gap-2 border border-surface-line bg-surface p-3">
              <h3 className="flex items-center justify-between gap-2 text-ui-section font-semibold text-ink">
                <span>{dayLabel(picked)}{holidays[picked] ? <span className="text-ui-sm font-semibold"> · {holidays[picked]}</span> : null}</span>
                <Link href={`/ops/schedule?view=day&day=${picked}`} className="inline-flex min-h-tap items-center rounded-ui px-2 text-ui-sm font-semibold text-ink hover:bg-surface-subtle">Open the day</Link>
              </h3>
              {pickedCards.length === 0 ? <p className="text-ui-sm text-ink">Nothing on this day.</p> : null}
              {pickedCards.map((card) => {
                const movable = canEdit && !card.locked && !moves.saving(card.key)
                return <ScheduleCard key={card.key} card={card} color={colorOf(card, trades)} dayHours={dayHours} canDrag={false} canEdit={canEdit} saving={moves.saving(card.key)} onOpen={openCard(card)} onMove={movable ? () => setSheet({ card, fromDay: picked }) : undefined} extra={<span className="text-ui-sm font-semibold text-ink">{card.column === UNASSIGNED ? 'No crew' : shown.crews.find((c) => c.id === card.column)?.name ?? card.columnName ?? ''}</span>} />
              })}
            </section>
          ) : null}
        </>
      ) : null}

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
        onOpenRecord={
          sheet?.openRecord
            ? (card) => {
                setSheet(null)
                openRecord(card)
              }
            : undefined
        }
        crews={shown?.crews ?? []}
        days={days}
        today={today}
        dayHours={dayHours}
        cellCardsOn={cellCardsOn}
        onMove={(item) => {
          setSheet(null)
          void moves.move([item])
        }}
        onClose={() => setSheet(null)}
      />
      <CustomerNoticeSheet notices={notices} onClose={() => setNotices(null)} />
      <ScheduleJobPanel jobId={jobId} canEditJobs={canEdit} tab={panel.tab} onTabChange={panel.setTab} onClose={panel.close} guard={panel.guard} canViewCosts={canViewCosts} canViewBilling={canViewBilling} schedule={canEdit ? scheduleEditSlot(Array.from(allCards.values()).filter((c) => c.jobId === jobId), (card) => setSheet({ card, fromDay: card.start })) : null} />
      <ScheduleVisitPanel open={Boolean(panel.id?.startsWith('visit:'))} card={panelCard} crewName={panelCard ? shown?.crews.find((c) => c.id === panelCard.column)?.name ?? (panelCard.columnName || 'Not assigned') : ''} onClose={panel.close} guard={panel.guard} recordKey={panel.id ?? undefined} edit={canEdit && panelCard ? scheduleEditSlot([panelCard], (card) => setSheet({ card, fromDay: card.start })) : null} />
    </div>
  )
}
