'use client'

/**
 * Jobs → Schedule → Month (was "Calendar"): the company's month, a dot per day for how full it is across all crews (green fits,
 * amber near, red over), up to three cards a day ("+N more" opens the Day view), a job's crew that runs two days as ONE bar.
 * Drag a card to another day = the same move as the Week (crew unchanged; Undo 10 s); a Not assigned card dropped on a day
 * opens the Move… sheet on that day to pick the crew. Phone: tap a day, then "Move…". Shared kit: schedule-kit.tsx.
 */
import * as React from 'react'
import Link from 'next/link'

import {
  CustomerNoticeSheet,
  MoveSheet,
  NotAssignedTray,
  ScheduleCard,
  ScheduleJobPanel,
  ScheduleVisitPanel,
  colorOf,
  dayLabel,
  heldPreview,
  isWeekend,
  loadSchedule,
  trayItems,
  useHeld,
  useScheduleMoves,
  weekdayShort,
  withPending,
  ymdFmt,
  type ScheduleData,
} from '@/components/schedule/schedule-kit'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { DEFAULT_CREW_DAY_HOURS, DEFAULT_SCHEDULE_WEEK_START } from '@/lib/crew-day'
import { UNASSIGNED, type DispatchCard } from '@/lib/dispatch'
import { barsFor, cardsByDay, dayTone, monthWeeks, shiftMonth, trayCards, unassignedCards, type DayTone, type DropPreview } from '@/lib/dispatch-week'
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
const DOT: Record<DayTone, string> = { fits: 'bg-emerald-600', near: 'bg-amber-500', over: 'bg-danger', empty: 'bg-transparent' } /* the day's load bar */
const DOT_WORD: Record<DayTone, string> = { fits: 'room left', near: 'nearly full', over: 'over', empty: 'nothing planned' }

export default function ScheduleMonth({ today, weekStartDay = DEFAULT_SCHEDULE_WEEK_START, dayHours = DEFAULT_CREW_DAY_HOURS, visitsOn, canEdit, canViewCosts, canViewBilling, initialDay = null }: ScheduleMonthProps) {
  const [anchor, setAnchor] = React.useState(() => `${(initialDay ?? today).slice(0, 7)}-01`)
  const weeks = React.useMemo(() => monthWeeks(anchor, weekStartDay), [anchor, weekStartDay])
  const days = React.useMemo(() => weeks.flat(), [weeks])
  const start = days[0]
  const end = days[days.length - 1]
  const [data, setData] = React.useState<ScheduleData | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [sheet, setSheet] = React.useState<{ card: DispatchCard; fromDay: string | null; day?: string | null } | null>(null)
  const [trayOpen, setTrayOpen] = React.useState(false)
  const [picked, setPicked] = React.useState<string | null>(null)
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
  const moves = useScheduleMoves({ crews: data?.crews ?? [], canEdit, onChanged: () => read().catch(() => undefined), onNotice: setNotices })

  const shown = data && data.start === start ? data : null
  const trades = React.useMemo(() => shown?.trades ?? [], [shown])
  const label = React.useCallback((slug: string) => trades.find((t) => t.slug === slug)?.label ?? slug, [trades])
  const byDay = React.useMemo(() => {
    const out = new Map<string, DispatchCard[]>()
    if (!shown) return out
    const all = new Map<string, DispatchCard>()
    cardsByDay({ days, today, scheduled: shown.scheduled, visits: shown.visits, tradeLabel: label, dayHours }).forEach((cards) => cards.forEach((c) => all.set(c.key, c)))
    const cards = withPending(Array.from(all.values()), moves.pending)
    for (const d of days) out.set(d, cards.filter((c) => c.start !== null && d >= c.start && d < addDaysYmd(c.start, c.kind === 'trade' ? calendarDaySpan(c.installDays) : 1)))
    return out
  }, [shown, days, today, label, dayHours, moves.pending])
  const cellCardsOn = React.useCallback((day: string, crew: string) => (byDay.get(day) ?? []).filter((c) => c.column === crew), [byDay])
  const crewIds = React.useMemo(() => (shown?.crews ?? []).map((c) => c.id), [shown])
  const tray = React.useMemo(() => (shown ? trayItems(trayCards(shown.queue, today, label).filter((c) => !moves.pending[c.key]), shown.queue, unassignedCards(byDay)) : []), [shown, today, label, moves.pending, byDay])
  const allCards = React.useMemo(() => {
    const m = new Map<string, DispatchCard>()
    byDay.forEach((cards) => cards.forEach((c) => m.set(c.key, c)))
    tray.forEach((t) => m.set(t.card.key, t.card))
    return m
  }, [byDay, tray])
  const openCard = (card: DispatchCard) => openInPanel(() => panel.open(card.jobId ?? card.key))
  const panelCard = panel.id ? allCards.get(panel.id) ?? Array.from(allCards.values()).find((c) => c.jobId === panel.id) : undefined
  const jobId = panel.id && !panel.id.startsWith('visit:') ? panel.id : null
  const month = anchor.slice(0, 7)

  /** A month drop keeps the crew. A card with no crew yet (Not assigned) opens the Move… sheet on that day. */
  const drop = async (day: string) => {
    const h = heldRef.current
    pick(null)
    setTarget(null)
    if (!h || !canEdit) return
    const needCrew = h.cards.filter((c) => c.column === UNASSIGNED && c.kind === 'trade')
    if (needCrew.length) return setSheet({ card: needCrew[0], fromDay: null, day })
    await moves.move(h.cards.map((card) => ({ card, target: { fromDay: card.start ? h.fromDay : null, day, crew: null } })))
  }
  const previewFor = (day: string): DropPreview => {
    const h = heldRef.current
    if (!h) return { ok: false, over: 0, text: '' }
    if (h.cards.some((c) => c.column === UNASSIGNED && c.kind === 'trade')) {
      const t = dayTone(byDay.get(day) ?? [], day, crewIds, dayHours)
      return day < today ? { ok: false, over: 0, text: 'That day has passed' } : { ok: true, over: 0, text: `Pick a crew · ${Math.round(t.spare * 10) / 10}h spare` }
    }
    return heldPreview(h, { day, crew: null }, cellCardsOn, shown?.crews ?? [], today, dayHours)
  }

  const trayEl = (className: string) => (
    <NotAssignedTray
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
    <div className="mx-auto flex max-w-[1800px] flex-col gap-4 px-4 py-5 text-ink">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-ui-xl font-bold text-ink">{ymdFmt(anchor, { month: 'long', year: 'numeric' })}</h2>
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="icon" aria-label="Previous month" onClick={() => setAnchor(shiftMonth(anchor, -1))}>‹</Button>
          <Button variant="secondary" onClick={() => setAnchor(`${today.slice(0, 7)}-01`)}>Today</Button>
          <Button variant="secondary" size="icon" aria-label="Next month" onClick={() => setAnchor(shiftMonth(anchor, 1))}>›</Button>
        </div>
      </header>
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
          <Button variant="secondary" className="w-full justify-between lg:hidden" onClick={() => setTrayOpen(true)}>
            <span>Not assigned</span>
            <span className="sched-num">({tray.length})</span>
          </Button>
          <div className="flex items-start gap-4">
            <div className="sched-panel min-w-0 flex-1 overflow-hidden border border-surface-line bg-surface">
              <div className="grid grid-cols-7 border-b border-surface-line">
                {weeks[0].map((d) => (
                  <div key={d} className="py-2 text-center text-ui-sm font-semibold uppercase tracking-wider text-ink">{weekdayShort(d)}</div>
                ))}
              </div>
              {weeks.map((week) => {
                const { bars, lanes } = barsFor(week, week.map((d) => byDay.get(d) ?? []))
                const visible = bars.filter((b) => b.lane < SHOWN_LANES)
                return (
                  <div
                    key={week[0]}
                    className="relative grid grid-cols-7 border-b border-surface-line last:border-b-0"
                    style={{ gridTemplateRows: `auto repeat(${Math.min(lanes, SHOWN_LANES)}, auto) auto 1fr`, minHeight: 120 }}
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
                      if (target && target.preview.ok) void drop(target.day)
                      else {
                        pick(null)
                        setTarget(null)
                      }
                    }}
                  >
                    {week.map((d, i) => {
                      const cards = byDay.get(d) ?? []
                      const tone = dayTone(cards, d, crewIds, dayHours)
                      const hidden = cards.filter((c) => !visible.some((b) => b.card.key === c.key)).length
                      const isTarget = target?.day === d
                      const glow = isTarget ? (target.preview.ok && target.preview.over === 0 ? 'sched-cell-target' : 'sched-cell-over') : ''
                      return (
                        <React.Fragment key={d}>
                          <div aria-hidden="true" className={`${i ? 'border-l' : ''} border-surface-line ${d.slice(0, 7) !== month || d < today || isWeekend(d) ? 'bg-surface-subtle' : ''} ${d === today ? 'sched-today' : ''} ${glow}`} style={{ gridColumn: i + 1, gridRow: `1 / -1` }} />
                          <button
                            type="button"
                            onClick={() => setPicked(picked === d ? null : d)}
                            aria-label={`${dayLabel(d)}: ${cards.length} item${cards.length === 1 ? '' : 's'}, ${DOT_WORD[tone.tone]}`}
                            aria-pressed={picked === d}
                            className="relative z-10 flex min-h-tap flex-col items-stretch gap-1 px-2 pt-1 text-left"
                            style={{ gridColumn: i + 1, gridRow: 1 }}
                          >
                            <span className="flex items-center justify-between gap-1">
                              <span className={`sched-num inline-flex h-7 min-w-7 items-center justify-center px-1.5 text-ui-sm font-bold ${d === today ? 'rounded-full bg-brand-200 text-brand-900' : d.slice(0, 7) === month && d >= today ? 'text-ink' : 'text-ink-muted'}`}>{ymdFmt(d, { day: 'numeric' })}</span>
                              {cards.length ? <span aria-hidden="true" className="sched-num text-ui-sm font-semibold text-ink lg:hidden">{cards.length}</span> : null}
                            </span>
                            {tone.tone !== 'empty' ? (
                              <span aria-hidden="true" title={`${Math.round(tone.planned * 10) / 10} of ${tone.capacity}h planned`} className="block h-1 overflow-hidden rounded-full bg-surface-line">
                                <span className={`block h-1 rounded-full ${DOT[tone.tone]}`} style={{ width: `${tone.capacity ? Math.min(100, Math.round((tone.planned / tone.capacity) * 100)) : 100}%` }} />
                              </span>
                            ) : (
                              <span aria-hidden="true" className="block h-1" />
                            )}
                          </button>
                          {isTarget ? (
                            <span role="status" className={`sched-num relative z-30 mx-1 rounded-ui px-1.5 py-0.5 text-center text-ui-sm font-bold shadow-sm ${target.preview.ok && target.preview.over === 0 ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-danger'}`} style={{ gridColumn: i + 1, gridRow: 2 }}>
                              {target.preview.text}
                            </span>
                          ) : null}
                          {hidden > 0 ? (
                            <Link href={`/ops/schedule?view=day&day=${d}`} className="relative z-10 mx-1 mb-1 inline-flex min-h-[28px] items-center rounded-ui px-1.5 text-ui-sm font-semibold text-ink hover:bg-surface-subtle" style={{ gridColumn: i + 1, gridRow: Math.min(lanes, SHOWN_LANES) + 2 }}>
                              +{hidden} more
                            </Link>
                          ) : null}
                        </React.Fragment>
                      )
                    })}
                    {visible.map((bar) => {
                      const card = bar.card
                      const movable = canEdit && !card.locked && !moves.pending[card.key]
                      return (
                        <div key={card.key} className="relative z-10 hidden min-w-0 px-1 py-0.5 lg:block" style={{ gridColumn: `${bar.col + 1} / span ${bar.span}`, gridRow: bar.lane + 2 }}>
                          <ScheduleCard
                            card={card}
                            color={colorOf(card, trades)}
                            dayHours={dayHours}
                            compact
                            canDrag={movable}
                            canEdit={canEdit}
                            lifted={Boolean(held?.cards.some((c) => c.key === card.key))}
                            saving={Boolean(moves.pending[card.key])}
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
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
            {trayEl('sticky top-4 hidden max-h-[calc(100vh-2rem)] w-72 shrink-0 lg:flex 2xl:w-80')}
          </div>
          {picked ? (
            <section aria-label={dayLabel(picked)} className="sched-panel flex flex-col gap-2 border border-surface-line bg-surface p-3">
              <h3 className="flex items-center justify-between text-ui-base font-bold text-ink">
                {dayLabel(picked)}
                <Link href={`/ops/schedule?view=day&day=${picked}`} className="inline-flex min-h-tap items-center rounded-ui px-2 text-ui-sm font-semibold text-ink hover:bg-surface-subtle">Open the day</Link>
              </h3>
              {pickedCards.length === 0 ? <p className="text-ui-sm text-ink">Nothing on this day.</p> : null}
              {pickedCards.map((card) => {
                const movable = canEdit && !card.locked && !moves.pending[card.key]
                return <ScheduleCard key={card.key} card={card} color={colorOf(card, trades)} dayHours={dayHours} canDrag={false} canEdit={canEdit} saving={Boolean(moves.pending[card.key])} onOpen={openCard(card)} onMove={movable ? () => setSheet({ card, fromDay: picked }) : undefined} extra={<span className="text-ui-sm font-semibold text-ink">{card.column === UNASSIGNED ? 'No crew' : shown.crews.find((c) => c.id === card.column)?.name ?? card.columnName ?? ''}</span>} />
              })}
            </section>
          ) : null}
        </>
      ) : null}

      <Dialog open={trayOpen} onOpenChange={setTrayOpen}>
        <DialogContent title="Not assigned" showClose>
          {trayEl('max-h-[70dvh]')}
        </DialogContent>
      </Dialog>

      <MoveSheet
        card={sheet?.card ?? null}
        fromDay={sheet?.fromDay ?? null}
        initialDay={sheet?.day ?? null}
        crews={shown?.crews ?? []}
        days={days}
        today={today}
        dayHours={dayHours}
        cellCardsOn={cellCardsOn}
        keepCrew={Boolean(sheet && sheet.card.column !== UNASSIGNED)}
        onMove={(item) => {
          setSheet(null)
          void moves.move([item])
        }}
        onClose={() => setSheet(null)}
      />
      <CustomerNoticeSheet notices={notices} onClose={() => setNotices(null)} />
      <ScheduleJobPanel jobId={jobId} tab={panel.tab} onTabChange={panel.setTab} onClose={panel.close} guard={panel.guard} canViewCosts={canViewCosts} canViewBilling={canViewBilling} />
      <ScheduleVisitPanel open={Boolean(panel.id?.startsWith('visit:'))} card={panelCard} crewName={panelCard ? shown?.crews.find((c) => c.id === panelCard.column)?.name ?? (panelCard.columnName || 'Not assigned') : ''} onClose={panel.close} guard={panel.guard} recordKey={panel.id ?? undefined} />
    </div>
  )
}
