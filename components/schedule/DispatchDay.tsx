'use client'

/**
 * Jobs → Schedule → Day · crews ("Dispatch"): one day, one column per crew (planned vs free hours), and Not assigned pinned on
 * the right. Drag a card to another crew, or from Not assigned onto a crew; "Move to crew…" is the non-drag way. Moves, Undo
 * and the capacity preview are the Schedule's shared kit (components/schedule/schedule-kit.tsx, lib/dispatch-week.ts), the same
 * as Week and Month. Rows and writes are the schedule screens' own APIs (lib/dispatch.ts). No money on the cards.
 */
import * as React from 'react'
import Link from 'next/link'

import { EmergencyBadge } from '@/components/schedule/EmergencyBadge'
import { LockableArticle, LockMark } from '@/components/schedule/LockedCard'
import { LotUnder } from '@/components/schedule/lot-lines'
import {
  CustomerNoticeSheet,
  CLAMP,
  PREVIEW_CHIP,
  FleetDownChip,
  useFleetDown,
  MoveSheet,
  NoCrewIcon,
  NotAssignedTray,
  AccessLine,
  StatusMark,
  CAPACITY_FILL,
  scheduleEditSlot,
  ScheduleJobPanel,
  ScheduleVisitPanel,
  cardTimeText,
  heldPreview,
  isPhone,
  loadSchedule,
  trayItems,
  useHeld,
  useScheduleMoves,
  withPendingQueue,
  type MoveItem,
  type ScheduleData,
  bestForCard,
  spareLabel,
  useCrewCalendars,
  useTrayDock,
  TrayTab,
  isWeekend,
} from '@/components/schedule/schedule-kit'
import { ScheduleToolbar, ScheduleWorkButton, DayLabel } from '@/components/schedule/ScheduleToolbar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { canMoveTo, capacityTone, crewLoad, dispatchCards, dispatchColumns, UNASSIGNED, type DispatchCard } from '@/lib/dispatch'
import { dayTone, dropPreview, wrongTradeNote, trayCards, type BestFit, previewTone, type DropPreview } from '@/lib/dispatch-week'
import type { CustomerNotice } from '@/lib/dispatch-week'
import { DEFAULT_CREW_DAY_HOURS } from '@/lib/crew-day'
import { formatDateWeekday } from '@/lib/format'
import { calendarDaySpan } from '@/lib/job-trades'
import { addDaysYmd } from '@/lib/service-plans'

export type DispatchDayProps = {
  initialDay: string
  /** Today in the company's time zone, decided on the server. */
  today: string
  visitsOn: boolean
  /** `jobs:edit`, the schedule screen's own gate. The write routes check it again. */
  canEdit: boolean
  canViewCosts: boolean
  canViewBilling: boolean
  /** The company's "Crew day (hours)" (lib/crew-day.ts). */
  dayHours?: number
  /** Fleet is on and this person manages it: the column shows gear that is out of service and needed that day. */
  fleetOn?: boolean
}

export default function DispatchDay({ initialDay, today, visitsOn, canEdit, canViewCosts, canViewBilling, dayHours = DEFAULT_CREW_DAY_HOURS, fleetOn = false }: DispatchDayProps) {
  const [day, setDay] = React.useState(initialDay)
  const [data, setData] = React.useState<ScheduleData | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [tick, setTick] = React.useState(0)
  const [picking, setPicking] = React.useState<string | null>(null)
  const [target, setTarget] = React.useState<{ crew: string; preview: DropPreview } | null>(null)
  const [sheet, setSheet] = React.useState<{ card: DispatchCard; openRecord?: boolean } | null>(null)
  const [trayOpen, setTrayOpen] = React.useState(false)
  const fleetDown = useFleetDown(fleetOn, day)
  /** Only the newest read is shown: an older one that answers late never puts a moved card back. */
  const reads = React.useRef(0)
  const read = React.useCallback(async () => {
    const mine = ++reads.current
    const d = await loadSchedule(day, day, visitsOn)
    if (mine === reads.current) setData(d)
  }, [day, visitsOn])
  const panel = useSidePanelUrl()
  const { held, ref: heldRef, pick } = useHeld()

  React.useEffect(() => {
    let alive = true
    setError(null)
    read().catch((e: Error) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [read, tick])

  const [notices, setNotices] = React.useState<CustomerNotice[] | null>(null)
  const overRef = React.useRef<(item: MoveItem) => number>(() => 0)
  const bestRef = React.useRef<(card: DispatchCard) => BestFit | null>(() => null)
  const moves = useScheduleMoves({ crews: data?.crews ?? [], canEdit, onChanged: () => read().catch(() => setTick((t) => t + 1)), onNotice: setNotices, trades: data?.trades, overOf: (item) => overRef.current(item), holidays: data?.holidays, bestOf: (card) => bestRef.current(card), onChange: (card) => setSheet({ card }) })

  const go = (next: string) => {
    setDay(next)
    setPicking(null)
    const q = new URLSearchParams(window.location.search)
    q.set('day', next)
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${q}`)
  }

  const shown = data && data.start === day ? data : null
  const calendars = useCrewCalendars(day, day, data?.start === day ? data : null)
  const dock = useTrayDock()
  const label = React.useCallback((slug: string) => shown?.trades.find((t) => t.slug === slug)?.label ?? slug, [shown])
  const cards = React.useMemo(() => {
    if (!shown) return []
    // Undated work (the queue) lives in Not assigned, so it is not read into the crew columns.
    // A Not assigned card dropped on this day shows here at once (the save reconciles it).
    const dropped = trayCards(shown.queue, today, label).filter((c) => moves.pending[c.key]?.start === day)
    return withPendingQueue(dispatchCards({ day, today, scheduled: shown.scheduled, queue: [], visits: shown.visits, tradeLabel: label, dayHours }), dropped, moves.pending)
  }, [shown, day, today, label, dayHours, moves.pending])
  // "No crew yet" comes first: work with a day and no crew.
  const columns = React.useMemo(() => {
    if (!shown) return []
    const all = dispatchColumns(shown.crews, cards)
    return [...all.filter((c) => c.id === UNASSIGNED && (canEdit || c.cards.length)), ...all.filter((c) => c.id !== UNASSIGNED)]
  }, [shown, cards, canEdit])
  const cellCardsOn = React.useCallback((d: string, crew: string) => (d === day ? cards.filter((c) => c.column === crew) : []), [cards, day])
  const tray = React.useMemo(
    () => (shown ? trayItems(trayCards(shown.queue, today, label).filter((c) => !moves.pending[c.key]), shown.queue) : []),
    [shown, today, label, moves.pending]
  )

  bestRef.current = (card: DispatchCard) => (shown ? bestForCard(card, { crews: shown.crews, trades: shown.trades, days: [day], today, cellCardsOn, dayHours, holidays: shown.holidays, busy: calendars.busy }) : null)
  const holiday = shown?.holidays[day] ?? null
  /** While one card is held: each crew's answer (gold good, red full / refused) and the tray's Best crew for this day. */
  const hints = React.useMemo(() => {
    if (!held || held.resize || held.cards.length !== 1 || !shown || day < today) return null
    const out = new Map<string, DropPreview>()
    for (const col of columns) if (col.id === UNASSIGNED || shown.crews.some((x) => x.id === col.id)) out.set(col.id, heldPreview(held, { day, crew: col.id }, cellCardsOn, shown.crews, today, dayHours, shown.trades))
    return { at: out, best: bestRef.current(held.cards[0])?.crew ?? null }
  }, [held, columns]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Every move on the day, by drop or by "Move to crew…": the shared kit, onto the day on screen. */
  const move = (card: DispatchCard, crewId: string) => {
    setPicking(null)
    if (!shown) return
    void moves.move([{ card, target: { fromDay: day, day, crew: crewId } }])
  }

  overRef.current = ({ card, target: t, lengthDays }: MoveItem) => (t.day === day ? dropPreview(lengthDays ? { ...card, installDays: lengthDays } : card, t, cellCardsOn, shown?.crews ?? [], today, dayHours).over : 0)
  const openRecord = (c: DispatchCard) => panel.open(c.jobId ?? c.key)
  const openOrMove = (c: DispatchCard) => openInPanel(() => (canEdit && !c.locked && isPhone() ? (setTrayOpen(false), setSheet({ card: c, openRecord: true })) : openRecord(c)))

  // The same day total as the Month's bar (`dayTone`): everything on the day, work with no crew included.
  const total = dayTone(cards, day, (shown?.crews ?? []).map((c) => c.id), dayHours)
  /** Columns on screen at rest (an empty "No crew yet" takes none): what the computer's column width is shared by. */
  const shownCols = Math.max(1, columns.filter((c) => c.id !== UNASSIGNED || c.cards.length > 0).length)
  const summary = shown ? `${cards.length} on this day · ${tray.length} not assigned · ${total.planned} of ${total.capacity} crew-hours planned${total.crewless ? ` (${total.crewless}h needs crew)` : ''}` : ''

  const allCards = [...cards, ...tray.map((t) => t.card)]
  const openCard = panel.id ? allCards.find((c) => (c.kind === 'visit' ? c.key === panel.id : c.jobId === panel.id)) : undefined
  const jobId = panel.id && !panel.id.startsWith('visit:') ? panel.id : null

  const cardView = (c: DispatchCard) => {
    const movable = canEdit && !c.locked && !moves.saving(c.key)
    const targets = (shown?.crews ?? []).filter((x) => x.id !== c.column)
    const time = cardTimeText(c) ?? (c.needsTime ? 'Set a time' : c.start ? null : 'Not scheduled')
    const hours = c.hours === null ? (c.start ? 'No hours' : null) : `${c.hours}h`
    // The customer leads, the street under the name. A builder's lot leads with its number, then development and builder.
    const name = c.lot ? c.lot.lead : c.customerName || c.where
    const under = c.lot ? c.lot.under : c.where !== name ? c.where : null
    const said = c.lot ? c.where : name
    const span = c.kind === 'trade' && c.start ? calendarDaySpan(c.installDays) : 1
    const dayOf = span > 1 ? `Day ${Math.round((Date.parse(day) - Date.parse(c.start as string)) / 86_400_000) + 1} of ${span}` : null
    const top = [c.routePosition ? `Stop ${c.routePosition}` : null, time, dayOf].filter(Boolean).join(' · ')
    const canPick = movable && targets.length > 0
    const usual = c.status === 'Scheduled' && !moves.saving(c.key)
    const href = c.jobId ? `/ops/jobs/${c.jobId}` : `/ops/schedule?view=visits&day=${c.start ?? today}`
    return (
      <LockableArticle
        key={c.key}
        lock={canEdit ? c.locked : null}
        data-card={c.key}
        title={[c.where, c.what, c.customerName].filter(Boolean).join(' · ')}
        data-job-id={c.jobId ?? undefined}
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', c.key)
          pick({ cards: [c], fromDay: day })
        }}
        onDragEnd={() => {
          pick(null)
          setTarget(null)
        }}
        data-lifted={held?.cards.some((x) => x.key === c.key) ? '' : undefined}
        data-saving={moves.saving(c.key) ? '' : undefined}
        aria-busy={moves.saving(c.key) ? true : undefined}
        className={`sched-card relative border border-surface-line bg-surface p-3 text-ink ${movable ? 'sm:cursor-grab' : ''}`}
      >
        <Link href={href} draggable={false} onClick={openOrMove(c)} className="block min-h-tap">
          {top ? <span className={`block text-ui-sm font-semibold ${canPick ? 'pr-11' : ''}`}>{top}</span> : null}
          {c.emergency ? <EmergencyBadge className="mt-1" /> : null}
          {/* The hours drop under the name before the name is ever cut. The ⋯ corner is only on the first line. */}
          <span className={`flex flex-wrap items-baseline justify-between gap-x-2 ${canPick && !top && !c.emergency ? 'pr-11' : ''}`}>
            <span data-lot={c.lot ? '' : undefined} className={`${c.lot ? '' : 'line-clamp-2'} min-w-0 text-ui-base font-semibold [overflow-wrap:break-word]`}>{name}</span>
            <span className="sched-num whitespace-nowrap text-ui-sm">{hours}</span>
          </span>
          {/* A lot's development and builder: a line each, in full. A customer's street keeps two lines. */}
          {!under ? null : c.lot ? <LotUnder under={under} /> : <span className={`${CLAMP} text-ui-sm`}>{under}</span>}
          {c.what.split(' · ').map((part, i) => <span key={i} className={`${CLAMP} text-ui-sm`}>{part}</span>)}
          {c.access ? <AccessLine text={c.access} /> : null}
        </Link>
        {/* The same status look as Week / Month, and like them only when it says something. */}
        {usual ? null : (
          <span className="mt-2 flex flex-wrap items-center gap-1.5 text-ui-sm font-semibold">
            <StatusMark card={c} saving={moves.saving(c.key)} />
          </span>
        )}
        {c.note ? <p title={c.note} className={`${CLAMP} mt-1 text-ui-sm`}>{c.note}</p> : null}
        {/* A finished card already says Done; why it can't move is still told on a drag or a tap. */}
        {canEdit && c.locked && c.status !== 'Done' ? <p className="mt-1"><LockMark reason={c.locked} withText /></p> : null}
        {canPick ? (
          <>
            <Button variant="ghost" size="icon" className="absolute right-0.5 top-0.5 text-ui-lg font-bold" aria-label={`Move ${said} to another crew`} title={`Move ${said} to another crew`} aria-expanded={picking === c.key} onClick={() => setPicking(picking === c.key ? null : c.key)}>
              ⋯
            </Button>
            {picking === c.key ? (
              <div role="group" aria-label={`Move ${c.where} to`} className="mt-1 flex flex-col gap-1">
                {/* Who has room, as the Move sheet says it. It still moves (conflicts warn, never block). */}
                {targets.map((t) => {
                  // A job of more than one day is only checked for the day on screen: the others are not loaded here, so it never says "Fits".
                  const unchecked = c.kind === 'trade' && calendarDaySpan(c.installDays) > 1 ? `${c.start && c.start < day ? 'Other' : 'Next'} day not checked` : null
                  const room = dropPreview({ ...c, column: UNASSIGNED }, { fromDay: null, day, crew: t.id }, cellCardsOn, shown?.crews ?? [], day, dayHours)
                  const wrong = wrongTradeNote(c, t, shown?.trades ?? [])
                  const busy = calendars.busy(t.id, day)
                  const note = [room.over > 0 ? room.text : null, wrong ? 'Not this trade' : null, busy ? 'Calendar busy' : null, unchecked].filter(Boolean).join(' · ')
                  return (
                    <button key={t.id} type="button" onClick={() => move(c, t.id)} className="flex min-h-tap flex-wrap items-center justify-between gap-x-2 rounded-ui bg-surface-subtle px-3 py-1 text-left text-ui-sm font-semibold text-ink hover:bg-surface-line">
                      <span className="min-w-0 break-words">{t.name}</span>
                      <span className={room.over > 0 ? 'text-danger' : note ? 'text-amber-900' : ''}>{note || room.text}</span>
                    </button>
                  )
                })}
              </div>
            ) : null}
          </>
        ) : null}
      </LockableArticle>
    )
  }

  const trayEl = (className: string, inSheet = false) =>
    shown ? (
      <NotAssignedTray
        inSheet={inSheet}
        onCollapse={inSheet ? undefined : () => dock.set(false)}
        calendars={calendars}
        holidays={shown.holidays}
        items={tray}
        today={today}
        trades={shown.trades}
        crews={shown.crews}
        fitDays={day >= today ? [day] : []}
        dayHours={dayHours}
        cellCardsOn={cellCardsOn}
        canEdit={canEdit}
        held={held}
        onPick={(h) => {
          pick(h)
          if (!h) setTarget(null)
        }}
        onOpen={openOrMove}
        onMoveOpen={(card) => {
          setTrayOpen(false)
          setSheet({ card })
        }}
        onPlace={(items) => {
          setTrayOpen(false)
          void moves.move(items)
        }}
        pending={moves.pending}
        className={className}
      />
    ) : null

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3 text-ink max-sm:pb-56">
      <ScheduleToolbar
        dates={{ unit: 'day', label: <DayLabel text={formatDateWeekday(day)} />, onPrev: () => go(addDaysYmd(day, -1)), onNext: () => go(addDaysYmd(day, 1)), onToday: () => go(today), current: day === today }}
        actions={shown ? <ScheduleWorkButton count={tray.length} canEdit={canEdit} onOpen={() => dock.reveal(() => setTrayOpen(true))} /> : null}
      />
      {summary ? <p className="sched-num text-ui-sm font-semibold text-ink">{[holiday, summary].filter(Boolean).join(' · ')}</p> : null}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-ui border border-surface-line bg-surface p-3 text-ui-sm font-semibold text-danger">
          {error}
          <Button variant="secondary" onClick={() => setTick((t) => t + 1)}>Try again</Button>
        </div>
      ) : null}
      {!shown && !error ? <p className="text-ui-sm text-ink">Loading…</p> : null}
      {shown?.visitsFailed ? (
        <p role="status" className="flex flex-wrap items-center gap-2 text-ui-sm font-semibold text-ink">
          Visits couldn’t load, so hours here are job crews only.
          <Button variant="secondary" onClick={() => setTick((t) => t + 1)}>Try again</Button>
        </p>
      ) : null}
      {shown?.moreVisits ? <p role="status" className="text-ui-sm font-semibold text-ink">Not every visit fits here. See the Visits tab for the full day.</p> : null}
      {shown && shown.crews.length === 0 ? <p className="rounded-ui border border-surface-line bg-surface p-3 text-ui-sm text-ink">No crews yet. Add them under Settings, Crews &amp; subcontractors.</p> : null}
      {shown ? (
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
          {/* Columns wrap to a new row, so no crew ever sits off screen or under the tray. */}
          <div className="min-w-0 flex-1 pb-2">
            {/* A computer: with few crews the columns grow into the free width (to 280px); never under 200px (a tablet's 160px). The count leaves out
                the empty "No crew yet", so it joins after them without moving anything under the pointer. */}
            <div
              data-day-columns
              style={{ '--day-col': `clamp(200px, calc((100% - ${(shownCols - 1) * 12}px) / ${shownCols} - 1px), 280px)` } as React.CSSProperties}
              className="grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(var(--day-col),1fr))]"
            >
              {/* An empty "No crew yet" takes no room; while a card is held it joins at the END, so nothing under the pointer moves. */}
              {[...columns.filter((c) => c.id !== UNASSIGNED || c.cards.length > 0), ...(held ? columns.filter((c) => c.id === UNASSIGNED && c.cards.length === 0) : [])].map((col) => {
                const lane = col.id === UNASSIGNED
                const droppable = lane || shown.crews.some((x) => x.id === col.id)
                const load = crewLoad(col.cards.map((c) => c.hours), dayHours)
                const isTarget = target?.crew === col.id
                const good = (p: DropPreview) => previewTone(p) === 'ok'
                const hint = hints?.at.get(col.id)
                const offDay = Boolean(holiday) || isWeekend(day)
                const glow = isTarget ? ({ ok: 'sched-cell-target', warn: 'sched-cell-warn', bad: 'sched-cell-over' }[previewTone(target.preview)]) : hint ? (!good(hint) ? `sched-cell-${previewTone(hint)}` : offDay ? 'sched-cell-warn' : 'sched-cell-ok') : ''
                return (
                  <section
                    key={col.id}
                    aria-label={col.name}
                    data-column={col.id}
                    onDragOver={(e) => {
                      const h = heldRef.current
                      if (!h || !droppable || !canEdit) return
                      e.preventDefault()
                      if (target?.crew !== col.id) setTarget({ crew: col.id, preview: heldPreview(h, { day, crew: col.id }, cellCardsOn, shown.crews, today, dayHours, shown.trades) })
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(null)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const h = heldRef.current
                      // The preview decides (computed here too: a drop can arrive without a dragover, e.g. keyboard-driven tools).
                      const preview = h && droppable && canEdit ? heldPreview(h, { day, crew: col.id }, cellCardsOn, shown.crews, today, dayHours, shown.trades) : null
                      if (preview) moves.refuse(preview)
                      pick(null)
                      setTarget(null)
                      if (h && preview?.ok && h.cards.every((c) => c.column === UNASSIGNED || canMoveTo(c, col.id, shown.crews))) void moves.move(h.cards.map((card) => ({ card, target: { fromDay: card.start ? day : null, day, crew: lane ? null : col.id } })))
                    }}
                    className={`relative flex min-w-0 flex-col gap-2 rounded-ui border border-surface-line bg-surface-subtle p-3 lg:max-w-[280px] ${glow}`}
                  >
                    <h2 className="flex flex-wrap items-center gap-2 break-words text-ui-section font-semibold text-ink">
                      {lane ? <NoCrewIcon /> : null}
                      <span title={col.name} className={CLAMP}>{col.name}</span>
                      {hints?.best === col.id ? <span /* ui-ok: best tag while dragging */ className="absolute -top-2.5 right-2 z-10 rounded-full bg-brand-700 px-2 text-ui-sm font-bold text-white">Best</span> : null}
                    </h2>
                    {lane ? <p className="text-ui-sm text-ink">Has a day, needs a crew</p> : null}
                    <FleetDownChip names={fleetDown[col.id]} />
                    {/* What a held card would do is written over the hours, never as a new line: the row below must not move. */}
                    <div className="relative min-h-6">
                    <div className={lane ? 'hidden' : ''}>
                      <p className="flex flex-wrap justify-between gap-x-2 text-ui-sm font-semibold">
                        <span className="text-ink">{load.label}</span>
                        <span className={load.over > 0 ? 'text-danger' : 'text-ink'}>{spareLabel(load.freeLabel, calendars.spareWord(col.id))}</span>
                      </p>
                      <div aria-hidden="true" className="mt-1 h-2 overflow-hidden rounded-full bg-surface-line">
                        <div className={`h-2 rounded-full ${CAPACITY_FILL[capacityTone(load.planned, dayHours)]}`} style={{ width: `${load.pct}%` }} />
                      </div>
                    </div>
                    {hint && !good(hint) && !isTarget && hint.text ? <p className={`absolute inset-x-0 top-0 min-h-full rounded-ui bg-surface px-1 text-ui-sm font-semibold ${previewTone(hint) === 'warn' ? 'text-amber-900' : 'text-danger'}`}>{hint.text}</p> : null}
                    {isTarget ? <p role="status" className={`absolute inset-x-0 top-0 min-h-full rounded-ui px-2 py-1 text-center text-ui-sm font-bold ${PREVIEW_CHIP[previewTone(target.preview)]}`}>{target.preview.text}</p> : null}
                    </div>
                    {col.cards.map(cardView)}
                    {col.cards.length === 0 ? <p className="rounded-ui border-2 border-dashed border-surface-line p-4 text-center text-ui-sm text-ink">{holiday ? 'Holiday' : isWeekend(day) ? 'Weekend' : 'Open'}</p> : null}
                  </section>
                )
              })}
            </div>
          </div>
          {dock.open ? trayEl('sticky top-4 hidden max-h-[calc(100vh-2rem)] w-64 shrink-0 lg:flex 2xl:w-80') : <TrayTab count={tray.length} onOpen={() => dock.set(true)} />}
        </div>
      ) : null}

      <Dialog open={trayOpen} onOpenChange={setTrayOpen}>
        <DialogContent title={`Not assigned (${tray.length})`} showClose>
          {trayEl('max-h-[70dvh]', true)}
        </DialogContent>
      </Dialog>

      <MoveSheet
        visitsOn={visitsOn}
        busy={calendars.busy}
        trades={shown?.trades}
        holidays={shown?.holidays ?? {}}
        card={sheet?.card ?? null}
        fromDay={sheet?.card.start ?? null}
        onOpenRecord={
          sheet?.openRecord
            ? (card) => {
                setSheet(null)
                openRecord(card)
              }
            : undefined
        }
        initialDay={day}
        crews={shown?.crews ?? []}
        days={[day]}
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
      <ScheduleJobPanel jobId={jobId} canEditJobs={canEdit} tab={panel.tab} onTabChange={panel.setTab} onClose={panel.close} guard={panel.guard} canViewCosts={canViewCosts} canViewBilling={canViewBilling} schedule={canEdit ? scheduleEditSlot(allCards.filter((c) => c.jobId === jobId), (card) => setSheet({ card })) : null} />
      <ScheduleVisitPanel open={Boolean(panel.id?.startsWith('visit:'))} card={openCard} crewName={columns.find((c) => c.cards.some((x) => x.key === openCard?.key))?.name ?? 'Not assigned'} onClose={panel.close} guard={panel.guard} recordKey={panel.id ?? undefined} edit={canEdit && openCard ? scheduleEditSlot([openCard], (card) => setSheet({ card })) : null} />
    </div>
  )
}
