'use client'

import { nameWithServices } from '@/lib/service-packages'
import * as React from 'react'
import { useSearchParams } from 'next/navigation'

import { replaceAddress } from '@/components/ui/side-panel'
import { comingWeekStart, isWeeksLastDay, linkNamesItsPlace, weekSearch, ymdParam } from '@/lib/schedule-opening'
import Link from 'next/link'

import { Badge, Button, Card, CardContent, Dialog, DialogContent, DialogFooter, Field, Input, Select, Textarea, toast } from '@/components/ui'
import { buttonVariants } from '@/components/ui/button'
import { formatDateWeekday } from '@/lib/format'
import { lotHeading, lotLabel } from '@/lib/properties'
import { RESULT_TONE_CLASS, SERVICE_STEP, SKIP_REASONS, SKIP_REASON_LABELS, VISIT_STATUS_LABELS, addDaysYmd, type SkipReason, type VisitStatus } from '@/lib/service-plans'
import type { ShiftPreview, VisitView } from '@/lib/service-plans-db'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import OneOffVisit from '@/components/service-plans/OneOffVisit'
import { uploadVisitPhotos } from '@/lib/visit-photo-upload'
import VisitIncentiveMarks from '@/components/service-plans/VisitIncentiveMarks'
import { CallButton } from '@/components/PhoneLink'
import CrewDayNote from '@/components/service-plans/CrewDayNote'
import VisitMachines from '@/components/service-plans/VisitMachines'
import VisitTime from '@/components/service-plans/VisitTime'
import { EmergencyBadge } from '@/components/schedule/EmergencyBadge'
import { visitWindowLabel } from '@/lib/visit-window'
import { checklistSummary } from '@/lib/visit-checklist'
import MoveHistory from '@/components/schedule/MoveHistory'
import RemindButton from '@/components/reminders/RemindButton'
import RollButton from '@/components/schedule/RollButton'
import { MoveSheet, loadSchedule, useScheduleMoves, type ScheduleData } from '@/components/schedule/schedule-kit'
import { DEFAULT_CREW_DAY_HOURS } from '@/lib/crew-day'
import { cardsByDay, weekStartOf } from '@/lib/dispatch-week'
import type { DispatchCard } from '@/lib/dispatch'
import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { RangeLabel, ScheduleToolbar, usePhoneDay } from '@/components/schedule/ScheduleToolbar'
import { EMPTY_FILTERS, filterOptions, filterWork, tradeColor, workStatuses, type ScheduleFilters } from '@/lib/schedule-filters'
import type { OrgTradeOption } from '@/lib/org-trades'
import { useLeaveWarning } from '@/hooks/useLeaveWarning'
import { MoreMenu } from '@/components/ui/more-menu'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { StatTiles } from '@/components/ui/stat-tiles'
import { inFocusList, visitTiles, type VisitFocus, type VisitStats, visitFocusFromParam, visitsOpenFrom } from '@/lib/visit-tiles'

type Crew = { id: string; name: string; hasPhoneLink: boolean; phone: string | null }
type Load = { today: string; from: string; to: string; visits: VisitView[]; total: number; hasMore: boolean; canEdit: boolean; /** Emergency can be set (migration 202612220210 applied); windows always. */ emergencyReady?: boolean; crews: Crew[]; orgTrades?: OrgTradeOption[]; incentiveMarks?: Record<string, { review: boolean; callback: boolean }> }
type Sheet =
  | { kind: 'done'; visit: VisitView; result: string | null; notes: string; /** Unassigned visit: who did it (a door soft wash must have one). */ crewId?: string }
  | { kind: 'skip'; visit: VisitView; reason: SkipReason | ''; notes: string }
  | { kind: 'move'; visit: VisitView; date: string }
  | { kind: 'shift'; from: string; to: string; move: 'next' | 'after' | 'pick'; date: string; crew: string; preview: ShiftPreview | null }
  | { kind: 'links'; made: Record<string, string> }
  | { kind: 'photos'; visit: VisitView; photos: Array<{ id: string; filename: string; created_at: string }> | null }

const STATUS_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'info'> = { scheduled: 'info', completed: 'success', skipped: 'warning', cancelled: 'neutral' }

/** Days between two calendar days (b − a). */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000)
}

function shiftDays(sh: Extract<Sheet, { kind: 'shift' }>): number {
  return sh.move === 'next' ? 1 : sh.move === 'after' ? 2 : sh.date ? daysBetween(sh.from, sh.date) : 0
}

function smsHref(phone: string | null, body: string): string {
  const to = (phone ?? '').replace(/[^\d+]/g, '')
  // iOS and Android both read "?&body=" / "?body="; "&" keeps iOS happy when there is a number.
  return `sms:${to}${to ? '?&' : '?'}body=${encodeURIComponent(body)}`
}

function mapHref(v: Pick<VisitView, 'lat' | 'lng' | 'address'>): string {
  const q = v.lat != null && v.lng != null ? `${v.lat},${v.lng}` : v.address ?? ''
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`
}

/**
 * Jobs → Schedule → Visits: every service-plan visit for a week, by day, in each crew's stop order. Mark done (an
 * inspection needs green / yellow / red), skip with a reason, move one visit, change its crew, or move a whole day (or
 * days) at once — the rain / hurricane button. Crew phone links are made here too. Data: /api/ops/visits.
 */
/** `current` = the week on screen holds today; another week is never called "this week" or "so far". */
const focusLabels = (visits: string, current: boolean): Record<VisitFocus, string> => ({ week: `${visits} ${current ? 'this' : 'that'} week`, done: current ? 'Done so far' : 'Done', skipped: current ? 'Skipped so far' : 'Skipped', nocrew: 'No crew yet' })

/**
 * `initialFrom`: the first day of the week to open (the page gives the company's week start, as Week uses). `initialFocus`: a
 * ticker tile's list (?focus=). `linked`: a link named the week or the list, so remembered filters are not applied over it.
 */
export default function VisitsBoard({ initialFrom = null, initialFocus = null, linked = false, weekStartDay, dayHours = DEFAULT_CREW_DAY_HOURS, today: companyToday, lateRolls = false }: { lateRolls?: boolean; initialFrom?: string | null; initialFocus?: VisitFocus | null; linked?: boolean; /** The company's week start: "Today" returns to that week. */ weekStartDay?: number; /** The company's crew day, for the Move sheet's room. */ dayHours?: number; /** The company's day: given, the board may open on the coming week as Week does. */ today?: string } = {}) {
  // Company words (lawn: "Service visit" / "Service"; everyone else: "Visit" / "Visits").
  const { visit: visitWord, visits: visitsWord } = useOrgProfile().terms
  // The address outlives the server's props (Back re-shows them as first sent), so a week named there wins.
  const params = useSearchParams()
  const [from, setFrom] = React.useState<string | null>(() => {
    if (!companyToday || weekStartDay === undefined) return initialFrom
    const named = ymdParam(params?.get('week')) ?? ymdParam(params?.get('from')) ?? ymdParam(params?.get('day'))
    // Nothing named is the current week, whatever the server's props said when this address was another one.
    return named ? visitsOpenFrom(named, visitFocusFromParam(params?.get('focus')), companyToday, weekStartDay) : weekStartOf(companyToday, weekStartDay)
  })
  const [focus, setFocus] = React.useState<VisitFocus | null>(initialFocus)
  // Only on opening, by Week's rule and with Week's read (lib/schedule-opening.ts), so the two agree on the week's last day.
  const opening = React.useRef(Boolean(companyToday && weekStartDay !== undefined && !linked && !linkNamesItsPlace(params) && isWeeksLastDay(companyToday, weekStartDay)))
  const fromRef = React.useRef(from)
  fromRef.current = from
  /** A week picked by hand is written to the address, so reload and Back come back to it. */
  const goTo = React.useCallback((next: string) => {
    opening.current = false
    setFrom(next)
    if (!companyToday || weekStartDay === undefined) return
    const q = weekSearch(window.location.search, next, companyToday, weekStartDay)
    replaceAddress(q ? `${window.location.pathname}?${q}` : window.location.pathname)
  }, [companyToday, weekStartDay])
  const [crew, setCrew] = React.useState('')
  const [filters, setFilters] = React.useState<ScheduleFilters>(EMPTY_FILTERS)
  const [data, setData] = React.useState<Load | null>(null)
  const dataRef = React.useRef<Load | null>(null)
  dataRef.current = data
  // The ticker: the week on screen, counted on the server over the very rows this board lists (stats null = could not load:
  // dashes). Read again when the list is (another week, or after a save), so the numbers never describe a week that is not shown.
  const [ticker, setTicker] = React.useState<{ from: string; stats: VisitStats | null } | null>(null)
  React.useEffect(() => {
    if (!data) return
    let live = true
    const show = (stats: VisitStats | null) => { if (live) setTicker({ from: data.from, stats }) }
    fetch(`/api/ops/visits/stats?from=${data.from}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => show(j?.stats ?? null))
      .catch(() => show(null))
    return () => { live = false }
  }, [data])
  const [failed, setFailed] = React.useState(false)
  const [sheet, setSheet] = React.useState<Sheet | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [open, setOpen] = React.useState<Set<string>>(new Set())
  // A Needs you row named its visit (?at=visit:<id>): it starts open.
  React.useEffect(() => {
    const named = (new URLSearchParams(window.location.search).get('at') ?? '').split(' ').filter((s) => s.startsWith('visit:')).map((s) => s.slice('visit:'.length))
    if (named.length) setOpen((o) => new Set([...Array.from(o), ...named]))
  }, [])
  // "+ Task" on a visit: one task sheet, mounted for the customer whose button was tapped.
  const tasksOn = useOrgFeatures().reminders
  const [taskFor, setTaskFor] = React.useState<string | null>(null)
  // Stop order being arranged for one crew's day ("day|crewId" → visit ids, top to bottom) and the last miles note per crew day.
  const [arranged, setArranged] = React.useState<Record<string, string[]>>({})
  const [routeNote, setRouteNote] = React.useState<Record<string, string>>({})
  const dragId = React.useRef<string | null>(null)
  // A phone opens on the day a link names, else on today (a tile's list shows from the top).
  const linkDay = ymdParam(params?.get('day'))
  const showDay = usePhoneDay(data ? linkDay ?? data.today : null, linked && !linkDay)
  // A day link tapped while the board is already up: its week and day, with nothing filtered that could hide what it points at.
  const seenDay = React.useRef(linkDay)
  React.useEffect(() => {
    if (linkDay === seenDay.current) return
    seenDay.current = linkDay
    if (!linkDay || weekStartDay === undefined) return
    opening.current = false
    setCrew('')
    setFilters(EMPTY_FILTERS)
    setFocus(null)
    setFrom(weekStartOf(linkDay, weekStartDay))
    showDay(linkDay)
  }, [linkDay, weekStartDay, showDay])
  useLeaveWarning(Object.keys(arranged).length > 0)
  // "Reorder · <crew>" tapped on a day: once that crew's list is in, bring the day to the top so the first arrows are on screen.
  const reorderDay = React.useRef<string | null>(null)
  // The two sheets behind "+ Add visit": their own buttons are hidden, the menu opens them.
  const startOneOff = React.useRef<(() => void) | null>(null)
  const startNewCustomer = React.useRef<(() => void) | null>(null)
  // The label of the new-customer start (lawn: 'New customer'), or null while it is not offered; the menu lists it only then.
  const [newCustomerLabel, setNewCustomerLabel] = React.useState<string | null>(null)
  const toggle = (id: string) => setOpen((o) => {
    const n = new Set(o)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })

  const load = React.useCallback(async (more = false) => {
    if (opening.current && from && companyToday && weekStartDay !== undefined) {
      const week = await loadSchedule(from, addDaysYmd(from, 6), true, { readOnly: true }).catch(() => null)
      // Someone changed the week while this was read: theirs stands.
      if (fromRef.current !== from || !opening.current) return
      opening.current = false
      const next = week && from === weekStartOf(companyToday, weekStartDay) ? comingWeekStart(companyToday, weekStartDay, week, dayHours) : null
      // The page's own choice is not written down: tomorrow it chooses again.
      if (next) return setFrom(next)
    }
    const q = new URLSearchParams()
    if (from) {
      q.set('from', from)
      q.set('to', addDaysYmd(from, 6))
    }
    if (crew) q.set('crew', crew)
    if (more && dataRef.current) q.set('offset', String(dataRef.current.visits.length))
    const res = await fetch(`/api/ops/visits?${q}`, { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return setFailed(true)
    setFailed(false)
    const next = (await res.json()) as Load
    // "Load more" appends the next page; anything else (refresh after a save, filters) starts over.
    setData((prev) => (more && prev ? { ...next, visits: [...prev.visits, ...next.visits.filter((v) => !prev.visits.some((p) => p.id === v.id))] } : next))
  }, [from, crew, companyToday, weekStartDay, dayHours])
  React.useEffect(() => {
    void load()
  }, [load])
  // "Move": Week's day and crew sheet, with two weeks of jobs and visits read so each crew's room is true. A visit the sheet
  // cannot take (a person's own, one far off, or a failed read) gets the plain date box, as before.
  const [mover, setMover] = React.useState<{ key: string | null; data: ScheduleData; days: string[]; cards: Map<string, DispatchCard[]> } | null>(null)
  const moves = useScheduleMoves({ crews: mover?.data.crews ?? [], canEdit: data?.canEdit === true, onChanged: () => load(), trades: mover?.data.trades, holidays: mover?.data.holidays })
  const moverCard = mover?.key ? Array.from(mover.cards.values()).flat().find((c) => c.key === mover.key) ?? null : null
  async function startMove(v: VisitView) {
    const today = dataRef.current?.today ?? v.scheduledDate
    const start = v.scheduledDate < today ? v.scheduledDate : today
    const twoWeeks = addDaysYmd(today, 13)
    const end = v.scheduledDate > twoWeeks ? v.scheduledDate : twoWeeks
    setBusy(true)
    const read = end <= addDaysYmd(start, 41) && !(v.userId && !v.subId) ? await loadSchedule(start, end, true, { readOnly: true }).catch(() => null) : null
    setBusy(false)
    const days: string[] = []
    for (let day = start; day <= end; day = addDaysYmd(day, 1)) days.push(day)
    const label = (slug: string) => read?.trades.find((t) => t.slug === slug)?.label ?? slug
    const cards = read ? cardsByDay({ days, today, scheduled: read.scheduled, visits: read.visits, tradeLabel: label, dayHours }) : null
    const card = cards?.get(v.scheduledDate)?.find((c) => c.key === `visit:${v.id}`)
    if (!read || !cards || !card || card.locked) return setSheet({ kind: 'move', visit: v, date: v.scheduledDate })
    setMover({ key: card.key, data: read, days, cards })
  }
  React.useEffect(() => {
    if (!reorderDay.current) return
    document.querySelector(`[data-day="${reorderDay.current}"]`)?.scrollIntoView?.({ block: 'start' })
    reorderDay.current = null
  }, [data])

  async function post(url: string, body: unknown, done: string): Promise<boolean> {
    setBusy(true)
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; moved?: number; path?: string }
    setBusy(false)
    if (!res || !res.ok) {
      toast.error(out.error || 'Could not save')
      return false
    }
    toast.success(out.moved !== undefined ? `${out.moved} visit${out.moved === 1 ? '' : 's'} moved` : done)
    await load()
    return true
  }

  /** "Best order" (action best) or "Save order" (action set) for one crew's day — POST /api/ops/visits/order. */
  async function runRoute(day: string, crewId: string, action: 'best' | 'set', order?: string[]) {
    setBusy(true)
    const res = await fetch('/api/ops/visits/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ crew: crewId, day, action, order }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; beforeMiles?: number; afterMiles?: number; startKnown?: boolean; withoutLocation?: number }
    setBusy(false)
    if (!res || !res.ok) return toast.error(out.error || 'Could not save the order')
    const mi = (n?: number) => `${(n ?? 0).toFixed(1)} mi`
    const text = `${action === 'best' ? 'Best order saved' : 'Order saved'}: about ${mi(out.afterMiles)} (was ${mi(out.beforeMiles)}), straight-line ${out.startKnown ? 'from the office' : 'from the first stop'}.${out.withoutLocation ? ` ${out.withoutLocation} stop${out.withoutLocation === 1 ? ' has' : 's have'} no map location and stay${out.withoutLocation === 1 ? 's' : ''} last.` : ''}`
    setRouteNote((n) => ({ ...n, [`${day}|${crewId}`]: text }))
    setArranged((a) => {
      const { [`${day}|${crewId}`]: _gone, ...rest } = a
      return rest
    })
    toast.success(action === 'best' ? 'Best order saved' : 'Order saved')
    await load()
  }

  function arrange(key: string, ids: string[], from: number, to: number) {
    if (to < 0 || to >= ids.length || from === to) return
    const next = [...ids]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setArranged((a) => ({ ...a, [key]: next }))
  }

  async function previewShift(body: { from: string; to: string; days: number; subId: string }, sheet: Extract<Sheet, { kind: 'shift' }>) {
    setBusy(true)
    const res = await fetch('/api/ops/visits/shift', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, preview: true }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; preview?: ShiftPreview }
    setBusy(false)
    if (!res || !res.ok || !out.preview) return toast.error(out.error || 'Could not check those visits')
    const preview = out.preview
    setSheet((cur) => (cur && cur.kind === 'shift' && cur.from === sheet.from && cur.to === sheet.to && cur.move === sheet.move && cur.date === sheet.date && cur.crew === sheet.crew ? { ...cur, preview } : cur))
  }

  async function makeLink(c: Crew) {
    setBusy(true)
    const res = await fetch(`/api/ops/subs/${c.id}/crew-day-link`, { method: 'POST' }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; path?: string }
    setBusy(false)
    if (!res || !res.ok || !out.path) return toast.error(out.error || 'Could not make the link')
    const url = `${window.location.origin}${out.path}`
    setSheet((s) => (s && s.kind === 'links' ? { ...s, made: { ...s.made, [c.id]: url } } : s))
    await load()
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copied')
    } catch {
      toast.error('Couldn’t copy — press and hold the link to copy it')
    }
  }

  async function onPhotos(id: string, files: File[]) {
    if (files.length === 0) return
    setBusy(true)
    const r = await uploadVisitPhotos(`/api/ops/visits/${id}/photos`, files)
    setBusy(false)
    if (r.uploaded) toast.success(`${r.uploaded} photo${r.uploaded === 1 ? '' : 's'} added`)
    if (r.error) toast.error(r.error)
    await load()
  }

  async function openPhotos(v: VisitView) {
    setSheet({ kind: 'photos', visit: v, photos: null })
    const res = await fetch(`/api/ops/visits/${v.id}/photos`, { cache: 'no-store' }).catch(() => null)
    const out = (res && res.ok ? await res.json().catch(() => ({})) : {}) as { photos?: Array<{ id: string; filename: string; created_at: string }> }
    setSheet((s) => (s && s.kind === 'photos' && s.visit.id === v.id ? { ...s, photos: out.photos ?? [] } : s))
  }

  if (failed || !data) {
    // Nothing to arrange on screen: no order is left behind to ask about.
    if (Object.keys(arranged).length) setArranged({})
    // The toolbar stays put while the week loads (and if it can't): the other views stay one tap away.
    const step = (n: number) => from && goTo(addDaysYmd(from, n))
    return (
      <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3">
        <ScheduleToolbar dates={{ unit: 'week', label: from ? <RangeLabel from={from} to={addDaysYmd(from, 6)} /> : '', onPrev: () => step(-7), onNext: () => step(7), onToday: () => (companyToday && weekStartDay !== undefined ? goTo(weekStartOf(companyToday, weekStartDay)) : setFrom(initialFrom)) }} />
        <p className="text-ui-base text-ink">{failed ? `${visitsWord} couldn’t load. Refresh to try again.` : `Loading ${visitsWord.toLowerCase()}…`}</p>
      </div>
    )
  }
  const d = data
  const days = Array.from({ length: 7 }, (_, i) => addDaysYmd(d.from, i))
  const FOCUS_LABEL = focusLabels(visitsWord, days.includes(d.today))
  // The shared filter bar narrows the visits loaded for this week (crew stays the server-side dropdown: it also drives Print sheet).
  const rows = d.visits.map((v) => ({
    v,
    trade: v.trade || null,
    crewId: v.subId,
    crewName: v.subName,
    techId: v.userId,
    techName: v.userName,
    customerId: v.customerId,
    customerName: v.customerName,
    statuses: workStatuses({ status: v.status, dated: true, rolls: v.rolls }),
    text: [v.planName, v.stepLabel, v.workOrderNumber, v.customerName, v.address, v.community, v.lot, v.subName, v.userName].filter(Boolean).join(' '),
  }))
  const shownVisits = filterWork(rows, filters).map((r) => r.v).filter((v) => inFocusList(v, focus, data.today))
  const orgTrades = d.orgTrades ?? []
  // Gold marks one next action: "Done" on the first stop still to do from today on. Every other "Done" is outlined.
  const nextId = days.filter((day) => day >= d.today).flatMap((day) => shownVisits.filter((v) => v.scheduledDate === day && v.status === 'scheduled'))[0]?.id
  const byDay = new Map(days.map((day) => [day, shownVisits.filter((v) => v.scheduledDate === day)]))
  const crewPicked = crew && crew !== 'mine' && crew !== 'none' ? crew : null
  // Stop order is one crew's day. The stop numbers cover its whole day, so a day with open stops out of sight (a filter, a next
  // page) is not arranged.
  const arranging = (day: string) => {
    const todo = (byDay.get(day) ?? []).filter((v) => v.status === 'scheduled')
    const wholeDay = crewPicked ? d.visits.filter((v) => v.scheduledDate === day && v.subId === crewPicked) : []
    const openStops = wholeDay.filter((v) => v.status === 'scheduled').length
    const allInSight = d.total <= d.visits.length && openStops === todo.length
    const orderKey = crewPicked ? `${day}|${crewPicked}` : null
    return { todo, wholeDay, openStops, allInSight, orderKey, canArrange: d.canEdit && !!orderKey && allInSight && todo.length >= 2 }
  }
  // An order whose day can no longer be arranged (another crew or week, a filter) is dropped: no bar shows it, so nothing may ask about it.
  const live = new Set(days.map(arranging).filter((a) => a.canArrange).map((a) => a.orderKey as string))
  if (Object.keys(arranged).some((k) => !live.has(k))) setArranged((a) => Object.fromEntries(Object.entries(a).filter(([k]) => live.has(k))))

  const rollFor = (v: VisitView) => (
    <RollButton
      compact
      quiet={v.scheduledDate >= d.today}
      onRoll={async (reason) => {
        const res = await fetch(`/api/ops/work-orders/${v.id}/roll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason, from: v.scheduledDate }) }).catch(() => null)
        const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; to?: string }
        if (!res || !res.ok || !out.to) return { ok: false, error: out.error || 'Could not roll' }
        await load()
        return { ok: true, to: out.to }
      }}
    />
  )

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3">
      <ScheduleToolbar
        dates={{ unit: 'week', label: <RangeLabel from={d.from} to={addDaysYmd(d.from, 6)} />, onPrev: () => goTo(addDaysYmd(d.from, -7)), onNext: () => goTo(addDaysYmd(d.from, 7)), onToday: () => { if (weekStartDay === undefined) setFrom(null); else goTo(weekStartOf(d.today, weekStartDay)); showDay(d.today) }, current: days.includes(d.today) }}
        filters={
          <ScheduleFilterBar
            // The crew is read by the server (it also drives Print sheet and the stop order), so it brings its own picker and chip.
            extra={{
              field: (
                <Select aria-label="Crew" className="w-full text-base sm:w-auto" value={crew} onChange={(e) => setCrew(e.target.value)}>
                  <option value="">All crews</option>
                  <option value="mine">My {visitsWord.toLowerCase()}</option>
                  <option value="none">No crew</option>
                  {d.crews.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </Select>
              ),
              chips: crew ? [{ key: 'server-crew', label: crew === 'mine' ? `My ${visitsWord.toLowerCase()}` : crew === 'none' ? 'No crew' : d.crews.find((c) => c.id === crew)?.name ?? 'Crew', remove: () => setCrew('') }] : [],
            }}
            value={filters}
            onChange={setFilters}
            options={filterOptions(rows)}
            trades={orgTrades.map((t) => ({ slug: t.slug, label: t.label, color: tradeColor(t.slug, orgTrades), active: t.active }))}
            total={rows.length}
            shown={shownVisits.length}
            show={{ crew: false }}
            statusChoices={['scheduled', 'rolled', 'done']}
            viewsKey="sched_visits"
            ignoreRemembered={linked || initialFocus !== null}
            searchPlaceholder="Search customer, address, plan, crew"
          />
        }
        actions={
          d.canEdit ? (
            <div className="flex items-center gap-2 max-sm:contents" role="group" aria-label="Visit actions">
              <MoreMenu
                primary
                short="+ Add"
                label={`+ Add ${visitWord.toLowerCase()}`}
                items={[
                  { key: 'one-off', label: `One-off ${visitWord.toLowerCase()}`, onSelect: () => startOneOff.current?.() },
                  ...(newCustomerLabel ? [{ key: 'new-customer', label: newCustomerLabel, onSelect: () => startNewCustomer.current?.() }] : []),
                ]}
              />
              <div data-secondary><MoreMenu
                items={[
                  { key: 'rain', label: 'Rain day — move visits', onSelect: () => setSheet({ kind: 'shift', from: addDaysYmd(d.today, 1), to: addDaysYmd(d.today, 1), move: 'next', date: '', crew: crew && crew !== 'mine' ? crew : 'all', preview: null }) },
                  { key: 'links', label: 'Crew phone links', onSelect: () => setSheet({ kind: 'links', made: {} }) },
                ]}
              /></div>
              <OneOffVisit hideTrigger startRef={startOneOff} onCreated={() => void load()} />
              <NewCustomerPlan hideTrigger startRef={startNewCustomer} onAvailable={setNewCustomerLabel} onCreated={() => void load()} />
            </div>
          ) : null
        }
      />
      {/* The list lines up with the toolbar, edge to edge like every other view. */}
      <div className="flex w-full flex-col gap-3">
      <section aria-label="Visits at a glance">
        {/* Phone: one row that swipes, so the first visit starts near the top. */}
        <StatTiles compact tiles={visitTiles(ticker?.from === d.from ? ticker.stats : null, { weekStart: d.from, today: d.today }, { loading: ticker?.from !== d.from })} className={`max-sm:relative max-sm:-mx-4 max-sm:flex max-sm:overflow-x-auto max-sm:px-4 max-sm:[&>*]:w-40 max-sm:[&>*]:shrink-0 ${ticker?.from === d.from ? '' : 'opacity-60'}`} />
      </section>
      {focus ? (
        <p className="flex flex-wrap items-center gap-2 text-ui-base font-semibold text-ink">
          Showing: {FOCUS_LABEL[focus]}
          <Button size="sm" variant="secondary" onClick={() => {
            setFocus(null)
            // A tile can open mid-week (its own seven days); the whole list goes back to the company's week.
            if (weekStartDay !== undefined && weekStartOf(d.from, weekStartDay) !== d.from) setFrom(weekStartOf(d.today, weekStartDay))
          }}>Show all {visitsWord.toLowerCase()}</Button>
        </p>
      ) : null}

      {d.total > d.visits.length ? (
        <p className="text-ui-base font-semibold text-ink">
          Showing {d.visits.length} of {d.total} visits this week.{' '}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void load(true)}>Load more</Button>
        </p>
      ) : null}
      {days.map((day) => {
        const list = byDay.get(day) ?? []
        // Stop order: one crew's day. With a crew picked the list can be arranged (drag, or the up / down buttons); with all crews the
        // heading offers "Best order" for each crew that has two or more stops left.
        const { todo, wholeDay, openStops, allInSight, orderKey, canArrange } = arranging(day)
        const mine = orderKey && canArrange ? arranged[orderKey] : undefined
        const todoOrdered = mine ? [...todo].sort((a, b) => mine.indexOf(a.id) - mine.indexOf(b.id)) : todo
        let nextTodo = 0
        const shown = orderKey ? list.map((v) => (v.status === 'scheduled' ? todoOrdered[nextTodo++] : v)) : list
        // While arranging, the numbers are the ones Save will write: finished stops first, then this order.
        const unsavedNumber = (v: VisitView) => (mine && v.status === 'scheduled' ? wholeDay.length - openStops + todoOrdered.findIndex((t) => t.id === v.id) + 1 : null)
        const crewsWithStops = crewPicked
          ? todo.length >= 2 ? [crewPicked] : []
          : Array.from(new Set(todo.map((v) => v.subId).filter((x): x is string => !!x))).filter((id) => todo.filter((v) => v.subId === id).length >= 2)
        const crewName = (id: string) => d.crews.find((c) => c.id === id)?.name ?? 'Crew'
        const bestOrderFor = (id: string) => void runRoute(day, id, 'best')
        const reorderFor = (id: string) => { reorderDay.current = day; setCrew(id) }
        // With all crews on screen, a day gone by has no route left to drive, so no shortcut is offered on it.
        const stopCrews = d.canEdit && (crewPicked || day >= d.today) ? crewsWithStops : []
        // An empty day is one line (a picked crew keeps its note for the day).
        if (!list.length && !(crewPicked && d.canEdit))
          return (
            <section key={day} aria-label={formatDateWeekday(day)} data-day={day} data-phone-day={day} className="scroll-mt-16">
              <h2 className="text-ui-base font-semibold text-ink">
                {formatDateWeekday(day)}
                {day === d.today ? ' · Today' : ''} <span className="font-normal">· No {visitsWord.toLowerCase()}</span>
              </h2>
            </section>
          )
        return (
          <section key={day} aria-label={formatDateWeekday(day)} data-day={day} data-phone-day={day} className="scroll-mt-16">
            <h2 className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-lg font-semibold text-ink">
              <span>
                {formatDateWeekday(day)}
                {day === d.today ? ' · Today' : ''} <span className="text-ui-base font-normal">({list.length})</span>
              </span>
              {/* The same paper a crew prints from its phone link: one crew, one day (pick a crew in Filters first). */}
              {crewPicked && list.some((v) => v.status === 'scheduled') ? (
                <a href={`/api/ops/visits/sheet?crew=${encodeURIComponent(crewPicked)}&day=${day}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center text-ui-base font-semibold text-brand-800 underline">
                  Print sheet
                </a>
              ) : null}
              {crewPicked && d.canEdit ? <CrewDayNote crewId={crewPicked} day={day} crewName={d.crews.find((c) => c.id === crewPicked)?.name ?? 'the crew'} /> : null}
              {/* A phone keeps the stop-order buttons to one line that swipes, so they never push the stops off the screen. */}
              <span className={`flex flex-wrap items-center gap-2 max-sm:w-full ${stopCrews.length ? '' : 'hidden'}`}>
                {stopCrews.length > 1 ? (
                  // Several crews: one button, not a pair per crew.
                  <MoreMenu
                    label="Stop order"
                    items={stopCrews.flatMap((id) => [
                      { key: `best-${id}`, label: `Best order · ${crewName(id)}`, onSelect: () => bestOrderFor(id), disabled: busy },
                      { key: `reorder-${id}`, label: `Reorder · ${crewName(id)}`, onSelect: () => reorderFor(id) },
                    ])}
                  />
                ) : (
                  stopCrews.map((id) => (
                    <React.Fragment key={id}>
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => bestOrderFor(id)}>
                        Best order{crewPicked ? '' : ` · ${crewName(id)}`}
                      </Button>
                      {/* Arranging is one crew's day: one tap picks that crew (the same filter as in Filters; its chip takes it off). */}
                      {crewPicked ? null : (
                        <Button size="sm" variant="secondary" onClick={() => reorderFor(id)}>
                          Reorder · {crewName(id)}
                        </Button>
                      )}
                    </React.Fragment>
                  ))
                )}
              </span>
            </h2>
            {Object.entries(routeNote).filter(([k]) => k.startsWith(`${day}|`) && (!crewPicked || k === orderKey)).map(([k, text]) => (
              <p key={k} role="status" className="mb-2 rounded-ui bg-brand-50 px-3 py-1 text-ui-sm text-brand-900">{text}</p>
            ))}
            {d.canEdit && orderKey && openStops >= 2 && !allInSight ? (
              <p className="mb-2 text-ui-sm font-semibold text-ink">{d.total > d.visits.length ? 'Load all visits to change the stop order.' : 'Some stops are hidden by a filter. Show them all to change the order.'}</p>
            ) : null}
            {list.length === 0 ? (
              <p className="text-ui-base text-ink">No visits.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {shown.map((v) => (
                  <li
                    key={v.id}
                    data-fix={`visit:${v.id} crew-visits:${v.subId ?? (v.userId ? `u:${v.userId}` : 'none')}`}
                    draggable={canArrange && v.status === 'scheduled' ? true : undefined}
                    onDragStart={() => { dragId.current = v.id }}
                    onDragOver={(e) => { if (canArrange && dragId.current) e.preventDefault() }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const from = todoOrdered.findIndex((t) => t.id === dragId.current)
                      const to = todoOrdered.findIndex((t) => t.id === v.id)
                      dragId.current = null
                      if (canArrange && orderKey && from >= 0 && to >= 0) arrange(orderKey, todoOrdered.map((t) => t.id), from, to)
                    }}
                  >
                    <Card>
                      <CardContent className="flex flex-col gap-1 px-3 py-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-3">
                        <div className="flex min-w-0 flex-col gap-1 lg:flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {(() => {
                            // A builder's lot leads with its number; the development and builder sit under it.
                            const lot = lotHeading(v)
                            const who = v.customerId ? (
                              <Link href={`/c/${v.customerId}`} className="-my-2.5 inline-flex min-h-tap min-w-tap items-center align-middle underline">{v.customerName ?? 'Customer'}</Link>
                            ) : (
                              v.customerName ?? ''
                            )
                            return (
                              <div className="min-w-0">
                                <p className="text-ui-base font-semibold text-ink [overflow-wrap:break-word]">
                                  {unsavedNumber(v) !== null ? <span className="sched-num rounded-ui bg-amber-100 px-1 text-amber-900">{unsavedNumber(v)}.</span> : v.routePosition ? `${v.routePosition}.` : ''}{' '}
                                  {lot ? <span data-lot>{lot.lead}</span> : who}
                                </p>
                                {lot ? <p className="text-ui-sm text-ink [overflow-wrap:anywhere]">{lot.under}{lot.under && v.customerName ? ' · ' : ''}{who}</p> : null}
                              </div>
                            )
                          })()}
                          {v.status === 'scheduled' ? null : <Badge tone={STATUS_TONE[v.status] ?? 'neutral'}>{VISIT_STATUS_LABELS[v.status as VisitStatus] ?? v.status}</Badge>}
                          {v.emergency ? <EmergencyBadge /> : null}
                          {visitWindowLabel(v) ? <Badge tone="info">Arrive {visitWindowLabel(v)}</Badge> : null}
                          {v.result ? <span className={`rounded-full px-2.5 py-0.5 text-ui-sm font-semibold ${RESULT_TONE_CLASS[v.result.tone]}`}>{v.result.label}</span> : null}
                          {v.moved ? <Badge tone="warning">Moved from {formatDateWeekday(v.plannedDate)}</Badge> : null}
                          <MoveHistory workOrderId={v.id} rolls={v.rolls} late={lateRolls} />
                          {canArrange && orderKey && v.status === 'scheduled' ? (
                            <span className="ml-auto flex items-center gap-1">
                              <span aria-hidden="true" className="hidden cursor-grab select-none px-1 text-ui-lg text-ink sm:inline" title="Drag to change the order">⋮⋮</span>
                              <Button size="sm" variant="secondary" className="min-w-tap" aria-label={`Move ${lotLabel(v.community ? v : null) ?? v.customerName ?? 'this stop'} up`} disabled={busy || todoOrdered[0]?.id === v.id} onClick={() => { const i = todoOrdered.findIndex((t) => t.id === v.id); arrange(orderKey, todoOrdered.map((t) => t.id), i, i - 1) }}>▲</Button>
                              <Button size="sm" variant="secondary" className="min-w-tap" aria-label={`Move ${lotLabel(v.community ? v : null) ?? v.customerName ?? 'this stop'} down`} disabled={busy || todoOrdered[todoOrdered.length - 1]?.id === v.id} onClick={() => { const i = todoOrdered.findIndex((t) => t.id === v.id); arrange(orderKey, todoOrdered.map((t) => t.id), i, i + 1) }}>▼</Button>
                            </span>
                          ) : null}
                        </div>
                        <p className="break-words text-ui-sm text-ink">
                          {[v.step !== SERVICE_STEP ? `${v.stepLabel ?? 'Follow-on'} — ${v.planName}` : nameWithServices(v.planName, v.services), v.address, v.subName ?? v.userName ?? 'No crew'].filter(Boolean).join(' · ')}
                          {v.skipReason ? ` · ${SKIP_REASON_LABELS[v.skipReason as SkipReason] ?? v.skipReason}` : ''}
                          {v.photoCount ? ` · ${v.photoCount} photo${v.photoCount === 1 ? '' : 's'}` : ''}
                        </p>
                        {v.accessNotes && v.status === 'scheduled' ? <p className="whitespace-pre-wrap break-words rounded-ui bg-brand-50 px-3 py-1 text-ui-sm text-brand-900"><span className="font-semibold">Access: </span>{v.accessNotes}</p> : null}
                        {v.notes ? <p className="break-words text-ui-sm text-ink">Note: {v.notes}</p> : null}
                        {(v.checklist ?? []).length > 0 && (v.status !== 'scheduled' || (v.checklist ?? []).some((c) => c.done)) ? (
                          <p className="break-words text-ui-sm text-ink">
                            <span className="font-semibold">{v.status === 'scheduled' ? 'Checked so far: ' : 'Services: '}</span>
                            {checklistSummary(v.checklist ?? [])}
                          </p>
                        ) : null}
                        </div>
                        {d.canEdit || v.customerPhone || v.address || v.lat != null ? (
                          <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
                            {/* Call and Map first, so the row a thumb lands on has everything for this stop. */}
                            <CallButton value={v.customerPhone} name={v.customerName} />
                            {v.address || v.lat != null ? (
                              <a href={mapHref(v)} target="_blank" rel="noopener noreferrer" aria-label={`Map of ${v.address ?? v.customerName ?? 'this stop'}`} className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'min-w-tap' })}>Map</a>
                            ) : null}
                            {!d.canEdit ? null : <>
                            {v.status === 'scheduled' ? (
                              // Due today (or overdue): one Done. Everything else is under More; overdue keeps its roll in sight.
                              <>
                                {v.scheduledDate <= d.today ? <Button size="sm" variant={v.id === nextId ? 'primary' : 'secondary'} onClick={() => setSheet({ kind: 'done', visit: v, result: null, notes: '' })}>Done</Button> : null}
                                {v.scheduledDate < d.today ? rollFor(v) : null}
                                {/* Rain days are moved from a phone: a visit still to come keeps Move in sight there. */}
                                {v.scheduledDate > d.today ? <Button size="sm" variant="secondary" className="sm:hidden" disabled={busy} onClick={() => void startMove(v)}>Move</Button> : null}
                              </>
                            ) : v.status !== 'cancelled' ? (
                              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void post(`/api/ops/visits/${v.id}`, { action: 'reopen' }, 'Visit reopened')}>Reopen</Button>
                            ) : null}
                            <Button size="sm" variant="ghost" className="underline" aria-expanded={open.has(v.id)} onClick={() => toggle(v.id)}>
                              {open.has(v.id) ? 'Less' : 'More'}
                            </Button>
                            </>}
                          </div>
                        ) : null}
                        {d.canEdit && open.has(v.id) ? (
                          <div className="flex flex-col gap-2 border-t border-surface-line pt-2 lg:basis-full">
                            {v.status === 'scheduled' ? (
                              <div className="flex flex-wrap gap-2">
                                {v.scheduledDate > d.today ? <Button size="sm" variant="secondary" onClick={() => setSheet({ kind: 'done', visit: v, result: null, notes: '' })}>Done</Button> : null}
                                <Button size="sm" variant="secondary" onClick={() => setSheet({ kind: 'skip', visit: v, reason: '', notes: '' })}>Skip</Button>
                                <Button size="sm" variant="secondary" className={v.scheduledDate > d.today ? 'max-sm:hidden' : undefined} disabled={busy} onClick={() => void startMove(v)}>Move</Button>
                                {v.scheduledDate >= d.today ? rollFor(v) : null}
                              </div>
                            ) : null}
                            {v.status === 'scheduled' && v.step === SERVICE_STEP ? (
                              <Select aria-label="Crew for this visit" className="min-h-tap text-base" value={v.subId ?? ''} disabled={busy} onChange={(e) => void post(`/api/ops/visits/${v.id}`, { action: 'assign', subId: e.target.value || null }, 'Crew changed')}>
                                <option value="">No crew</option>
                                {d.crews.map((c) => (
                                  <option key={c.id} value={c.id}>{c.name}</option>
                                ))}
                              </Select>
                            ) : null}
                            {v.status === 'scheduled' ? <VisitTime visitId={v.id} initial={v} emergencyReady={d.emergencyReady === true} onSaved={() => void load()} /> : null}
                            {v.status === 'scheduled' && v.step === SERVICE_STEP ? <VisitMachines visitId={v.id} onSaved={() => void load()} /> : null}
                            {d.incentiveMarks && v.status === 'completed' ? (
                              <VisitIncentiveMarks workOrderId={v.id} initial={d.incentiveMarks[v.id] ?? { review: false, callback: false }} onChanged={() => void load()} />
                            ) : null}
                            {tasksOn && v.customerId ? (
                              <Button size="sm" variant="secondary" className="self-start" onClick={() => setTaskFor(v.customerId)}>+ Task</Button>
                            ) : null}
                            <FileDropZone compact accept="image/*" disabled={busy} label="Add photos (drop or tap)" onFiles={(files) => void onPhotos(v.id, files)} />
                            {v.photoCount ? (
                              <Button size="sm" variant="ghost" className="self-start underline" onClick={() => void openPhotos(v)}>
                                See photos ({v.photoCount})
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
            {/* Stays in reach above the phone's bottom bar while the day is being arranged. */}
            {orderKey && mine ? (
              <div className="sticky bottom-[calc(57px+env(safe-area-inset-bottom))] z-20 mt-2 flex flex-wrap items-center gap-2 rounded-ui border border-amber-500 bg-amber-50 p-2 shadow-card md:bottom-2">
                <p role="status" className="min-w-0 flex-1 text-ui-sm font-semibold text-amber-900">Order not saved</p>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => setArranged(({ [orderKey]: _gone, ...rest }) => rest)}>Cancel</Button>
                <Button size="sm" disabled={busy} onClick={() => void runRoute(day, crewPicked as string, 'set', todoOrdered.map((v) => v.id))}>Save order</Button>
              </div>
            ) : null}
          </section>
        )
      })}

      </div>

      {mover ? (
        <MoveSheet
          visitsOn
          anyDay
          card={moverCard}
          fromDay={moverCard?.start ?? null}
          crews={mover.data.crews}
          days={mover.days}
          today={d.today}
          dayHours={dayHours}
          cellCardsOn={(day, crewId) => (mover.cards.get(day) ?? []).filter((c) => c.column === crewId)}
          holidays={mover.data.holidays}
          trades={mover.data.trades}
          onMove={(item) => {
            setMover({ ...mover, key: null })
            void moves.move([item])
          }}
          onClose={() => setMover({ ...mover, key: null })}
        />
      ) : null}

      {taskFor ? <RemindButton key={taskFor} target={{ customerId: taskFor }} autoOpen onClose={() => setTaskFor(null)} /> : null}

      {sheet?.kind === 'photos' ? (
        <Dialog open onOpenChange={(o) => !o && setSheet(null)}>
          <DialogContent title={`Photos — ${sheet.visit.planName}`}>
            {sheet.photos === null ? (
              <p className="text-ui-base text-ink">Loading…</p>
            ) : sheet.photos.length === 0 ? (
              <p className="text-ui-base text-ink">No photos.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {sheet.photos.map((ph, i) => (
                  <li key={ph.id}>
                    <a className="inline-flex min-h-tap items-center text-ui-base font-semibold text-brand-800 underline" href={`/api/ops/visits/${sheet.visit.id}/photos/${ph.id}`} target="_blank" rel="noopener noreferrer">
                      Photo {i + 1} — {ph.filename}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <DialogFooter>
              <Button variant="secondary" onClick={() => setSheet(null)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {sheet && sheet.kind !== 'links' && sheet.kind !== 'photos' ? (
        <Dialog open onOpenChange={(o) => !o && !busy && setSheet(null)}>
          <DialogContent
            title={sheet.kind === 'done' ? (sheet.visit.resultOptions.length ? 'How did it go?' : 'Mark done') : sheet.kind === 'skip' ? 'Skip this visit' : sheet.kind === 'move' ? 'Move this visit' : 'Move visits'}
            description={sheet.kind === 'shift' ? 'Every visit still scheduled on those days moves by the same number of days. You see the list before anything moves. Done, skipped and billed visits stay.' : undefined}
          >
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                const close = (ok: boolean) => ok && setSheet(null)
                if (sheet.kind === 'done') void post(`/api/ops/visits/${sheet.visit.id}`, { action: 'done', result: sheet.result ?? undefined, notes: sheet.notes, ...(!sheet.visit.subId && sheet.crewId ? { subId: sheet.crewId } : {}) }, 'Visit done').then(close)
                if (sheet.kind === 'skip' && sheet.reason) void post(`/api/ops/visits/${sheet.visit.id}`, { action: 'skip', reason: sheet.reason, notes: sheet.notes }, 'Visit skipped').then(close)
                if (sheet.kind === 'move') void post(`/api/ops/visits/${sheet.visit.id}`, { action: 'move', date: sheet.date }, 'Visit moved').then(close)
                if (sheet.kind === 'shift') {
                  const body = { from: sheet.from, to: sheet.to, days: shiftDays(sheet), subId: sheet.crew }
                  // Step 1 shows what WOULD move (nothing is written); step 2 moves exactly that many.
                  if (!sheet.preview) void previewShift(body, sheet)
                  else void post('/api/ops/visits/shift', { ...body, expectKey: sheet.preview.selectionKey }, '').then(close)
                }
              }}
            >
              {sheet.kind === 'done' && sheet.visit.resultOptions.length ? (
                <div className="grid grid-cols-1 gap-2">
                  {sheet.visit.resultOptions.map((r) => (
                    <button key={r.key} type="button" aria-pressed={sheet.result === r.key} className={`min-h-tap rounded-ui px-3 text-left text-ui-base font-semibold ${RESULT_TONE_CLASS[r.tone]} ${sheet.result === r.key ? 'ring-4 ring-brand-600' : ''}`} onClick={() => setSheet({ ...sheet, result: r.key })}>
                      {r.label}
                    </button>
                  ))}
                </div>
              ) : null}
              {sheet.kind === 'skip' ? (
                <Field label="Why?">
                  {(a) => (
                    <Select {...a} className="text-base" value={sheet.reason} onChange={(e) => setSheet({ ...sheet, reason: e.target.value as SkipReason })}>
                      <option value="">Pick a reason</option>
                      {SKIP_REASONS.map((r) => (
                        <option key={r} value={r}>{SKIP_REASON_LABELS[r]}</option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : null}
              {sheet.kind === 'done' && !sheet.visit.subId ? (
                <Field label="Who did it?">
                  {(a) => (
                    <Select {...a} className="text-base" value={sheet.crewId ?? ''} onChange={(e) => setSheet({ ...sheet, crewId: e.target.value || undefined })}>
                      <option value="">Pick the crew</option>
                      {d.crews.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : null}
              {sheet.kind === 'done' || sheet.kind === 'skip' ? (
                <Field label={sheet.kind === 'skip' && sheet.reason === 'other' ? 'Note (required)' : 'Note (optional)'}>{(a) => <Textarea {...a} className="text-base" maxLength={2000} value={sheet.notes} onChange={(e) => setSheet({ ...sheet, notes: e.target.value })} />}</Field>
              ) : null}
              {sheet.kind === 'move' ? <Field label="New day">{(a) => <Input {...a} type="date" className="text-base" value={sheet.date} onChange={(e) => setSheet({ ...sheet, date: e.target.value })} />}</Field> : null}
              {sheet.kind === 'shift' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="From">{(a) => <Input {...a} type="date" className="text-base" value={sheet.from} onChange={(e) => setSheet({ ...sheet, from: e.target.value, to: sheet.to < e.target.value ? e.target.value : sheet.to, preview: null })} />}</Field>
                    <Field label="Through">{(a) => <Input {...a} type="date" className="text-base" value={sheet.to} min={sheet.from} onChange={(e) => setSheet({ ...sheet, to: e.target.value, preview: null })} />}</Field>
                  </div>
                  <fieldset className="flex flex-col gap-2">
                    <legend className="mb-1 text-ui-sm font-semibold text-ink">Move them to</legend>
                    <div className="grid grid-cols-3 gap-2">
                      {([['next', 'Next day'], ['after', 'Day after'], ['pick', 'Pick a day']] as const).map(([k, label]) => (
                        <button key={k} type="button" aria-pressed={sheet.move === k} className={`min-h-tap rounded-ui border-2 px-2 text-ui-base font-semibold ${sheet.move === k ? 'border-ink bg-ink text-white' : 'border-surface-line bg-surface text-ink'}`} onClick={() => setSheet({ ...sheet, move: k, preview: null })}>
                          {label}
                        </button>
                      ))}
                    </div>
                    {sheet.move === 'pick' ? <Field label="New day for the first one">{(a) => <Input {...a} type="date" className="text-base" value={sheet.date} onChange={(e) => setSheet({ ...sheet, date: e.target.value, preview: null })} />}</Field> : null}
                    <p className="text-ui-sm text-ink">
                      {shiftDays(sheet) ? `Every visit moves ${Math.abs(shiftDays(sheet))} day${Math.abs(shiftDays(sheet)) === 1 ? '' : 's'} ${shiftDays(sheet) > 0 ? 'later' : 'earlier'}.` : 'Pick the new day.'}
                    </p>
                  </fieldset>
                  <Field label="Which crew">
                    {(a) => (
                      <Select {...a} className="text-base" value={sheet.crew} onChange={(e) => setSheet({ ...sheet, crew: e.target.value, preview: null })}>
                        <option value="all">All crews</option>
                        <option value="none">No crew</option>
                        {d.crews.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  {sheet.preview ? (
                    <div className="flex flex-col gap-2 rounded-ui border-2 border-ink bg-surface p-3 text-ui-base text-ink" role="status" aria-live="polite">
                      <p className="font-semibold">
                        {sheet.preview.count === 0 ? 'No scheduled visits on those days.' : `${sheet.preview.count} visit${sheet.preview.count === 1 ? '' : 's'} will move.`}
                      </p>
                      {sheet.preview.landing.length ? (
                        <p>
                          Landing: {sheet.preview.landing.map((l) => `${formatDateWeekday(l.day)} (${l.count})`).join(', ')}
                        </p>
                      ) : null}
                      {sheet.preview.sample.length ? (
                        <ul className="flex flex-col gap-1">
                          {sheet.preview.sample.map((v) => (
                            <li key={v.id}>
                              {v.customer ?? v.what} · {formatDateWeekday(v.from)} → {formatDateWeekday(v.to)}
                              {v.crew ? ` · ${v.crew}` : ''}
                            </li>
                          ))}
                          {sheet.preview.count > sheet.preview.sample.length ? <li>…and {sheet.preview.count - sheet.preview.sample.length} more</li> : null}
                        </ul>
                      ) : null}
                      {sheet.preview.staying.done + sheet.preview.staying.skipped > 0 ? (
                        <p>
                          Staying put: {sheet.preview.staying.done} done, {sheet.preview.staying.skipped} skipped (finished and billed visits never move).
                        </p>
                      ) : null}
                      {sheet.preview.intoPast > 0 ? <p className="font-semibold">That would put {sheet.preview.intoPast} visit{sheet.preview.intoPast === 1 ? '' : 's'} on a day that already passed. Pick a later day.</p> : null}
                    </div>
                  ) : null}
                </>
              ) : null}
              <DialogFooter className="sticky bottom-0 bg-surface pt-2">
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setSheet(null)}>Cancel</Button>
                <Button
                  type="submit"
                  loading={busy}
                  disabled={
                    (sheet.kind === 'done' && sheet.visit.resultOptions.length > 0 && !sheet.result) ||
                    (sheet.kind === 'skip' && (!sheet.reason || (sheet.reason === 'other' && !sheet.notes.trim()))) ||
                    (sheet.kind === 'shift' && (!shiftDays(sheet) || Math.abs(shiftDays(sheet)) > 30 || !sheet.from || (sheet.preview !== null && (sheet.preview.count === 0 || sheet.preview.intoPast > 0))))
                  }
                >
                  {sheet.kind === 'done' ? 'Save' : sheet.kind === 'skip' ? 'Skip visit' : sheet.kind === 'shift' ? (sheet.preview ? `Move ${sheet.preview.count} visit${sheet.preview.count === 1 ? '' : 's'}` : 'Preview') : 'Move'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {sheet?.kind === 'links' ? (
        <Dialog open onOpenChange={(o) => !o && !busy && setSheet(null)}>
          <DialogContent title="Crew phone links" description="Each crew gets one link that shows only their visits for today, with addresses, gate codes, Done, Skip and photos. Making a new link turns the old one off.">
            <ul className="flex flex-col gap-2">
              {d.crews.map((c) => {
                const url = sheet.made[c.id]
                return (
                  <li key={c.id} className="flex flex-col gap-2 border-b border-surface-line pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-ui-base font-semibold text-ink">{c.name}</span>
                      {!url ? (
                        <Button size="sm" variant={c.hasPhoneLink ? 'secondary' : 'primary'} loading={busy} onClick={() => void makeLink(c)}>
                          {c.hasPhoneLink ? 'New link (old one stops)' : 'Make link'}
                        </Button>
                      ) : null}
                    </div>
                    {url ? (
                      <>
                        <p className="break-all rounded-ui bg-surface-subtle px-3 py-2 text-ui-sm text-ink">{url}</p>
                        <div className="grid grid-cols-2 gap-2">
                          <Button size="sm" variant="secondary" onClick={() => void copy(url)}>Copy</Button>
                          <a className="inline-flex min-h-tap items-center justify-center rounded-ui bg-brand-700 px-3 text-ui-base font-semibold text-white" href={smsHref(c.phone, `Your visits for today: ${url}`)}>
                            Text{c.phone ? ' the crew' : ''}
                          </a>
                        </div>
                      </>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setSheet(null)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
