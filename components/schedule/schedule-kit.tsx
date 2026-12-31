'use client'

/**
 * The Schedule's shared board kit: Day (DispatchDay), Week (InstallScheduleClient) and Month (ScheduleMonth) all use these, so a
 * drop, its undo, the capacity preview and the Move… sheet behave the same everywhere (one copy). Rules: lib/dispatch-week.ts.
 *   - loadSchedule: the screens' own APIs (no loader of its own);
 *   - useScheduleMoves: every move and its Undo go through the existing writers (assign / unassign / visit move + assign);
 *   - ScheduleCard, MoveSheet, NotAssignedTray: the visuals.
 */
import * as React from 'react'
import Link from 'next/link'

import ThreadPanel from '@/components/customer-file/ThreadPanel'
import PhoneLink from '@/components/PhoneLink'
import JobPanel from '@/components/ops/JobPanel'
import { EmergencyBadge } from '@/components/schedule/EmergencyBadge'
import { LockableArticle, LockMark } from '@/components/schedule/LockedCard'
import { CLAMP, LotLines } from '@/components/schedule/lot-lines'
import { RollChips } from '@/components/schedule/RollButton'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { AddressFact, PanelActions, PanelFact, SidePanel } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { apiViewStore } from '@/components/ui/data-table'
import { DEFAULT_CREW_DAY_HOURS } from '@/lib/crew-day'
import { assignOutcomeMessage, busyDatesInRange, lockLabel, NEEDS_CREW, needsCrew as isNeedsCrew, UNASSIGNED, capacityTone, type CapacityTone, type DayVisitRow, type DispatchCard, type DispatchTone, type QueueTradeRow, type ScheduledTradeRow } from '@/lib/dispatch'
import {
  bestFit,
  jobDates,
  suggestFit,
  type FitCrew,
  SUGGEST_DAYS,
  type Suggestion,
  isWeekend,
  crewDoesTrade,
  customerNotices,
  customerNoticeText,
  daysWaiting,
  dropPreview,
  groupTray,
  hoursOnDay,
  moveRequests,
  newStartFor,
  resizedLength,
  runBatch,
  sortTray,
  townOf,
  undoRequests,
  waitingTag,
  wrongTradeNote,
  crewPapersWarning,
  cardsByDay,
  type BestFit,
  type CustomerNotice,
  type DropPreview,
  type DropTarget,
  type MoveRequest,
  type PostResult,
  type TrayGroupBy,
  type TraySort,
} from '@/lib/dispatch-week'
import { getJson, loadSchedule, type QueueRow, type ScheduleCrew, type ScheduleData, type ScheduledRow } from '@/lib/schedule-load'
import { INSTALL_DAY_OPTIONS, calendarDaySpan, formatInstallDays, installDaysOrDefault, type InstallDays } from '@/lib/job-trades'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { alertClass, statusClass } from '@/lib/color-code'
import { LAST_FILTER_VIEW, tradeColor } from '@/lib/schedule-filters'
import { useOrgBrandNames, useOrgFeatures } from '@/hooks/useOrgFeatures'
import { GENERIC_BRAND_NAMES } from '@/lib/org-brand-client'
import { isNewWork, lastWorkDay, papersExpired, papersRefuse } from '@/lib/trade-papers'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'
import { weekdayOfYmd } from '@/lib/payroll-week-schedule'
import { needsDaysLeft, type RollReason } from '@/lib/work-order-rolls'

// ---------------------------------------------------------------------------------------------------------------------
// Data (lib/schedule-load.ts)
// ---------------------------------------------------------------------------------------------------------------------

export { getJson, loadSchedule }
export type { QueueRow, ScheduleCrew, ScheduleData, ScheduledRow }

// ---------------------------------------------------------------------------------------------------------------------
// Dates (bare YYYY-MM-DD, read at UTC noon so no zone can shift them)
// ---------------------------------------------------------------------------------------------------------------------

const at = (ymd: string) => new Date(`${ymd}T12:00:00Z`)
export const ymdFmt = (ymd: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'UTC' }).format(at(ymd))
export const weekdayShort = (ymd: string) => ymdFmt(ymd, { weekday: 'short' })
export const dayLabel = (ymd: string) => ymdFmt(ymd, { weekday: 'short', month: 'short', day: 'numeric' })
export { isWeekend }

// ---------------------------------------------------------------------------------------------------------------------
// Moves: every drop, Move… pick and Undo
// ---------------------------------------------------------------------------------------------------------------------

/** `auto` = the board picked the crew (a Month drop): the toast offers "Change". */
export type MoveItem = { card: DispatchCard; target: DropTarget; lengthDays?: number; auto?: boolean; /** Holidays of days the board has not read (the Move sheet's next week): they ask too. */ holidays?: Record<string, string> }

async function post(req: MoveRequest): Promise<PostResult> {
  const res = await fetch(req.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(req.body) })
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
  return { ok: res.ok, status: res.status, body }
}

/**
 * Crews' shared calendars over the days on screen, for every board (best effort, never blocks it). One read per board read:
 * `board` is the loaded board of THIS range (null while it loads). An answer counts only for the range it was read for, and a
 * failed read drops it. `busy` is the one calendar test; `spareWord` says "free" only for a calendar that was really read,
 * else "unbooked" (nothing is booked here, which is all the CRM knows).
 */
export function useCrewCalendars(start: string, end: string, board: unknown) {
  type Read = { range: string; source: 'connected' | 'no_token'; subs: Map<string, { shareStatus: string; busy: Set<string> }>; rsvp: Record<string, string | null> }
  const range = `${start}|${end}`
  const [answer, setAnswer] = React.useState<Read | null>(null)
  const reads = React.useRef(0)
  React.useEffect(() => {
    if (!board) return
    const mine = ++reads.current
    getJson<{ source?: string; subs?: Array<{ id?: string; shareStatus?: string; busyDates?: unknown }>; rsvp?: Record<string, string | null> }>(`/api/ops/install-schedule/availability?start=${start}&end=${end}`)
      .then((a) => {
        if (mine !== reads.current || !a) return
        const subs: Read['subs'] = new Map()
        for (const x of a.subs ?? []) if (typeof x?.id === 'string') subs.set(x.id, { shareStatus: String(x.shareStatus ?? 'error'), busy: new Set(Array.isArray(x.busyDates) ? x.busyDates.filter((d): d is string => typeof d === 'string') : []) })
        setAnswer({ range: `${start}|${end}`, source: a.source === 'connected' ? 'connected' : 'no_token', subs, rsvp: a.rsvp && typeof a.rsvp === 'object' ? a.rsvp : {} })
      })
      .catch(() => {
        if (mine === reads.current) setAnswer(null)
      })
  }, [start, end, board])
  const read = answer?.range === range ? answer : null
  return React.useMemo(
    () => ({
      source: read?.source ?? null,
      subs: read?.subs ?? null,
      rsvp: read?.rsvp ?? null,
      busy: (crewId: string, day: string) => Boolean(read?.subs.get(crewId)?.busy.has(day)),
      spareWord: (crewId: string): 'free' | 'unbooked' => (read?.source === 'connected' && read.subs.get(crewId)?.shareStatus === 'ok' ? 'free' : 'unbooked'),
    }),
    [read]
  )
}
export type CrewCalendars = ReturnType<typeof useCrewCalendars>
/** "4h free" → "4h unbooked" where the crew's calendar was not read. */
export const spareLabel = (label: string, word: 'free' | 'unbooked') => label.replace(/free$/, word)

type SuggestFrom = { crews: readonly ScheduleCrew[]; trades: ReadonlyArray<{ slug: string; label: string }>; days: readonly string[]; today: string; cellCardsOn: (day: string, crew: string) => readonly DispatchCard[]; dayHours: number; holidays?: Readonly<Record<string, string>>; busy?: (crewId: string, day: string) => boolean }

/** The tray's suggestion (`suggestFit`: working days, holidays, calendars, the trade, room) for one waiting card. */
export function suggestForCard(card: DispatchCard, o: SuggestFrom): Suggestion | null {
  if (card.start || card.kind !== 'trade' || card.locked) return null
  return suggestFit({ card, crews: o.crews, matches: (c) => crewDoesTrade(card, c, o.trades), days: o.days, today: o.today, cellCardsOn: o.cellCardsOn, dayHours: o.dayHours, holidays: o.holidays, busy: o.busy })
}

/** The plain "Best" (tag while a card is dragged, the note when it lands elsewhere): never an ask day, that one is a question. */
export function bestForCard(card: DispatchCard, o: SuggestFrom): BestFit | null {
  const s = suggestForCard(card, o)
  return s?.ask ? null : s
}

/** Why a waiting job has no "Best", in a few words. */
export function noBestWords(card: DispatchCard, crews: readonly ScheduleCrew[], trades: ReadonlyArray<{ slug: string; label: string }>, today: string): string {
  const fits = crews.filter((c) => crewDoesTrade(card, c, trades))
  if (card.kind === 'trade' && fits.length && fits.every((c) => papersRefuse(c.papers, today))) return `No Best: papers are out of date for every crew listed for ${card.what.split(' · ')[0]}`
  return crews.some((c) => crewDoesTrade(card, c, trades)) ? 'No Best: no crew has room on a day shown' : `No Best: no crew is listed for ${card.what.split(' · ')[0]}`
}

/** The days on screen are still ahead but hold no working day: the Move sheet then reads on into the next week. */
const nextWeekOnly = (days: readonly string[], today: string, holidays: Readonly<Record<string, string>>) => days.some((d) => d >= today) && !days.some((d) => d >= today && workingDay(d, holidays))

/** A working day the sheet may open on: a usual weekday that is not a company holiday. */
const workingDay = (d: string, holidays: Readonly<Record<string, string>>) => SUGGEST_DAYS.usual.includes(weekdayOfYmd(d)) && !holidays[d]

/**
 * The week after the days on screen, read (look only) when those hold no working day, e.g. a board opened on a Sunday. `from`
 * null = not needed. 'failed' = it could not be read: the sheet then offers the shown days and its date box.
 */
function useNextWeek(from: string | null, today: string, visitsOn: boolean, dayHours: number) {
  const [read, setRead] = React.useState<{ from: string; week: { data: ScheduleData; days: string[]; cards: Map<string, DispatchCard[]> } | 'failed' } | null>(null)
  React.useEffect(() => {
    if (!from) return
    let live = true
    const days = Array.from({ length: 7 }, (_, i) => addDaysYmd(from, i))
    loadSchedule(from, days[6], visitsOn, { readOnly: true })
      .then((data) => {
        const label = (slug: string) => data.trades.find((t) => t.slug === slug)?.label ?? slug
        if (live) setRead({ from, week: { data, days, cards: cardsByDay({ days, today, scheduled: data.scheduled, visits: data.visits, tradeLabel: label, dayHours }) } })
      })
      .catch(() => live && setRead({ from, week: 'failed' }))
    return () => {
      live = false
      // Closed (or another week): the hours are dropped, so the next booking reads them again.
      setRead(null)
    }
  }, [from, today, visitsOn, dayHours])
  return from && read?.from === from ? read.week : null
}

/** A card's short name for messages: the homeowner, else the lot / address. */
const cardName = (card: DispatchCard) => (card.where === card.address && card.customerName ? card.customerName : card.where)

/** A short name never splits across toast lines (no lone last name on a small phone). */
const unbroken = (name: string) => (name.length <= 24 ? name.replace(/ /g, '\u00a0') : name)

/** How long a landed move keeps showing where it was dropped after the board reads again (a slow / cached read never bounces it). */
export const LANDED_MS = 8_000

/** Undo stays on Cmd/Ctrl-Z as long as its toast does. */
export const UNDO_MS = 8_000

/**
 * Moves for one board. `move` sends each item through the existing writer (in order; one undo for the batch), shows the moved
 * card at its new place while the save runs (`pending`), and offers Undo for 10 s (toast button and Cmd/Ctrl-Z) that posts the
 * same writers back. A card already being saved is skipped (double drop / retry). Trade moves warn (never block) when the
 * crew's shared calendar shows busy. Nothing is blocked: weekend, over capacity, a crew not listed for the trade and busy are said in the toast. The
 * crew is told later, not now (lib/schedule-notices.ts).
 */
export function useScheduleMoves(opts: { crews: readonly ScheduleCrew[]; canEdit: boolean; onChanged: () => Promise<unknown> | void; postFn?: (req: MoveRequest) => Promise<PostResult>; /** A drop changed homeowners' days: offer "Let <name> know?" (CustomerNoticeSheet). */ onNotice?: (n: CustomerNotice[]) => void; /** Hours past what the crew (no crew: all crews) can hold after this move; 0 = fits. */ overOf?: (item: MoveItem) => number; trades?: ReadonlyArray<{ slug: string; label: string }>; /** The toast's "Change" for a crew the board picked. */ onChange?: (card: DispatchCard) => void; /** Company holidays (day → name): a drop on one asks first. */ holidays?: Record<string, string>; /** The tray's "Best" for a waiting card: a drop elsewhere says so. */ bestOf?: (card: DispatchCard) => BestFit | null }) {
  const [pending, setPending] = React.useState<Record<string, { crew: string | null; start: string; installDays?: number; /** Saved; still shown where it was dropped (LANDED_MS). */ landed?: boolean }>>({})
  const busy = React.useRef(new Set<string>())
  /** Landed moves still shown where they were dropped (`LANDED_MS`), and which timer owns each card. */
  const landedTimers = React.useRef(new Set<ReturnType<typeof setTimeout>>())
  const landedOwner = React.useRef(new Map<string, ReturnType<typeof setTimeout>>())
  React.useEffect(() => () => landedTimers.current.forEach((t) => clearTimeout(t)), [])
  const forget = React.useCallback((keys: readonly string[]) => {
    for (const k of keys) landedOwner.current.delete(k)
    setPending((p) => {
      const next = { ...p }
      for (const k of keys) delete next[k]
      return next
    })
  }, [])
  const last = React.useRef<{ undo: () => Promise<void>; until: number; toastId: string | number | null } | null>(null)
  const latest = React.useRef(opts)
  latest.current = opts
  const send = opts.postFn ?? post

  const crewName = (id: string | null) => (id && id !== UNASSIGNED ? latest.current.crews.find((c) => c.id === id)?.name ?? 'the crew' : 'no crew')

  const runUndo = React.useCallback(
    async (done: Array<{ card: DispatchCard; applied: MoveRequest[]; target: DropTarget }>) => {
      // Undo goes through the same per-card gate as a move: never two writes on one card at once.
      const free = done.filter((d) => !busy.current.has(d.card.key))
      if (free.length < done.length) toast('Still saving one of these. Try Undo again in a moment.')
      forget(free.map((d) => d.card.key))
      for (const d of free) busy.current.add(d.card.key)
      try {
        let lastRes: PostResult | null = null
        const reqs = [...free].reverse().map((d) => ({ card: d.card, reqs: undoRequests(d.card, d.applied, d.target) }))
        const r = await runBatch(reqs, async (req) => (lastRes = await send(req)))
        const lr = lastRes as PostResult | null
        if (r.error && lr?.body?.code === 'changed_since') toast.error('It was changed since you moved it, so it was not undone.')
        else if (r.error) toast.error(`Couldn’t put it all back: ${r.error}`)
        else if (free.length) toast.success(free.length > 1 ? `Put ${free.length} back` : 'Put back')
      } finally {
        for (const d of free) busy.current.delete(d.card.key)
        await latest.current.onChanged()
      }
    },
    [send, forget]
  )

  const move = React.useCallback(
    async (items: readonly MoveItem[]): Promise<boolean> => {
      if (!latest.current.canEdit) return false
      const work = items.map((it) => ({ ...it, reqs: moveRequests(it.card, it.target, it.lengthDays) })).filter((it) => it.reqs.length > 0 && !busy.current.has(it.card.key))
      if (!work.length) return false
      // Armed before the first await: a second drop of the same card while this one is out sends nothing.
      for (const w of work) busy.current.add(w.card.key)
      const release = () => {
        for (const w of work) busy.current.delete(w.card.key)
      }
      // What the move should be warned about, read before the card moves. Nothing here blocks.
      const startOf = (w: (typeof work)[number]) => newStartFor(w.card, w.target)
      const lengthOf = (w: (typeof work)[number]) => w.lengthDays ?? w.card.installDays
      const daysOf = (w: (typeof work)[number]) => Array.from({ length: w.card.kind === 'trade' ? calendarDaySpan(lengthOf(w)) : 1 }, (_, i) => addDaysYmd(startOf(w), i))
      // A company holiday asks first (the only drop that does).
      const holidays: Record<string, string> = Object.assign({}, latest.current.holidays, ...work.map((w) => w.holidays))
      const onHoliday = Array.from(new Set(work.flatMap(daysOf))).filter((d) => holidays[d]).sort()
      if (onHoliday.length) {
        const first = onHoliday[0]
        const ok = await confirmDialog({
          title: `Book ${work.length === 1 ? cardName(work[0].card) : `${work.length} jobs`} on ${holidays[first]}?`,
          description: `${onHoliday.map((d) => (onHoliday.length > 1 ? `${dayLabel(d)} (${holidays[d]})` : dayLabel(d))).join(', ')} ${onHoliday.length > 1 ? 'are' : 'is'} on the company holiday list.`,
          confirmLabel: 'Book',
          cancelLabel: 'Cancel',
        })
        if (!ok) {
          release()
          return false
        }
      }
      const crewOfItem = (w: (typeof work)[number]) => w.target.crew ?? (w.card.column === UNASSIGNED ? null : w.card.column)
      const warnings: Array<{ text: string; danger?: boolean }> = []
      if (work.some((w) => daysOf(w).some(isWeekend))) warnings.push({ text: 'Weekend' })
      // Dropped somewhere other than the tray's "Best": say so.
      if (work.length === 1 && !work[0].card.start) {
        const best = latest.current.bestOf?.(work[0].card)
        if (best && (best.day !== startOf(work[0]) || (crewOfItem(work[0]) && best.crew !== crewOfItem(work[0])))) warnings.push({ text: `Best was ${weekdayShort(best.day)} · ${best.crewName}` })
      }
      for (const w of work) {
        const over = latest.current.overOf?.(w) ?? 0
        if (over > 0) warnings.push({ text: `${crewOfItem(w) ? crewName(crewOfItem(w)) : 'That day'} is over by ${Math.round(over * 100) / 100}h`, danger: true })
        const wrong = wrongTradeNote(w.card, latest.current.crews.find((c) => c.id === crewOfItem(w)), latest.current.trades ?? [])
        if (wrong) warnings.push({ text: wrong })
        const papers = crewPapersWarning(w.card, latest.current.crews.find((c) => c.id === crewOfItem(w)), startOf(w), lengthOf(w))
        if (papers && !warnings.some((x) => x.text === papers.text)) warnings.push({ text: papers.text, danger: true })
      }
      setPending((p) => ({ ...p, ...Object.fromEntries(work.map((w) => [w.card.key, { crew: w.target.crew, start: startOf(w), installDays: lengthOf(w) }])) }))
      // Busy on the crew's own calendar (free/busy only), asked alongside the save.
      const trades = work.filter((w) => w.card.kind === 'trade' && crewOfItem(w))
      const busyNote = (async () => {
        if (!trades.length) return null
        const starts = trades.map(startOf).sort()
        const availability = await getJson<{ subs?: Array<{ id: string; busyDates?: string[] }> }>(`/api/ops/install-schedule/availability?start=${starts[0]}&end=${addDaysYmd(starts[starts.length - 1], 1)}`).catch(() => null)
        const hits = trades.flatMap((w) => busyDatesInRange(new Set(availability?.subs?.find((s) => s.id === crewOfItem(w))?.busyDates ?? []), startOf(w), lengthOf(w)).map((d) => `${crewName(crewOfItem(w))} on ${dayLabel(d)}`))
        return hits.length ? `Their calendar shows busy: ${Array.from(new Set(hits)).join(', ')}` : null
      })().catch(() => null)
      let landedKeys: string[] = []
      try {
        let lastBody: PostResult | null = null
        const r = await runBatch(
          work.map((w) => ({ card: w.card, reqs: w.reqs })),
          async (req) => (lastBody = await send(req))
        )
        // Saved = every write for that card saved. A partial save (the day saved, the crew refused) is drawn as what really saved
        // (the new day, the old crew) until the fresh read below replaces it; it never keeps the unsaved crew.
        const reqsOf = (key: string) => work.find((w) => w.card.key === key)?.reqs.length ?? 0
        landedKeys = r.done.filter((d) => d.applied.length === reqsOf(d.card.key)).map((d) => d.card.key)
        const partial = r.done.filter((d) => d.applied.length < reqsOf(d.card.key))
        if (partial.length) {
          setPending((p) => {
            const next = { ...p }
            for (const d of partial) {
              const w = work.find((x) => x.card.key === d.card.key)
              const dayApplied = d.applied.some((req) => 'scheduledDate' in req.body || (req.body as { action?: unknown }).action === 'move')
              if (w && dayApplied) next[d.card.key] = { crew: w.card.column === UNASSIGNED ? null : w.card.column, start: startOf(w), installDays: lengthOf(w) }
              else delete next[d.card.key]
            }
            return next
          })
        }
        if (r.done.length) {
          const first = work[0]
          const t = first.target
          // A partial save never names the crew it did not get.
          const crew = partial.some((d) => d.card.key === first.card.key) ? null : (t.crew ?? null)
          const scheduling = r.done.every((d) => !d.card.start)
          const needsCrew = r.done.some((d) => d.card.kind === 'trade' && d.card.column === UNASSIGNED && !work.find((w) => w.card.key === d.card.key)?.target.crew)
          const where = [dayLabel(startOf(first)), crew ? crewName(crew) : null].filter(Boolean).join(' · ')
          const resized = work.length === 1 && first.card.start === startOf(first) && first.lengthDays !== undefined && first.lengthDays !== first.card.installDays && (crew ?? first.card.column) === first.card.column
          const said = resized
            ? `Now ${formatInstallDays(first.lengthDays)}`
            : r.done.length > 1
              ? `${scheduling ? 'Scheduled' : 'Moved'} ${r.done.length} to ${where}`
              : scheduling
                ? crew
                  ? `${dayLabel(startOf(first))} · ${crewName(crew)} · ${unbroken(cardName(first.card))}`
                  : `${dayLabel(startOf(first))} · ${unbroken(cardName(first.card))} · needs crew`
                : `Moved to ${where}`
          // The day and crew lead (never cut off); warnings and the Best note go on a smaller second line.
          const message = [said, needsCrew && !said.endsWith('needs crew') ? 'Needs crew' : null].filter(Boolean).join(' · ')
          const note = warnings.length ? warnings : null
          // Undo puts back only what saved; a partial save kept its crew, so its Undo expects the old crew.
          const done = r.done.map((d) => {
            const target = work.find((w) => w.card.key === d.card.key)?.target ?? t
            return { ...d, target: partial.includes(d) ? { ...target, crew: null } : target }
          })
          const undo = async () => {
            if (last.current?.toastId != null) toast.dismiss(last.current.toastId)
            last.current = null
            await runUndo(done)
          }
          const notices = latest.current.onNotice ? customerNotices(done) : []
          const also = notices.length ? { label: notices.length === 1 ? `Let ${notices[0].firstName} know?` : `Let ${notices.length} customers know?`, onClick: () => latest.current.onNotice?.(notices) } : undefined
          // "Change" opens the sheet on the card where it now is (every board, phone included); "Let Pat know?" rides in the same
          // toast, so there is never a second toast behind it.
          const landedCrew = crew ?? (first.card.column === UNASSIGNED ? null : first.card.column)
          const change = r.done.length === 1 && latest.current.onChange ? { label: 'Change', onClick: () => latest.current.onChange?.({ ...first.card, column: landedCrew ?? UNASSIGNED, start: startOf(first), installDays: lengthOf(first), status: landedCrew ? 'Scheduled' : first.card.status, tone: first.card.tone === 'waiting' ? 'scheduled' : first.card.tone }) } : undefined
          const toastId = toast.undo(message, () => void undo(), UNDO_MS, change ?? also, { note, extra: change ? also : null })
          last.current = { undo, until: Date.now() + UNDO_MS, toastId }
          const lb = lastBody as PostResult | null
          void busyNote.then((note) => note && toast(note))
          if (work.some((w) => w.card.kind === 'trade' && crewOfItem(w)) && lb?.body) {
            const outcome = assignOutcomeMessage(lb.body as { calendar?: string; subNotified?: boolean }, crewName(t.crew))
            if (outcome.tone === 'warning') toast(outcome.message)
          }
        }
        const refused = lastBody as PostResult | null
        const why = r.error === 'Already moved' && refused?.body?.code === 'changed_since' ? 'Someone just moved this' : r.error
        if (why) toast.error(partial.length === 1 && r.done.length === 1 ? `The day saved, but the crew didn’t change: ${why}` : r.done.length ? `${r.done.length} moved, then: ${why}` : why)
        return !r.error
      } finally {
        await Promise.resolve(latest.current.onChanged()).catch(() => undefined)
        // Phone: bring the booked day to the top, so the toast never sits on what was just booked.
        if (landedKeys.length && isPhone()) {
          const day = startOf(work[0])
          setTimeout(() => document.querySelector(`[data-day="${day}"]`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 100)
        }
        // What landed stays where it was dropped a little longer, so a slow or cached read never bounces it back; what failed
        // goes back at once (rollback).
        const kept = new Set(landedKeys)
        setPending((p) => {
          const next = { ...p }
          for (const w of work) {
            if (!kept.has(w.card.key)) delete next[w.card.key]
            else if (next[w.card.key]) next[w.card.key] = { ...next[w.card.key], landed: true }
          }
          return next
        })
        if (kept.size) {
          const timer = setTimeout(() => {
            landedTimers.current.delete(timer)
            setPending((p) => {
              const next = { ...p }
              for (const k of Array.from(kept)) if (landedOwner.current.get(k) === timer) delete next[k]
              return next
            })
          }, LANDED_MS)
          landedTimers.current.add(timer)
          for (const k of Array.from(kept)) landedOwner.current.set(k, timer)
        }
        release()
      }
    },
    [runUndo, send]
  )

  // Cmd/Ctrl-Z while the Undo toast is up (never inside a text box: that is the box's own undo).
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      const l = last.current
      if (!l || Date.now() > l.until) return
      e.preventDefault()
      void l.undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /** Remove a scheduled trade from the schedule (back to the tray): the existing unassign writer, after a confirm. */
  const unschedule = React.useCallback(async (card: DispatchCard) => {
    if (!latest.current.canEdit || card.kind !== 'trade' || !card.start) return
    if (!(await confirmDialog({ title: 'Take it off the schedule?', description: `${card.what} goes back to Not assigned and comes off ${crewName(card.column)}’s calendar.`, confirmLabel: 'Take it off', destructive: true }))) return
    const r = await send({ url: '/api/ops/install-schedule/unassign', body: { workOrderId: card.id } }).catch(() => null)
    if (r?.ok) toast.success('Back in Not assigned')
    else toast.error((typeof r?.body?.error === 'string' && r.body.error) || 'Couldn’t take it off')
    await latest.current.onChanged()
  }, [send]) // eslint-disable-line react-hooks/exhaustive-deps

  /** "Not ready — roll": the crew's next working day, through the existing roll route (the server picks the day). */
  const roll = React.useCallback(async (card: DispatchCard, reason: RollReason | null) => {
    const r = await send({ url: `/api/ops/work-orders/${card.id}/roll`, body: { reason, from: card.start } }).catch(() => null)
    if (r?.ok) toast.success(`${card.what} rolled to the next working day.`)
    else toast.error((typeof r?.body?.error === 'string' && r.body.error) || 'Could not roll')
    await latest.current.onChanged()
  }, [send])

  /** A drop that can't happen says why (a past day, done work). "Already here" is not a problem. */
  const refuse = React.useCallback((p: { ok: boolean; text: string }) => {
    if (!p.ok && p.text && p.text !== 'Already here') toast(p.text)
  }, [])

  /** Being saved right now (a landed move is not). */
  const saving = (key: string) => Boolean(pending[key] && !pending[key].landed)
  return { move, refuse, pending, saving, isBusy: (key: string) => busy.current.has(key), unschedule, roll }
}

/**
 * The board's cards plus the Not assigned cards being booked, each shown at its new place (crew / day): a drop lands on the board
 * at once (optimistic), the save reconciles it, and a refused save puts it back.
 */
export function withPendingQueue(cards: readonly DispatchCard[], queueCards: readonly DispatchCard[], pending: Record<string, { crew: string | null; start: string; installDays?: number }>): DispatchCard[] {
  const have = new Set(cards.map((c) => c.key))
  return withPending([...cards, ...queueCards.filter((c) => pending[c.key] && !have.has(c.key))], pending)
}

/** The board's cards with each one being saved shown at its new place (crew / day). */
export function withPending(cards: readonly DispatchCard[], pending: Record<string, { crew: string | null; start: string; installDays?: number }>): DispatchCard[] {
  return cards.map((c) => {
    const p = pending[c.key]
    if (!p) return c
    return { ...c, column: p.crew ?? c.column, start: p.start, installDays: p.installDays ?? c.installDays, status: c.tone === 'waiting' || (c.status === NEEDS_CREW && p.crew) ? 'Scheduled' : c.status, tone: c.tone === 'waiting' ? ('scheduled' as const) : c.tone }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Drag (native HTML5: no library). One picked set at a time per page.
// ---------------------------------------------------------------------------------------------------------------------

/** `resize` = the bar's right edge is held: the drop sets its length, not its day. */
export type Held = { cards: DispatchCard[]; fromDay: string | null; resize?: boolean }

/** The right edge of a trade's bar (mouse only; the length is also set in "Change day, length or crew"). */
export function ResizeHandle({ card, onDragStart, onDragEnd }: { card: DispatchCard; onDragStart: () => void; onDragEnd: () => void }) {
  return (
    <span
      aria-hidden="true"
      data-resize={card.key}
      draggable
      title="Drag to add or remove a day"
      onDragStart={(e) => {
        e.stopPropagation()
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', card.key)
        onDragStart()
      }}
      onDragEnd={onDragEnd}
      className="group/resize absolute inset-y-1 right-0 z-20 flex w-3 cursor-ew-resize items-center justify-center rounded-ui opacity-0 transition-opacity hover:bg-surface-line hover:opacity-100 focus-visible:opacity-100 [[data-bar]:hover_&]:opacity-100"
    >
      {/* Shown on hover only: a real handle (two bars), never a stray mark on a resting card. */}
      <span className="flex gap-0.5"><span className="h-4 w-0.5 rounded-full bg-gray-700" /><span className="h-4 w-0.5 rounded-full bg-gray-700" /></span>
    </span>
  )
}

/** The words shown while a bar's right edge is held over a day, and the length the drop would set. */
export function resizePreview(card: DispatchCard, day: string): DropPreview & { lengthDays: number } {
  const columns = card.start ? daysBetweenYmd(card.start, day) + 1 : 1
  if (columns < 1) return { ok: false, over: 0, text: 'Before it starts', lengthDays: card.installDays }
  const lengthDays = resizedLength(card.installDays, columns)
  return { ok: true, over: 0, text: formatInstallDays(lengthDays), lengthDays }
}

/** Phones have no drag: a tap on a movable card opens its "Move to…" sheet. */
export const isPhone = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 1023px)').matches)

export function useHeld() {
  const [held, setHeld] = React.useState<Held | null>(null)
  const ref = React.useRef<Held | null>(null)
  const pick = (h: Held | null) => {
    ref.current = h
    setHeld(h)
  }
  return { held, ref, pick }
}

/** The ghost text for a held set over a crew-day: one card's own preview, or a batch's total hours vs that cell's spare. */
export function heldPreview(held: Held, t: Omit<DropTarget, 'fromDay'>, cellCardsOn: (day: string, crew: string) => readonly DispatchCard[], crews: ReadonlyArray<{ id: string; name?: string; services?: readonly string[] | null; papers?: FitCrew['papers'] }>, today: string, dayHours = DEFAULT_CREW_DAY_HOURS, trades: ReadonlyArray<{ slug: string; label: string }> = []): DropPreview {
  // The "No crew yet" row only takes work that has no crew.
  if (t.crew === UNASSIGNED) {
    if (held.cards.some((c) => c.column !== UNASSIGNED)) return { ok: false, over: 0, text: 'Drop it on a crew. To remove the crew, take it off the schedule.' }
    t = { ...t, crew: null }
  }
  if (held.cards.length === 1) {
    const p = dropPreview(held.cards[0], { ...t, fromDay: held.fromDay }, cellCardsOn, crews, today, dayHours)
    const crew = crews.find((c) => c.id === (t.crew ?? held.cards[0].column))
    // While dragging: a crew the papers setting refuses takes no drop; one that only warns says so.
    const papers = p.ok && crew?.name ? crewPapersWarning(held.cards[0], { id: crew.id, name: crew.name, papers: crew.papers }, t.day) : null
    if (papers?.refused) return { ...p, ok: false, text: 'Papers out of date' }
    const wrong = p.ok && crew?.name ? wrongTradeNote(held.cards[0], { id: crew.id, name: crew.name, services: crew.services }, trades) : null
    if (wrong) return { ...p, warn: true, text: 'Not this trade' }
    return papers && crew?.papers && papersExpired(crew.papers, lastWorkDay(t.day, held.cards[0].installDays)) ? { ...p, warn: true, text: 'Papers out of date' } : p
  }
  const previews = held.cards.map((c) => dropPreview(c, { ...t, fromDay: c.start ? held.fromDay : null }, cellCardsOn, crews, today, dayHours))
  const firstBad = previews.find((p) => !p.ok)
  if (firstBad && previews.every((p) => !p.ok)) return firstBad
  const crew = t.crew
  if (!crew || crew === UNASSIGNED) return { ok: true, over: 0, text: `${held.cards.length} jobs` }
  const keys = new Set(held.cards.map((c) => c.key))
  const others = cellCardsOn(t.day, crew).filter((c) => !keys.has(c.key))
  const planned = others.reduce((a, c) => a + (hoursOnDay(c, t.day, dayHours) ?? 0), 0)
  const adding = held.cards.reduce((a, c) => a + (hoursOnDay({ ...c, start: t.day }, t.day, dayHours) ?? 0), 0)
  const over = planned + adding - dayHours
  const h = (n: number) => `${Math.round(n * 100) / 100}h`
  return over > 0 ? { ok: true, over, text: `${held.cards.length} jobs · ${h(adding)} · Over by ${h(over)}` } : { ok: true, over: 0, text: `${held.cards.length} jobs · ${h(adding)} · ${h(-over)} spare` }
}

// ---------------------------------------------------------------------------------------------------------------------
// Visuals
// ---------------------------------------------------------------------------------------------------------------------

/** The faint trade tint behind a card. */
const tint = (color: string) => `color-mix(in srgb, ${color} 7%, transparent)`

export function tradeOfCard(card: DispatchCard, trades: ReadonlyArray<{ slug: string; label: string }>): string | null {
  if (card.kind !== 'trade') return null
  const label = card.what.split(' · ')[0]
  return trades.find((t) => t.label === label)?.slug ?? null
}

export function colorOf(card: DispatchCard, trades: ReadonlyArray<{ slug: string; label: string }>): string {
  return tradeColor(tradeOfCard(card, trades), trades)
}

const hoursText = (card: DispatchCard, dayHours: number) => {
  if (card.kind === 'trade') return card.start ? (card.installDays === 0.5 ? `${dayHours / 2}h` : formatInstallDays(card.installDays)) : ''
  return card.hours === null ? '' : `${card.hours}h`
}

const timeText = (time: string | null) => {
  if (!time) return null
  const [h, m] = time.split(':').map(Number)
  // "7am", "12:30pm": short enough for a narrow day column.
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
}

/** "8am–10am" for a visit's arrival window ("10pm–2am (next day)" overnight), "7am" for a timed card, null with no time. */
export const cardTimeText = (card: Pick<DispatchCard, 'time' | 'timeEnd'>): string | null => {
  const a = timeText(card.time)
  const b = card.timeEnd ? timeText(card.timeEnd) : null
  return a && b ? `${a}–${b}${card.time && card.timeEnd && card.timeEnd < card.time ? ' (next day)' : ''}` : a
}

/** The status as a small dot + word (not a loud chip). Dot colors are shapes only; the word carries the meaning in dark ink. */
const TONE_DOT: Record<DispatchTone, string> = { waiting: alertClass('warning').solid, scheduled: statusClass('scheduled').solid, on_site: statusClass('in_progress').solid, done: statusClass('done').solid, skipped: statusClass('cancelled').solid }

export { CLAMP, LotLines }

/** One fact, one line: cut with an ellipsis, never split in the middle of a word. */
const ONE_LINE = 'block min-w-0 truncate'
/** A name or a service: up to two lines, broken between words; inside a word only when that word alone is wider than the card. */
const TWO_LINES = 'line-clamp-2 min-w-0 [overflow-wrap:break-word]'

/** Gate / access notes, in full (a code is never cut off). */
export function AccessLine({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span data-access className={`mt-1 block whitespace-pre-wrap text-ui-sm leading-5 text-ink [overflow-wrap:anywhere] ${className}`}>
      <span className="font-semibold">Access: </span>
      {text}
    </span>
  )
}

/**
 * A card's status, the same on every view: Saving… (spinner), the amber "Needs crew" chip, a check for Scheduled, else a dot and
 * the word. Always dark ink.
 */
export function StatusMark({ card, saving = false }: { card: DispatchCard; saving?: boolean }) {
  if (saving)
    return (
      <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
        <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-gray-800 border-t-transparent motion-reduce:animate-none" />
        Saving…
      </span>
    )
  if (isNeedsCrew(card)) return <Badge data-status-word tone="warning" className="min-w-0 max-w-full px-1.5 py-0 font-semibold [overflow-wrap:normal]">Needs crew</Badge>
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-x-1 text-ink">
      {card.status === 'Scheduled' ? (
        <span aria-hidden="true" data-mark="scheduled" className={`shrink-0 font-bold ${statusClass('scheduled').ink}`}>✓</span>
      ) : (
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[card.tone]}`} />
      )}
      <span data-status-word className="max-w-full [overflow-wrap:normal]">{card.status}</span>
    </span>
  )
}

/** Work with a day and no crew: a dashed "?" (never a person's initials). */
export function NoCrewIcon() {
  return <span aria-hidden="true" data-icon="no-crew" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-gray-700 text-ui-sm font-bold text-ink">?</span>
}

/**
 * One card (week cell, month day, tray). Click opens the side panel. The non-drag way is the ⋯ button (on hover / keyboard
 * focus; always shown on touch) and right-click / long-press, both opening the Move… sheet.
 */
export function ScheduleCard({
  card,
  color,
  dayHours = DEFAULT_CREW_DAY_HOURS,
  compact = false,
  canDrag,
  canEdit = false,
  lifted,
  saving,
  icons,
  extra,
  clippedStart,
  clippedEnd,
  selected,
  onSelect,
  onOpen,
  onMove,
  onDragStart,
  onDragEnd,
  className = '',
  style,
  crewName,
  grip = false,
}: {
  card: DispatchCard
  color: string
  dayHours?: number
  compact?: boolean
  canDrag: boolean
  /** May this person move cards at all? Only they are told why one is locked. */
  canEdit?: boolean
  lifted?: boolean
  saving?: boolean
  /** Small marks beside the status (crew accepted, rolled). */
  icons?: React.ReactNode
  /** A line under the card's meta (tray: the day, waiting tag). */
  extra?: React.ReactNode
  clippedStart?: boolean
  clippedEnd?: boolean
  selected?: boolean
  onSelect?: (e: React.MouseEvent | React.ChangeEvent) => void
  onOpen: (e: React.MouseEvent) => void
  onMove?: () => void
  onDragStart?: (e: React.DragEvent) => void
  onDragEnd?: () => void
  className?: string
  style?: React.CSSProperties
  /** The crew's name, for the tooltip. */
  crewName?: string | null
  /** Not assigned: a visible grab handle. */
  grip?: boolean
}) {
  const dur = hoursText(card, dayHours)
  const time = cardTimeText(card)
  // A builder's lot reads as its lot ("Golden · Lot 18"); a homeowner's job reads as their name (the address is in the panel).
  const title = card.where === card.address && card.customerName ? card.customerName : card.where
  // Only facts that say something: a real time (or that one is missing), a length other than the usual day, and a status that
  // needs a look. "All day", "Any time" and "Scheduled" are the defaults, so a card does not print them.
  // Work with no day says so only on hover: it sits in Not assigned, which already says it.
  const when = time ?? (card.needsTime ? 'Set a time' : null)
  const town = townOf(card.address)
  const length = dur && !(card.kind === 'trade' && card.installDays === 1) ? dur : null
  const usual = !saving && !isNeedsCrew(card) && card.status === 'Scheduled'
  const lock = canEdit ? card.locked : null
  return (
    <LockableArticle
      lock={lock}
      data-card={card.key}
      data-job-id={card.jobId ?? undefined}
      draggable={canDrag}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onContextMenu={
        onMove
          ? (e) => {
              e.preventDefault()
              onMove()
            }
          : undefined
      }
      data-lifted={lifted ? '' : undefined}
      data-saving={saving ? '' : undefined}
      aria-busy={saving || undefined}
      className={`sched-card group relative flex min-w-0 flex-col border-l-[3px] bg-surface text-ink ${canDrag ? 'cursor-grab active:cursor-grabbing' : ''} ${selected ? 'ring-2 ring-brand-600' : ''} ${className}`}
      style={{ borderLeftColor: color, backgroundImage: `linear-gradient(${tint(color)}, ${tint(color)})`, ...style }}
      title={[when ?? (!card.start ? 'Needs a day' : card.kind === 'trade' && card.installDays >= 1 ? 'All day' : 'Any time'), title, card.what, crewName, card.access ? `Access: ${card.access}` : null, lock ? lockLabel(lock) : null].filter(Boolean).join(' · ')}
    >
      <div className={`flex min-w-0 items-start gap-1.5 ${compact ? 'px-2 py-1' : 'px-1.5 py-2'}`}>
        {grip && canDrag ? <span aria-hidden="true" title="Drag onto a day" className="-ml-1 mt-0.5 shrink-0 select-none text-ui-base font-bold leading-5 tracking-[-0.2em] text-ink">⋮⋮</span> : null}
        {onSelect ? <input type="checkbox" aria-label={`Pick ${card.where}`} checked={Boolean(selected)} onChange={onSelect} className="mt-0.5 h-4 w-4 shrink-0 accent-brand-700" /> : null}
        <a href={card.jobId ? `/ops/jobs/${card.jobId}` : `/ops/schedule?view=visits${card.start ? `&day=${card.start}` : ''}`} draggable={false} onClick={onOpen} className="min-w-0 flex-1 rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600">
          {compact ? (
            // Month: who it is for, then the crew (and anything to act on); the trade is the colored edge, the rest is in the panel.
            <>
              {card.lot ? (
                <>
                  {time ? <span className={`${ONE_LINE} sched-num text-ui-sm font-bold leading-5 text-ink`}>{time}</span> : null}
                  <LotLines lot={card.lot} underClass={ONE_LINE} />
                </>
              ) : (
                <span className={`${ONE_LINE} text-ui-sm font-semibold leading-5 text-ink`}>
                  {time ? <span className="sched-num font-bold">{time} </span> : null}
                  {title}
                </span>
              )}
              {crewName || card.emergency || !usual || lock ? (
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-ui-sm leading-5 text-ink">
                  {crewName ? <span className="min-w-0 max-w-full truncate">{crewName}</span> : null}
                  {card.emergency ? <span className="whitespace-nowrap font-bold text-red-900">Emergency</span> : null}
                  {usual ? null : <StatusMark card={card} saving={saving} />}
                  {lock ? <LockMark reason={lock} /> : null}
                </span>
              ) : null}
            </>
          ) : (
            <>
              {when || length || lock || clippedStart || clippedEnd ? (
                <span className={`sched-num flex min-w-0 items-center gap-1.5 text-ui-sm font-semibold text-ink ${onMove ? '[@media(hover:none)]:pr-11' : ''}`}>
                  {/* A time is never cut off: the two parts wrap between each other, not inside. */}
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1">
                    {clippedStart ? <span aria-label="Started earlier">‹</span> : null}
                    {when ? <span className="whitespace-nowrap">{when}</span> : null}
                    {when && length ? <span aria-hidden="true">·</span> : null}
                    {length ? <span className="whitespace-nowrap">{length}</span> : null}
                    {clippedEnd ? <span aria-label="Runs past this week">›</span> : null}
                  </span>
                  {lock ? <LockMark reason={lock} /> : null}
                </span>
              ) : null}
              {card.emergency ? <EmergencyBadge className="mt-1 self-start whitespace-nowrap px-1.5 before:hidden" /> : null}
              {/* A name may take two lines, broken between words; every other fact keeps to one. */}
              {card.lot ? (
                <LotLines lot={card.lot} leadClass={onMove ? '[@media(hover:none)]:pr-11' : ''} underClass={TWO_LINES} />
              ) : (
                <span className={`${TWO_LINES} text-ui-sm font-semibold leading-5 text-ink ${onMove ? '[@media(hover:none)]:pr-11' : ''}`}>{title}</span>
              )}
              {card.what.split(' · ').map((part, i) => (
                <span key={i} className={`${TWO_LINES} text-ui-sm leading-5 text-ink`}>{part}</span>
              ))}
              {town && !title.includes(town) ? <span className={`${TWO_LINES} text-ui-sm leading-5 text-ink`}>{town}</span> : null}
              {/* How to get in, on a phone's lists; a computer's grid has it on hover. */}
              {card.access ? <AccessLine text={card.access} className="lg:hidden" /> : null}
              {!usual || icons ? (
                <span className="mt-1 flex flex-wrap items-center gap-x-1.5 text-ui-sm leading-5 text-ink">
                  {usual ? null : <StatusMark card={card} saving={saving} />}
                  {icons}
                </span>
              ) : null}
              {extra ? <span className="mt-1 flex flex-wrap items-center gap-1.5">{extra}</span> : null}
            </>
          )}
        </a>
        {onMove && !compact ? (
          <button
            type="button"
            onClick={onMove}
            aria-label={`Move ${card.where}…`}
            title="Move…"
            className="absolute right-0.5 top-0.5 inline-flex h-8 w-8 items-center justify-center rounded-ui bg-surface [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 text-ui-lg font-bold leading-none text-gray-800 hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 [@media(hover:none)]:min-h-tap [@media(hover:none)]:min-w-tap"
          >
            ⋯
          </button>
        ) : null}
      </div>
    </LockableArticle>
  )
}

/** The one capacity color scale (every view): green up to a full day → red over (`capacityTone`). */
/** The words-over-the-cell chip for each `previewTone`. */
export const PREVIEW_CHIP = { ok: 'bg-emerald-50 text-emerald-900', warn: 'bg-amber-100 text-amber-900', bad: 'bg-red-50 text-danger' } as const
export const CAPACITY_FILL: Record<CapacityTone | 'empty', string> = { fits: 'bg-emerald-600', over: 'bg-danger', empty: 'bg-transparent' }

/** Planned vs the crew day: a 4px bar in the one capacity scale. */
export function LoadBar({ planned, dayHours, label }: { planned: number; dayHours: number; label?: string }) {
  const share = dayHours > 0 ? planned / dayHours : 0
  const fill = CAPACITY_FILL[capacityTone(planned, dayHours)]
  return (
    <div className="flex items-center gap-1.5" title={label}>
      <div aria-hidden="true" className="h-1 flex-1 overflow-hidden rounded-full bg-surface-line">
        <div className={`h-1 rounded-full ${fill}`} style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} />
      </div>
      {label ? <span className={`sched-num whitespace-nowrap text-ui-sm font-semibold ${share > 1 ? 'text-danger' : 'text-ink'}`}>{label}</span> : null}
    </div>
  )
}

export function initials(name: string): string {
  const w = name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? w[w.length - 1][0] : w[0]?.[1] ?? '')).toUpperCase() || '·'
}

// ---------------------------------------------------------------------------------------------------------------------
// Move… sheet (the phone's way, and the keyboard's): pick a day and a crew, see each crew's room that day
// ---------------------------------------------------------------------------------------------------------------------

/** The Move sheet's roll. With `lateRolls`, a multi-day crew that already started is not offered a roll it would refuse. */
function SheetRoll({ card, today, rolling, onStart, onPick }: { card: DispatchCard; today: string; rolling: boolean; onStart: () => void; onPick: (reason: RollReason | null) => void }) {
  const lateRolls = useOrgFeatures().lateRolls
  if (lateRolls && card.start && calendarDaySpan(card.installDays) > 1 && card.start < today) {
    // Past its last day it needs the days left, which only the job page asks. In the middle of its days there is nothing to offer.
    return card.jobId && needsDaysLeft({ scheduled_date: card.start, install_days: card.installDays }, today) ? (
      <Link href={`/ops/jobs/${card.jobId}?tab=crews`} className={buttonVariants({ variant: 'secondary' })}>Roll it from the job</Link>
    ) : null
  }
  return rolling ? (
    <div>
      <p className="mb-2 text-ui-sm text-ink">Moves to the crew’s next working day. Why?</p>
      <RollChips onPick={onPick} />
    </div>
  ) : (
    <Button variant="secondary" onClick={onStart}>Not ready — roll</Button>
  )
}

export function MoveSheet({
  card,
  fromDay,
  crews,
  days: shownDays,
  today,
  dayHours,
  cellCardsOn: shownCards,
  visitsOn = false,
  initialDay = null,
  rollEnabled = false,
  onMove,
  onUnschedule,
  onRoll,
  onOpenRecord,
  onClose,
  holidays: shownHolidays = {},
  trades = [],
  busy: shownBusy,
  anyDay = false,
}: {
  anyDay?: boolean
  /** The company has service plans: the next week's read includes visits. */
  visitsOn?: boolean
  card: DispatchCard | null
  fromDay: string | null
  crews: readonly ScheduleCrew[]
  /** The days offered (loaded, so their room is known). One day (the Day view) adds a date box for any other. */
  days: readonly string[]
  today: string
  dayHours: number
  cellCardsOn: (day: string, crew: string) => readonly DispatchCard[]
  /** The day to start on. */
  initialDay?: string | null
  rollEnabled?: boolean
  onMove: (item: MoveItem) => void
  onUnschedule?: (card: DispatchCard) => void
  onRoll?: (card: DispatchCard, reason: RollReason | null) => void
  /** Phone: the tap opened this sheet, so the record is one more tap. */
  onOpenRecord?: (card: DispatchCard) => void
  onClose: () => void
  /** Company holidays (day → name): marked on the day chips. */
  holidays?: Record<string, string>
  /** Which crews do this trade: the preselected "Best" crew is one of them. */
  trades?: ReadonlyArray<{ slug: string; label: string }>
  /** The crews' calendar test: a busy crew is not preselected. */
  busy?: (crewId: string, day: string) => boolean
}) {
  const open = Boolean(card)
  // No working day left on screen (a Sunday, a Saturday, a month that ends on one): the sheet reads on into the next week.
  const short = open && !shownDays.some((d) => d >= today && workingDay(d, shownHolidays))
  const lastShown = shownDays[shownDays.length - 1]
  const nextFrom = short ? (lastShown && lastShown >= today ? addDaysYmd(lastShown, 1) : today) : null
  const next = useNextWeek(nextFrom, today, visitsOn, dayHours)
  const more = next && next !== 'failed' ? next : null
  const moreCalendars = useCrewCalendars(nextFrom ?? today, nextFrom ? addDaysYmd(nextFrom, 6) : today, more?.data ?? null)
  const days = more ? [...shownDays, ...more.days] : shownDays
  const holidays = more ? { ...shownHolidays, ...more.data.holidays } : shownHolidays
  const cellCardsOn = (d: string, crew: string) => (more?.days.includes(d) ? (more.cards.get(d) ?? []).filter((c) => c.column === crew) : shownCards(d, crew))
  const busy = (id: string, d: string) => (more?.days.includes(d) ? moreCalendars.busy(id, d) : Boolean(shownBusy?.(id, d)))
  const reading = short && !next
  // The next week's jobs loaded but its visits did not: its hours are not the whole day, so nothing there "fits" or is suggested.
  const noVisits = Boolean(more?.data.visitsFailed)
  const unread = (d: string) => noVisits && Boolean(more?.days.includes(d))
  const choices = days.filter((d) => d >= today)
  const [day, setDay] = React.useState<string | null>(null)
  const [length, setLength] = React.useState<InstallDays>(1)
  const [rolling, setRolling] = React.useState(false)
  /** The crew the person tapped (a row is a choice; Book commits). UNASSIGNED = "No crew yet"; null = the preselected one. */
  const [tapped, setCrewPick] = React.useState<string | null>(null)
  /** Crews listed for the trade, with room, not busy, never one the booking would put over. */
  const sheetFit = (c: DispatchCard, on: readonly string[], installDays: InstallDays) => {
    const sized = c.kind === 'trade' ? { ...c, installDays } : c
    const fits = (id: string, d: string) => {
      const p = dropPreview({ ...sized, column: UNASSIGNED }, { fromDay, day: d, crew: id }, cellCardsOn, crews, today, dayHours)
      return p.ok && p.over === 0
    }
    return { card: sized, crews, matches: (x: FitCrew) => crewDoesTrade(c, x, trades), days: on, today, cellCardsOn, dayHours, holidays, busy: (id: string, d: string) => busy(id, d) || !fits(id, d) }
  }
  /** The day the sheet opens on for waiting work: the suggested one (never an ask day), else the first working day. Never a weekend. */
  const openingDay = (c: DispatchCard) => {
    const s = noVisits ? null : suggestFit(sheetFit(c, choices, installDaysOrDefault(c.installDays)))
    return s && !s.ask ? s.day : choices.find((d) => workingDay(d, holidays))
  }
  React.useEffect(() => {
    if (!card) return
    setDay(null)
    setLength(installDaysOrDefault(card.installDays))
    setRolling(false)
    setCrewPick(null)
  }, [card?.key]) // eslint-disable-line react-hooks/exhaustive-deps
  // Preselect once the days are all in (a tap made meanwhile stays): the day it is on, else a working day, else none.
  React.useEffect(() => {
    if (!card || reading) return
    const own = initialDay && choices.includes(initialDay) ? initialDay : card.start && choices.includes(card.start) ? card.start : null
    setDay((picked) => picked ?? own ?? (!card.start ? openingDay(card) : choices.find((d) => workingDay(d, holidays))) ?? null)
  }, [card?.key, reading]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!card) return null
  const trade = card.kind === 'trade'
  const resized = trade && Boolean(card.start) && length !== installDaysOrDefault(card.installDays)
  /** The room a choice has, and whether there is anything to save: a new length alone is a change. */
  const preview = (crew: string | null) => {
    if (!day) return null
    const p = dropPreview(trade ? { ...card, installDays: length } : card, { fromDay, day, crew }, cellCardsOn, crews, today, dayHours)
    // A new length on the same day and crew: still counted against the day, so an over-hours one asks.
    if (resized && p.text === 'Already here') {
      const over = crew && crew !== UNASSIGNED ? dropPreview({ ...card, installDays: length, column: UNASSIGNED }, { fromDay, day, crew }, cellCardsOn, crews, today, dayHours).over : 0
      return { ok: true, over, text: over > 0 ? `Over by ${Math.round(over * 100) / 100}h` : formatInstallDays(length) }
    }
    // A day outside the ones read (the Day view's date box) has no known room.
    if (p.ok && !days.includes(day)) return { ...p, over: 0, text: '' }
    // Over on jobs alone is still over; "fits" is not known without the visits.
    const partial = p.ok && p.over === 0 && crew && crew !== UNASSIGNED && jobDates(trade ? { ...card, installDays: length } : card, day).some(unread)
    return partial ? { ...p, text: '' } : p
  }
  // Preselected: the crew it is on, whatever its hours (Book asks when over). Only work still waiting gets the Best crew.
  const current = card.column && card.column !== UNASSIGNED && !card.column.startsWith('person:') ? card.column : null
  // The day is already chosen (any day can be booked by hand): the best crew on it. As in the tray, only when every date the
  // job works is loaded (`days`): a second day that was never read has unknown room and calendar.
  const loaded = day ? jobDates(card.kind === 'trade' ? { ...card, installDays: length } : card, day).every((d) => days.includes(d) && !unread(d)) : false
  const best = card.column === UNASSIGNED && day && loaded ? bestFit(sheetFit(card, [day], length))?.crew ?? null : null
  // Work that has a day and no crew keeps "No crew yet" when it moves: Best is only a tag there.
  const crewPick = tapped ?? current ?? (card.start && card.column === UNASSIGNED ? UNASSIGNED : best)
  const notListed = (id: string | null) => {
    const crew = crews.find((c) => c.id === id)
    return crew ? wrongTradeNote(card, crew, trades) : null
  }
  /** What the crew's papers say for this work. Asks on Book; the owner's setting turns Book off for a new crew, day or longer job. */
  const papersOut = (id: string | null) => (day ? crewPapersWarning(card, crews.find((c) => c.id === id), day, trade ? length : undefined) : null)
  const papersEnded = (c: ScheduleCrew) => !!day && papersExpired(c.papers, lastWorkDay(day, trade ? length : 1))
  const refusedBooking = (id: string | null) => trade && !!id && !!day && papersOut(id)?.refused === true && isNewWork({ crew: current, day: card.start, days: card.installDays }, { crew: id, day, days: length })
  const pickedName = crewPick === UNASSIGNED ? 'No crew yet' : crews.find((c) => c.id === crewPick)?.name ?? null
  const item = (crew: string | null): MoveItem => ({ card, target: { fromDay, day: day as string, crew }, lengthDays: trade ? length : undefined, ...(more ? { holidays: more.data.holidays } : {}) })
  const noCrew = card.column === UNASSIGNED ? preview(null) : null
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`${card.start ? 'Move' : 'Schedule'} ${cardName(card)}`} description={card.where === cardName(card) ? card.what : `${card.what} · ${card.where}`} showClose>
        {/* min-w-0: a fieldset is otherwise as wide as its chips, which would cut them off instead of scrolling. */}
        <fieldset className="min-w-0">
          <legend className="text-ui-sm font-semibold text-ink">Day</legend>
          {/* Scrolls sideways: a fade and an arrow say there is more. Holidays and weekends are marked in the chip. */}
          <div className="relative">
            <div className="mt-1 flex gap-1.5 overflow-x-auto pb-1 pr-8">
              {choices.map((d) => (
                <button key={d} type="button" aria-pressed={day === d} aria-label={`${dayLabel(d)}${holidays[d] ? `, ${holidays[d]}` : isWeekend(d) ? ', weekend' : ''}`} onClick={() => setDay(d)} className={`flex min-h-tap min-w-[64px] shrink-0 flex-col items-center justify-center rounded-ui border px-2 py-1 text-ui-sm font-semibold ${day === d ? 'border-brand-700 bg-brand-700 text-white' : holidays[d] || isWeekend(d) ? 'sched-cell-off border-surface-line bg-surface text-ink' : 'border-surface-line bg-surface text-ink'}`}>
                  <span>{weekdayShort(d)}</span>
                  <span className="sched-num">{ymdFmt(d, { month: 'short', day: 'numeric' })}</span>
                  {holidays[d] ? <span className="text-ui-sm font-bold">Holiday</span> : null}
                </button>
              ))}
            </div>
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 flex w-12 items-center justify-end bg-gradient-to-l from-white via-white/80 to-transparent pb-1 text-2xl font-bold text-ink">›</span>
          </div>
          {noVisits ? <p role="status" className="mt-1 text-ui-sm font-semibold text-ink">Visits couldn’t load, so hours here are job crews only.</p> : null}
          {reading ? <p role="status" className="mt-1 text-ui-sm font-semibold text-ink">Loading next week…</p> : null}
          {shownDays.length === 1 || anyDay || short ? (
            <label className="mt-1 flex items-center gap-2 text-ui-sm font-semibold text-ink">
              Another day
              <input type="date" min={today} value={day ?? ''} onChange={(e) => setDay(e.target.value >= today ? e.target.value : null)} className="min-h-tap min-w-0 flex-1 rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink" />
            </label>
          ) : null}
        </fieldset>
        {trade ? (
          <fieldset>
            <legend className="text-ui-sm font-semibold text-ink">How long</legend>
            <div className="mt-1 flex gap-1.5" role="group">
              {INSTALL_DAY_OPTIONS.map((d) => (
                <button key={d} type="button" aria-pressed={length === d} onClick={() => setLength(d)} className={`min-h-tap flex-1 rounded-ui border px-2 text-ui-sm font-semibold ${length === d ? 'border-brand-700 bg-brand-700 text-white' : 'border-surface-line bg-surface text-ink'}`}>
                  {formatInstallDays(d)}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        <fieldset className="min-w-0">
          <legend className="text-ui-sm font-semibold text-ink">Crew</legend>
          {/* A row is a choice (Book commits). Over the crew day still picks, with a red chip, and asks on Book. */}
          <ul className="mt-1 flex flex-col gap-1.5" role="radiogroup" aria-label="Crew">
            {crews.map((c) => {
              const p = preview(c.id)
              const picked = crewPick === c.id
              return (
                <li key={c.id}>
                  <button type="button" role="radio" aria-checked={picked} disabled={!p?.ok} onClick={() => setCrewPick(c.id)} className={`flex min-h-tap w-full scroll-mb-24 items-center gap-3 rounded-ui border px-3 py-2 text-left text-ink ${picked ? 'border-brand-700 ring-2 ring-brand-700' : 'border-surface-line'} bg-white disabled:border-dashed disabled:bg-surface-subtle`}>
                    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ui-sm font-bold text-ink">{initials(c.name)}</span>
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <span className="min-w-0 break-words text-ui-base font-semibold">{c.name}</span>
                      {best === c.id ? <span /* ui-ok: why this crew is preselected */ className="rounded-full bg-brand-700 px-2 text-ui-sm font-bold text-white">Best</span> : null}
                      {papersOut(c.id) ? <span className="w-full break-words text-ui-sm font-semibold text-danger">{picked ? papersOut(c.id)?.text : papersEnded(c) ? 'Papers out of date' : c.papers === 'unread' ? 'Papers not checked' : 'No insurance date'}</span> : null}{/* roofing-ok: a crew's own liability insurance */}
                    </span>
                    {/* ONE chip, even when both apply: two stacked made a row tall enough to hide behind the Book button. */}
                    {p && p.over > 0 ? (
                      <span /* ui-ok: over-capacity chip */ className="max-w-[45%] shrink-0 rounded-ui bg-red-50 px-2 text-right text-ui-sm font-bold text-danger">{notListed(c.id) ? `${p.text.replace('Over by', 'Over')} · not this trade` : p.text}</span>
                    ) : notListed(c.id) ? (
                      <span /* ui-ok: wrong-trade chip */ className="whitespace-nowrap rounded-full bg-amber-100 px-2 text-ui-sm font-bold text-amber-900">Not this trade</span>
                    ) : (
                      <span className="whitespace-nowrap text-ui-sm font-semibold text-ink">{p?.text ?? ''}</span>
                    )}
                  </button>
                </li>
              )
            })}
            {card.column === UNASSIGNED ? (
              <li>
                <button type="button" role="radio" aria-checked={crewPick === UNASSIGNED} disabled={!noCrew?.ok} onClick={() => setCrewPick(UNASSIGNED)} className={`flex min-h-tap w-full items-center justify-center rounded-ui border bg-white px-3 text-ui-base font-semibold text-ink ${crewPick === UNASSIGNED ? 'border-brand-700 ring-2 ring-brand-700' : 'border-surface-line'} disabled:border-dashed disabled:bg-surface-subtle`}>
                  No crew yet
                </button>
              </li>
            ) : null}
          </ul>
        </fieldset>
        {/* The one clear commit, pinned to the bottom of the sheet. */}
        {/* Sits over the sheet's own bottom padding, so the list never shows under it. */}
        <div className="sticky bottom-[calc(-1.25rem-env(safe-area-inset-bottom))] -mx-1 bg-white px-1 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2 sm:-bottom-5 sm:pb-3">
          <Button
            className="h-auto w-full whitespace-normal py-2"
            disabled={!day || crewPick === null || refusedBooking(crewPick === UNASSIGNED ? null : crewPick) || !preview(crewPick === UNASSIGNED ? null : crewPick)?.ok}
            onClick={async () => {
              if (!day || crewPick === null) return
              const chosen = crewPick === UNASSIGNED ? null : crewPick
              const p = preview(chosen)
              const crewName = crews.find((c) => c.id === chosen)?.name ?? 'That crew'
              const concerns = [papersOut(chosen)?.text, notListed(chosen), p && p.over > 0 ? `${crewName} is ${p.text.toLowerCase()} that day` : null].filter(Boolean)
              if (concerns.length && !(await confirmDialog({ title: `${concerns.join('. ')}. Book ${cardName(card)} anyway?`, confirmLabel: 'Book', cancelLabel: 'Cancel' }))) return
              onMove(item(chosen))
            }}
          >
            {day && crewPick !== null ? `Book ${dayLabel(day)} · ${pickedName ?? 'same crew'}` : 'Pick a day and a crew'}
          </Button>
        </div>
        {onOpenRecord ? <Button variant="secondary" onClick={() => onOpenRecord(card)}>{card.kind === 'visit' ? 'Open visit' : 'Open job'}</Button> : null}
        {card.kind === 'trade' && card.start && (onUnschedule || (rollEnabled && onRoll)) ? (
          <div className="flex flex-col gap-2 border-t border-surface-line pt-3">
            {rollEnabled && onRoll && card.start <= today ? <SheetRoll card={card} today={today} rolling={rolling} onStart={() => setRolling(true)} onPick={(r) => onRoll(card, r)} /> : null}
            {onUnschedule ? <Button variant="secondary" onClick={() => onUnschedule(card)}>Take it off the schedule</Button> : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Not assigned: the one home for unassigned work, a pinned column on the right (a sheet on a phone)
// ---------------------------------------------------------------------------------------------------------------------

export type TrayItem = { card: DispatchCard; soldAt: string | null; trade: string; builder: string | null; development: string | null }

/** Tray items: the to-be-scheduled list (no day yet). Dated work with no crew is in the "No crew yet" row, not here. */
export function trayItems(trayCardsList: readonly DispatchCard[], queue: readonly QueueRow[]): TrayItem[] {
  const byId = new Map(queue.map((q) => [q.id, q]))
  return trayCardsList.map((card) => {
    const q = byId.get(card.id)
    // The development comes as its own field: never read it out of the lot's label.
    const development = q?.community ?? null
    return { card, soldAt: q?.sold_at ?? null, trade: q?.trade ?? '', builder: development ? q?.customer_name ?? null : null, development }
  })
}

export function NotAssignedTray({
  inSheet = false,
  items,
  today,
  trades,
  crews,
  fitDays,
  dayHours,
  cellCardsOn,
  canEdit,
  held,
  onPick,
  onOpen,
  onMoveOpen,
  onPlace,
  pending,
  className = '',
  calendars,
  holidays,
  onCollapse,
}: {
  items: readonly TrayItem[]
  today: string
  trades: ReadonlyArray<{ slug: string; label: string }>
  crews: readonly ScheduleCrew[]
  /** Days the best fit may pick (loaded, today or later). */
  fitDays: readonly string[]
  dayHours: number
  cellCardsOn: (day: string, crew: string) => readonly DispatchCard[]
  canEdit: boolean
  held: Held | null
  onPick: (h: Held | null) => void
  onOpen: (card: DispatchCard) => (e: React.MouseEvent) => void
  onMoveOpen: (card: DispatchCard) => void
  onPlace: (items: MoveItem[]) => void
  pending: Record<string, unknown>
  /** In the phone sheet, whose title already says "Not assigned (n)": no second heading. */
  inSheet?: boolean
  /** Computer: folds the panel into its tab. */
  onCollapse?: () => void
  calendars: CrewCalendars
  /** Company holidays: never suggested. */
  holidays?: Readonly<Record<string, string>>
  className?: string
}) {
  const [q, setQ] = React.useState('')
  const [sort, setSort] = React.useState<TraySort>('oldest')
  const [group, setGroup] = React.useState<TrayGroupBy>('none')
  const [picked, setPicked] = React.useState<string[]>([])
  // Picking several is a mode: no card ever needs a tick to be dragged.
  const [selecting, setSelecting] = React.useState(false)
  const lastPicked = React.useRef<string | null>(null)
  const needle = q.trim().toLowerCase()
  const shown = sortTray(
    items.filter((it) => !needle || [it.card.where, it.card.what, it.card.customerName, it.card.address, it.builder, townOf(it.card.address)].filter(Boolean).join(' ').toLowerCase().includes(needle)),
    sort
  )
  const groups = groupTray(shown, group)
  const flat = groups.flatMap((g) => g.items)
  const pickedCards = flat.filter((it) => picked.includes(it.card.key)).map((it) => it.card)
  const toggle = (key: string, range: boolean) => {
    setPicked((cur) => {
      if (range && lastPicked.current) {
        const a = flat.findIndex((x) => x.card.key === lastPicked.current)
        const b = flat.findIndex((x) => x.card.key === key)
        if (a >= 0 && b >= 0) return Array.from(new Set([...cur, ...flat.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.card.key)]))
      }
      return cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    })
    lastPicked.current = key
  }
  // "Drag a card onto a day": shown until dismissed (remembered on this device).
  const [hintHidden, setHintHidden] = React.useState(true)
  React.useEffect(() => {
    try {
      setHintHidden(window.localStorage.getItem('sched-drag-hint') === '1')
    } catch {
      setHintHidden(false)
    }
  }, [])
  const hideHint = () => {
    setHintHidden(true)
    try {
      window.localStorage.setItem('sched-drag-hint', '1')
    } catch {
      // private mode: hidden for this visit only
    }
  }
  const fitFor = (it: TrayItem): Suggestion | null => (canEdit ? suggestForCard(it.card, { crews, trades, days: fitDays, today, cellCardsOn, dayHours, holidays, busy: calendars.busy }) : null)
  const selectButton =
    canEdit && items.length > 1 ? (
      <button
        type="button"
        aria-pressed={selecting}
        onClick={() => {
          setSelecting(!selecting)
          setPicked([])
        }}
        className="min-h-tap min-w-tap shrink-0 rounded-ui px-2 text-ui-sm font-semibold text-ink hover:bg-surface-subtle"
      >
        {selecting ? 'Done' : 'Select'}
      </button>
    ) : null
  return (
    <aside aria-label="Not assigned" className={`sched-panel flex min-h-0 flex-col border border-surface-line bg-surface text-ink ${className}`}>
      {/* In the phone sheet the sheet's title names the list and counts it, so there is no header row here. */}
      {inSheet ? null : (
        <div className="flex items-center justify-between gap-2 border-b border-surface-line px-3 py-3">
          <h2 className="whitespace-nowrap text-ui-base font-bold text-ink">Not assigned</h2>
          <span /* ui-ok: count badge */ className="sched-num mr-auto inline-flex min-w-[28px] items-center justify-center rounded-full bg-brand-200 px-2 text-ui-sm font-bold text-brand-900">{items.length}</span>
          {selectButton}
          {onCollapse ? (
            <button type="button" onClick={onCollapse} aria-label="Hide Not assigned" title="Hide Not assigned" className="inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-ui text-ui-lg font-bold text-ink hover:bg-surface-subtle">»</button>
          ) : null}
        </div>
      )}
      {items.length ? (
        <div className="flex flex-col gap-2 border-b border-surface-line px-3 py-2">
          <div className="flex items-center gap-2">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={inSheet ? 'Search' : 'Search jobs'} aria-label="Search Not assigned" className="min-h-tap w-full min-w-0 flex-1 rounded-ui border border-surface-line bg-white px-3 text-ui-base text-ink" />
            {inSheet ? selectButton : null}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as TraySort)} className="min-h-tap w-full min-w-0 rounded-ui border border-surface-line bg-white px-1 text-ui-sm text-ink max-lg:text-ui-base">
              <option value="oldest">Oldest</option>
              <option value="town">Town</option>
              <option value="trade">Trade</option>
            </select>
            <select aria-label="Group" value={group} onChange={(e) => setGroup(e.target.value as TrayGroupBy)} className="min-h-tap w-full min-w-0 rounded-ui border border-surface-line bg-white px-1 text-ui-sm text-ink max-lg:text-ui-base">
              <option value="none">No group</option>
              <option value="builder">Builder › development</option>
              <option value="town">Town</option>
            </select>
          </div>
          {canEdit && !hintHidden && !isPhone() ? (
            <p className="flex items-center justify-between gap-2 rounded-ui bg-surface-subtle px-2 text-ui-sm font-semibold text-ink">
              <span><span aria-hidden="true">⋮⋮ </span>Drag a card onto a day</span>
              <button type="button" onClick={hideHint} className="min-h-tap shrink-0 whitespace-nowrap rounded-ui px-2 text-ui-sm font-semibold text-ink hover:bg-surface">Got it</button>
            </p>
          ) : null}
          {canEdit && picked.length ? (
            <p className="flex items-center justify-between text-ui-sm font-semibold text-ink">
              {picked.length} picked · drag any of them
              <button type="button" onClick={() => setPicked([])} className="min-h-tap rounded-ui px-2 text-ui-sm font-semibold text-ink hover:bg-surface-subtle">Clear</button>
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <span aria-hidden="true" /* ui-ok: empty-state check mark */ className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 text-ui-lg font-bold text-emerald-900">✓</span>
            <p className="text-ui-base font-semibold text-ink">Everything’s on the schedule</p>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-6 text-center text-ui-sm text-ink">Nothing matches “{q}”.</p>
        ) : (
          groups.map((g) => (
            <section key={g.label || 'all'} aria-label={g.label || undefined}>
              {g.label ? <h3 className="sticky top-0 z-10 -mx-3 bg-surface px-3 pb-1 pt-3 text-ui-sm font-bold uppercase tracking-wide text-ink [overflow-wrap:anywhere]">{g.label} · {g.items.length}</h3> : null}
              <ul className="mt-2 flex flex-col gap-2">
                {g.items.map((it) => {
                  const fit = fitFor(it)
                  const waited = it.card.start ? null : daysWaiting(it.soldAt, today)
                  const tag = waitingTag(waited)
                  const isPicked = picked.includes(it.card.key)
                  const canDrag = canEdit && !it.card.locked && !pending[it.card.key]
                  return (
                    <li key={it.card.key}>
                      <ScheduleCard
                        card={it.card}
                        color={colorOf(it.card, trades)}
                        dayHours={dayHours}
                        canDrag={canDrag}
                        grip={!isPhone()}
                        canEdit={canEdit}
                        lifted={Boolean(held?.cards.some((c) => c.key === it.card.key))}
                        saving={Boolean(pending[it.card.key])}
                        selected={isPicked}
                        onSelect={canEdit && selecting ? (e) => toggle(it.card.key, Boolean((e.nativeEvent as MouseEvent).shiftKey)) : undefined}
                        onOpen={(e) => {
                          if (!canEdit || !e.shiftKey) return onOpen(it.card)(e)
                          e.preventDefault()
                          setSelecting(true)
                          toggle(it.card.key, true)
                        }}
                        onMove={canEdit && !it.card.locked ? () => onMoveOpen(it.card) : undefined}
                        onDragStart={(e) => {
                          const cards = isPicked && pickedCards.length > 1 ? pickedCards : [it.card]
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('text/plain', cards.map((c) => c.key).join(','))
                          onPick({ cards, fromDay: it.card.start })
                          // Dragged once: the hint has done its job. A moment later, so nothing shifts as the drag starts.
                          window.setTimeout(hideHint, 500)
                        }}
                        onDragEnd={() => onPick(null)}
                        extra={
                          <>
                            {tag ? <Badge tone="warning" className="px-2 py-0 text-ui-sm font-semibold">{tag}</Badge> : waited !== null && waited > 0 ? <span className="text-ui-sm text-ink">{waited}d waiting</span> : null}
                          </>
                        }
                      />
                      {!fit && canEdit && it.card.kind === 'trade' && !it.card.start && !it.card.locked ? (
                        // No working day on screen (a weekend): one tap opens the sheet, which reads next week and suggests there.
                        nextWeekOnly(fitDays, today, holidays ?? {}) && crews.some((c) => crewDoesTrade(it.card, c, trades)) ? (
                          <button type="button" onClick={() => onMoveOpen(it.card)} className="mt-1 flex min-h-tap w-full items-center gap-1.5 rounded-ui px-2 text-left text-ui-sm font-semibold text-emerald-900 hover:bg-emerald-50">
                            <span aria-hidden="true">→</span>Next week: see days
                          </button>
                        ) : (
                          <p className="mt-1 px-2 text-ui-sm text-ink">{noBestWords(it.card, crews, trades, today)}</p>
                        )
                      ) : null}
                      {fit ? (
                        <button type="button" onClick={() => onPlace([{ card: it.card, target: { fromDay: null, day: fit.day, crew: fit.crew } }])} className="mt-1 flex min-h-tap w-full items-center gap-1.5 rounded-ui px-2 text-left text-ui-sm font-semibold text-emerald-900 hover:bg-emerald-50">
                          <span aria-hidden="true">→</span>
                          {/* Saturday is a question, never "Best": it is said in full. */}
                          <span title={fit.crewName} className={fit.ask ? 'min-w-0 break-words' : CLAMP}>
                            {fit.ask ? `${fit.ask === 'full' ? 'Weekdays are full' : 'No weekdays left'}. ${jobDates(it.card, fit.day).map(weekdayShort).join(' + ')}? ${fit.crewName}` : `Best: ${fit.crewName} · ${weekdayShort(fit.day)}`} ({Math.round(fit.free * 100) / 100}h {calendars.spareWord(fit.crew)})
                          </span>
                        </button>
                      ) : null}
                      {/* Its own line: the suggestion above is cut short on a phone. */}
                      {fit && crewPapersWarning(it.card, crews.find((c) => c.id === fit.crew), fit.day) ? <p className="px-2 pb-1 text-ui-sm font-semibold text-danger">Check their papers first</p> : null}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </aside>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// The panel beside a calendar on a computer: open, or a slim tab with the count
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Is there room for a board `needs` px wide with Not assigned open beside it? Put the ref on the row that holds both; the answer
 * feeds `useTrayDock`. Judged when the board first appears and when the window is resized, never while it is in use (a new week
 * or filter can change the width the days need, and the panel must not move under the person's hand). Week and Month.
 */
export function useTrayFits(needs: number): [(el: HTMLDivElement | null) => void, boolean | undefined] {
  const [frame, setFrame] = React.useState<HTMLDivElement | null>(null)
  const [roomy, setRoomy] = React.useState<boolean | undefined>(undefined)
  const width = React.useRef(needs)
  width.current = needs
  const judged = React.useRef(false)
  React.useEffect(() => {
    if (!frame) return
    const fit = () => {
      // The panel's width (w-64, 2xl:w-80) and the gap beside it.
      const tray = (window.matchMedia?.('(min-width: 1536px)').matches ? 320 : 256) + 16
      if (!frame.clientWidth) return
      judged.current = true
      setRoomy(frame.clientWidth >= width.current + tray + 2)
    }
    if (!judged.current) fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [frame])
  return [setFrame, roomy]
}

/**
 * Whether Not assigned is open beside the calendar, remembered per person (`table_views`, like the last filter). Until they
 * choose: open when there is room (`fits`, from a board that measures itself), else folded on a small laptop, where it would
 * push days off screen.
 */
export function useTrayDock(fits?: boolean) {
  const [small] = React.useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(min-width: 1024px) and (max-width: 1359px)').matches))
  const [choice, setChoice] = React.useState<boolean | null>(null)
  const open = choice ?? fits ?? !small
  const chosen = React.useRef(false)
  React.useEffect(() => {
    let alive = true
    apiViewStore('sched_tray')
      .list()
      .then((views) => {
        const saved = views.find((v) => v.name === LAST_FILTER_VIEW)?.state?.filters?.open
        if (alive && !chosen.current && saved) setChoice(saved === '1')
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  const set = React.useCallback((next: boolean) => {
    chosen.current = true
    setChoice(next)
    void apiViewStore('sched_tray')
      .save(LAST_FILTER_VIEW, { sorting: [], search: '', filters: { open: next ? '1' : '0' } })
      .catch(() => undefined)
  }, [])
  /** "+ Schedule work" and its phone twin: a computer unfolds the panel and lands in its search; else the sheet opens. */
  const reveal = React.useCallback(
    (openSheet: () => void) => {
      if (!window.matchMedia?.('(min-width: 1024px)').matches) return openSheet()
      set(true)
      setTimeout(() => document.querySelector<HTMLInputElement>('aside[aria-label="Not assigned"] input[type=search]')?.focus(), 0)
    },
    [set]
  )
  return { open, set, reveal }
}

/** The folded panel: a tab down the right edge that opens it again. */
export function TrayTab({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button type="button" aria-label={`Show Not assigned (${count})`} onClick={onOpen} className="sched-panel sticky top-4 hidden w-12 shrink-0 flex-col items-center gap-3 border border-surface-line bg-surface py-3 text-ink hover:bg-surface-subtle lg:flex">
      <span aria-hidden="true" className="text-ui-lg font-bold">«</span>
      <span /* ui-ok: count badge */ className="sched-num inline-flex min-w-[28px] items-center justify-center rounded-full bg-brand-200 px-1 text-ui-sm font-bold text-brand-900">{count}</span>
      <span aria-hidden="true" className="text-ui-sm font-bold [writing-mode:vertical-rl]">Not assigned</span>
    </button>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Side panels: the job board's own JobPanel, and a visit's facts (the one record panel, components/ui/side-panel.tsx)
// ---------------------------------------------------------------------------------------------------------------------

/** The job board's own side panel; its job is read in the board's own shape when a card is opened. */
export function ScheduleJobPanel({ jobId, ...rest }: Omit<React.ComponentProps<typeof JobPanel>, 'job' | 'ownerName'>) {
  const [job, setJob] = React.useState<OpsBoardJob | null>(null)
  React.useEffect(() => {
    if (!jobId) return
    let alive = true
    getJson<{ jobs: OpsBoardJob[] }>(`/api/ops/jobs?id=${encodeURIComponent(jobId)}`)
      .then((d) => alive && setJob(d.jobs.find((j) => j.id === jobId) ?? null))
      .catch(() => alive && setJob(null))
    return () => {
      alive = false
    }
  }, [jobId])
  return <JobPanel jobId={jobId} job={job && job.id === jobId ? job : null} {...rest} />
}

/** "Change day, length or crew" in a side panel: one button per movable booking of the record that is open. */
/** The panel's bottom-bar slot: null when nothing can move, so the panel never draws an empty bar. */
export const scheduleEditSlot = (cards: readonly DispatchCard[], onEdit: (card: DispatchCard) => void) => (cards.some((c) => !c.locked) ? <ScheduleEdit cards={cards} onEdit={onEdit} /> : null)

export function ScheduleEdit({ cards, onEdit }: { cards: readonly DispatchCard[]; onEdit: (card: DispatchCard) => void }) {
  const movable = cards.filter((c) => !c.locked)
  if (!movable.length) return null
  return (
    <div className="flex flex-col gap-2">
      {movable.map((c) => (
        <Button key={c.key} variant="secondary" className="h-auto w-full whitespace-normal py-2" onClick={() => onEdit(c)}>
          Change day, length or crew{movable.length > 1 ? ` · ${c.what}` : ''}
        </Button>
      ))}
    </div>
  )
}

export function ScheduleVisitPanel({ open, card, crewName, onClose, guard, recordKey, edit }: { open: boolean; card: DispatchCard | undefined; crewName: string; onClose: () => void; guard: React.ComponentProps<typeof SidePanel>['guard']; recordKey?: string; edit?: React.ReactNode }) {
  return (
    <SidePanel open={open} onClose={onClose} guard={guard} recordKey={recordKey} title={(card?.lot ? card.where : card?.customerName || card?.where) || 'Visit'} fullPageHref={`/ops/schedule?view=visits${card?.start ? `&from=${card.start}` : ''}`}>
      {card ? (
        <div className="flex flex-col gap-3">
          <div className="panel-facts">
            <PanelFact label="Crew">{crewName}</PanelFact>
            <PanelFact label="Day">{card.start ? dayLabel(card.start) : 'No day'}</PanelFact>
            <PanelFact label="Status">{card.status}</PanelFact>
            <PanelFact label="Visit">{card.workOrderNumber ?? 'Visit'}</PanelFact>
          </div>
          {card.emergency ? <EmergencyBadge className="self-start" /> : null}
          <PanelFact label="Arrival">{card.timeEnd ? cardTimeText(card) : card.needsTime ? 'Set a time (none yet, or a move cleared it)' : 'Any time'}</PanelFact>
          <PanelFact label="Work">{card.what}</PanelFact>
          {card.phone ? <PanelFact label="Phone"><PhoneLink value={card.phone} className="-my-2.5 inline-flex min-h-tap items-center underline" /></PanelFact> : null}
          <AddressFact address={card.address} lat={card.lat} lng={card.lng} />
          {card.access ? <PanelFact label="Gate / access">{card.access}</PanelFact> : null}
          {edit ? <PanelActions>{edit}</PanelActions> : null}
        </div>
      ) : (
        <p>This visit isn&apos;t on the screen.</p>
      )}
    </SidePanel>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// "Let Bill know?": the deal's own thread, composer prefilled "To customer". The person reviews and sends; nothing auto-sends.
// ---------------------------------------------------------------------------------------------------------------------

export function CustomerNoticeSheet({ notices, onClose }: { notices: CustomerNotice[] | null; onClose: () => void }) {
  const brand = useOrgBrandNames()
  // The draft is written once, in the company's own name: wait for the name (at most 3 s) so it never says the generic one.
  const [waited, setWaited] = React.useState(false)
  React.useEffect(() => {
    const t = setTimeout(() => setWaited(true), 3000)
    return () => clearTimeout(t)
  }, [])
  const brandReady = brand.name !== GENERIC_BRAND_NAMES.name || waited
  const [index, setIndex] = React.useState(0)
  const [deal, setDeal] = React.useState<{ jobId: string; dealId: string | null; customerId: string | null } | null>(null)
  const list = notices ?? []
  const current = list[Math.min(index, list.length - 1)]
  React.useEffect(() => setIndex(0), [notices])
  React.useEffect(() => {
    if (!current) return
    let alive = true
    setDeal(null)
    // The job board's own read (job-board access + work categories): its deal and customer.
    getJson<{ jobs: OpsBoardJob[] }>(`/api/ops/jobs?id=${encodeURIComponent(current.jobId)}`)
      .then((d) => {
        const job = d.jobs.find((j) => j.id === current.jobId)
        const customer = job?.customer as { id?: string } | null | undefined
        if (alive) setDeal({ jobId: current.jobId, dealId: job?.project?.opportunity_id ?? null, customerId: customer?.id ?? null })
      })
      .catch(() => alive && setDeal({ jobId: current.jobId, dealId: null, customerId: null }))
    return () => {
      alive = false
    }
  }, [current])
  if (!current) return null
  const ready = deal && deal.jobId === current.jobId && brandReady
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Let ${current.firstName} know`} description={list.length > 1 ? `${index + 1} of ${list.length} customers. Review the message, then send it.` : 'Review the message, then send it. Nothing is sent until you do.'} showClose className="sm:max-w-xl">
        {!ready ? (
          <p className="text-ui-sm text-ink">Loading…</p>
        ) : deal.dealId && deal.customerId ? (
          <ThreadPanel key={current.jobId} customerId={deal.customerId} dealId={deal.dealId} variant="sheet" prefill={{ customerBody: customerNoticeText(current, brand.shortName || brand.name) }} />
        ) : (
          <p className="rounded-ui border border-surface-line bg-surface-subtle p-3 text-ui-base font-semibold text-ink">No customer thread for this job.</p>
        )}
        {list.length > 1 ? (
          <div className="flex justify-between gap-2">
            <Button variant="secondary" disabled={index === 0} onClick={() => setIndex((i) => i - 1)}>Previous</Button>
            <Button variant="secondary" disabled={index >= list.length - 1} onClick={() => setIndex((i) => i + 1)}>Next customer</Button>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Fleet (read-only): a crew's assigned gear that is Out of service, from the fleet's own status route
// (`/api/equipment/crew-status`, which checks the person again). Day and Week crew headers show the same chip.
// ---------------------------------------------------------------------------------------------------------------------

export function useFleetDown(fleetOn: boolean, day: string): Record<string, string[]> {
  const [down, setDown] = React.useState<Record<string, string[]>>({})
  React.useEffect(() => {
    if (!fleetOn) return
    let alive = true
    void fetch(`/api/equipment/crew-status?day=${day}`, { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { down?: Record<string, string[]> } | null) => alive && setDown(d?.down ?? {}))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [day, fleetOn])
  return down
}

export function FleetDownChip({ names }: { names?: string[] }) {
  if (!names?.length) return null
  return (
    <a href="/equipment?show=needs" title={`Out of service: ${names.join(', ')}`} className="min-w-0 max-w-full self-start rounded-ui border border-red-800 bg-white px-2 py-0.5 text-ui-sm font-semibold text-red-800 [overflow-wrap:anywhere]" data-testid="dispatch-fleet-down">
      {`Out of service: ${names.join(', ')}`}
    </a>
  )
}
