'use client'

import { useSubWords } from '@/hooks/useSubWords'
import { scheduleTitle } from '@/lib/industry-profiles'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import Nav from '@/components/Nav'
import {
  INSTALL_DAY_OPTIONS,
  calendarDaySpan,
  formatInstallDays,
  type InstallDays,
} from '@/lib/job-trades'
import { tradeLabel, type OrgTradeOption, type Trade } from '@/lib/org-trades'
import { formatPhone } from '@/lib/format'
import { useOrgBrandNames, useOrgProfile, useRoofingWord } from '@/hooks/useOrgFeatures'
import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { RollChips } from '@/components/schedule/RollButton'
import { EMPTY_FILTERS, filterOptions, filterWork, tradeColor, type ScheduleFilters, type WorkStatus } from '@/lib/schedule-filters'
import { rolledLabel, type RollReason } from '@/lib/work-order-rolls'

/* ------------------------------------------------------------------------ *
 * API contract (GET /api/ops/install-schedule, POST .../assign, .../unassign)
 * ------------------------------------------------------------------------ */

interface ScheduleSub {
  id: string
  company_name: string
  services: string[]
  scheduling_email: string | null
  phone: string | null
}

/** One crew (trade) of a job on the board. `id` is the trade's work order id. */
interface ScheduledJob {
  id: string
  job_id: string
  job_number: string
  trade: Trade
  customer_name: string | null
  address_text: string
  /** Bare YYYY-MM-DD — never parse with `new Date(...)`. */
  scheduled_date: string
  scheduled_time_start: string | null
  install_days: InstallDays
  assigned_sub_id: string
  /** The trade's own status ('scheduled' | 'completed' | …). */
  status: string
  job_status: string
  total_squares: number | null
  /** Times this crew's day was pushed to a later one (only when the company uses rolling). */
  roll_count?: number
  can_roll?: boolean
}

/** A trade on an open job with no date yet. `id` is the trade's work order id. */
interface UnscheduledJob {
  id: string
  job_id: string
  job_number: string
  trade: Trade
  customer_name: string | null
  address_text: string
  job_status: string
  total_squares: number | null
  sold_at: string | null
}

interface InstallScheduleResponse {
  subs: ScheduleSub[]
  scheduled: ScheduledJob[]
  unscheduled: UnscheduledJob[]
  /** The company's trades (labels). */
  orgTrades?: OrgTradeOption[]
  /** The company runs service plans: "Not ready — roll" is offered. */
  rollEnabled?: boolean
}

type CalendarSyncResult = 'synced' | 'no_token' | 'failed'

/* ------------------------------------------------------------------------ *
 * Sub calendar availability (GET .../install-schedule/availability) — a
 * SEPARATE, best-effort fetch. Nathan's call: warn, never block. Subs share
 * "free/busy only" and work for other GCs too, so their calendar is a signal,
 * not the truth. Everything below degrades to "no signal" rather than
 * throwing, since this must never break or delay the board itself.
 * ------------------------------------------------------------------------ */

type ShareStatus = 'ok' | 'not_configured' | 'not_shared' | 'error'
type RsvpStatus = 'accepted' | 'declined' | 'tentative' | 'needsAction' | null

interface SubAvailability {
  shareStatus: ShareStatus
  busyDates: Set<string>
}

interface AvailabilityState {
  source: 'connected' | 'no_token'
  subs: Map<string, SubAvailability>
  rsvp: Record<string, RsvpStatus>
}

/** Raw shape of the availability response, parsed defensively — it's owned by
 *  another route and fetched off the critical path. */
interface RawAvailabilityResponse {
  source?: string
  subs?: { id?: string; shareStatus?: string; busyDates?: unknown }[]
  rsvp?: Record<string, string | null>
}

/* ------------------------------------------------------------------------ *
 * Pure calendar-day math. `scheduled_date` / `sold_at` are bare date strings —
 * this codebase has already shipped one double-timezone bug from running a
 * bare date through `new Date(...)`. Every helper below works on the
 * YYYY-MM-DD parts directly (or anchors to UTC noon, which carries no real
 * timezone meaning — it's just a stable integer for day arithmetic).
 * ------------------------------------------------------------------------ */

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** Browser wall-clock "today" — used only to seed the default window / mark
 *  the "today" column, never to interpret a server-supplied date string. */
function todayISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function isoToUtcNoon(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1, 12))
}

function addDaysISO(iso: string, days: number): string {
  const dt = isoToUtcNoon(iso)
  dt.setUTCDate(dt.getUTCDate() + days)
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function diffDaysISO(fromIso: string, toIso: string): number {
  const a = isoToUtcNoon(fromIso).getTime()
  const b = isoToUtcNoon(toIso).getTime()
  return Math.round((b - a) / 86400000)
}

function dayOfWeekISO(iso: string): number {
  return isoToUtcNoon(iso).getUTCDay()
}

function isWeekendISO(iso: string): boolean {
  const dow = dayOfWeekISO(iso)
  return dow === 0 || dow === 6
}

function startOfWeekISO(iso: string): string {
  return addDaysISO(iso, -dayOfWeekISO(iso))
}

function formatShortDate(iso: string): string {
  return isoToUtcNoon(iso).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

function formatDayNum(iso: string): string {
  return String(isoToUtcNoon(iso).getUTCDate())
}

function formatWeekdayAbbrev(iso: string): string {
  return isoToUtcNoon(iso).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
}

/**
 * Surname only for the grid chip. A day column is ~124px; "26-0044 · Caitlin
 * Kaestner" needs ~143px and truncates to "26-0044 …", losing the very thing
 * ops identifies a job by. The full name stays in the chip's title/aria-label
 * and on the job page one click away.
 */
function shortCustomerName(name: string | null): string | null {
  if (!name) return null
  const parts = name.trim().split(/\s+/)
  return parts.length > 1 ? parts[parts.length - 1] : parts[0]
}

const VALID_SHARE_STATUSES: ShareStatus[] = ['ok', 'not_configured', 'not_shared', 'error']
const VALID_RSVP_STATUSES: Exclude<RsvpStatus, null>[] = ['accepted', 'declined', 'tentative', 'needsAction']

/** Defensive parse of the availability response — a malformed field just
 *  degrades that one item to "no signal" instead of throwing and losing the
 *  whole board. `null` in (fetch failed / 404 / bad JSON) means `null` out. */
function parseAvailability(data: RawAvailabilityResponse | null): AvailabilityState | null {
  if (!data) return null
  const subsMap = new Map<string, SubAvailability>()
  if (Array.isArray(data.subs)) {
    for (const s of data.subs) {
      if (!s || typeof s.id !== 'string') continue
      const shareStatus = VALID_SHARE_STATUSES.includes(s.shareStatus as ShareStatus)
        ? (s.shareStatus as ShareStatus)
        : 'error'
      const busyDates = new Set(
        Array.isArray(s.busyDates) ? s.busyDates.filter((d): d is string => typeof d === 'string') : []
      )
      subsMap.set(s.id, { shareStatus, busyDates })
    }
  }
  const rsvp: Record<string, RsvpStatus> = {}
  if (data.rsvp && typeof data.rsvp === 'object') {
    for (const [jobId, v] of Object.entries(data.rsvp)) {
      rsvp[jobId] = VALID_RSVP_STATUSES.includes(v as Exclude<RsvpStatus, null>) ? (v as RsvpStatus) : null
    }
  }
  return {
    source: data.source === 'connected' ? 'connected' : 'no_token',
    subs: subsMap,
    rsvp,
  }
}

/** Which day(s) of an `installDays`-long span starting `startIso` the sub's
 *  own calendar shows busy — used only to decide whether to warn before an
 *  assign, never to block it. */
function busyDatesInRange(sub: SubAvailability | undefined, startIso: string, installDays: InstallDays): string[] {
  if (!sub || sub.busyDates.size === 0) return []
  const out: string[] = []
  for (let i = 0; i < calendarDaySpan(installDays); i++) {
    const d = addDaysISO(startIso, i)
    if (sub.busyDates.has(d)) out.push(d)
  }
  return out
}

function formatBusyDatesList(dates: string[]): string {
  const formatted = dates.map((d) => formatShortDate(d))
  if (formatted.length <= 1) return formatted[0] ?? ''
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`
  return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`
}

// A 2-week window looked "at a glance" but wasn't — at a typical desktop
// width only ~8 of 14 columns fit before horizontal scroll anyway, and the
// narrow columns that resulted truncated the job chip text down to the job
// number alone (customer name invisible). A 7-day window is how ops actually
// thinks ("what does this week look like") and gives each column enough
// width to show job number + customer name; Prev/Next (see shiftWindow)
// pages by the same 7 days so paging moves one clean week at a time.
const WINDOW_LENGTH_DAYS = 7
// 200 fits the longest real sub name ("Carolina Peak Contractors" measures
// 177px) with padding to spare, and hands the 24px back to the day columns.
const LABEL_COL_W = 200
// Sized so the whole week fits without horizontal scroll at a typical desktop
// board width (200 label + 7*128 = 1096). Wider columns render the chip text in
// full but hide 2-3 days behind a scroll, which defeats the point of the board —
// the question ops asks it is "who is free this week", and a day you cannot see
// is a day you cannot answer for. Chips carry the surname (full name in the
// tooltip) and the destructive remove button only appears on hover/focus, so the
// text still fits in the narrower column.
const DAY_COL_W = 128
const LANE_HEIGHT = 44

/** Subdued diagonal hatch for a day the sub's own calendar shows busy.
 *  Layered as a background-image (not a solid fill), so it stays distinct
 *  from the weekend tint (solid `bg-[#f7f6f2]`) and the today ring (indigo
 *  outline) it can co-occur with, and never reads as a booked job — job
 *  chips are solid-bordered blocks positioned in their own lane, not a cell
 *  tint. */
const BUSY_HATCH_STYLE: React.CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(135deg, rgba(87,87,79,0.16) 0px, rgba(87,87,79,0.16) 3px, transparent 3px, transparent 11px)',
}

/* ------------------------------------------------------------------------ *
 * Stable per-sub colour so the board is scannable at a glance.
 * ------------------------------------------------------------------------ */

const SUB_PALETTE = [
  '#2563eb', '#d97706', '#059669', '#7c3aed', '#dc2626',
  '#0891b2', '#c2410c', '#4d7c0f', '#be185d', '#4338ca',
  '#0d9488', '#9333ea',
]

function colorForSubId(subId: string): string {
  let hash = 0
  for (let i = 0; i < subId.length; i++) {
    hash = (hash * 31 + subId.charCodeAt(i)) | 0
  }
  return SUB_PALETTE[Math.abs(hash) % SUB_PALETTE.length]
}

/* ------------------------------------------------------------------------ *
 * Per-sub row layout: which jobs are visible in the current window, which
 * "lane" (vertical slot) each sits in so overlapping installs don't collide,
 * and a per-day load count read live off the same data the board schedules
 * from (not a separate report).
 * ------------------------------------------------------------------------ */

interface RowLayoutItem {
  job: ScheduledJob
  visStart: number
  visSpan: number
  lane: number
}

interface RowLayout {
  lanes: number
  items: RowLayoutItem[]
  loadByDay: number[]
}

function rowHeightFor(layout: RowLayout): number {
  return Math.max(64, 30 + layout.lanes * LANE_HEIGHT + 6)
}

/* ------------------------------------------------------------------------ */

interface ToastState {
  id: number
  message: string
  tone: 'success' | 'warning' | 'error'
}

interface DragPayload {
  /** The trade's work order id. */
  jobId: string
  installDays?: number
}

/** An assign that's paused for the "sub shows busy" confirm — set by
 *  `attemptAssign`, resolved either by `performAssign` (Schedule anyway) or
 *  by being cleared (Pick another day / Esc). */
interface PendingAssignConfirm {
  jobId: string
  subId: string
  subName: string
  dateIso: string
  installDays: InstallDays
  busyDates: string[]
}

export default function InstallScheduleClient({ embedded = false }: { /** Inside Jobs → Schedule: no Nav (the page provides it). */ embedded?: boolean } = {}) {
  const w = useSubWords()
  const orgTerms = useOrgProfile().terms
  const rw = useRoofingWord()
  const brandNames = useOrgBrandNames()
  const [windowStart, setWindowStart] = useState<string>(() => startOfWeekISO(todayISO()))
  const [allSubs, setSubs] = useState<ScheduleSub[]>([])
  const [allScheduled, setScheduled] = useState<ScheduledJob[]>([])
  const [allUnscheduled, setUnscheduled] = useState<UnscheduledJob[]>([])
  const [rollEnabled, setRollEnabled] = useState(false)
  const [rolling, setRolling] = useState<ScheduledJob | null>(null)
  const [rollBusy, setRollBusy] = useState(false)
  const [filters, setFilters] = useState<ScheduleFilters>(EMPTY_FILTERS)
  const [orgTrades, setOrgTrades] = useState<OrgTradeOption[]>([])
  const labelOf = (trade: Trade) => tradeLabel(trade, orgTrades)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  // The shared filter bar narrows the board: crew rows, scheduled chips and the to-be-scheduled queue (the queue ignores the crew
  // filter — an unscheduled trade has no crew yet).
  const filterRow = (j: ScheduledJob | UnscheduledJob) => ({
    j,
    trade: j.trade as string,
    crewId: 'assigned_sub_id' in j ? j.assigned_sub_id : null,
    crewName: 'assigned_sub_id' in j ? (allSubs.find((s) => s.id === j.assigned_sub_id)?.company_name ?? null) : null,
    techId: null,
    customerId: null,
    customerName: j.customer_name,
    statuses: ['assigned_sub_id' in j ? 'scheduled' : 'needs_scheduling'] as WorkStatus[],
    text: [j.job_number, j.customer_name, j.address_text, labelOf(j.trade), 'assigned_sub_id' in j ? allSubs.find((s) => s.id === j.assigned_sub_id)?.company_name : ''].filter(Boolean).join(' '),
  })
  const scheduled = useMemo(() => filterWork(allScheduled.map(filterRow), filters).map((r) => r.j as ScheduledJob), [allScheduled, filters, allSubs, orgTrades]) // eslint-disable-line react-hooks/exhaustive-deps
  const unscheduled = useMemo(() => filterWork(allUnscheduled.map(filterRow), { ...filters, crew: '' }).map((r) => r.j as UnscheduledJob), [allUnscheduled, filters, orgTrades]) // eslint-disable-line react-hooks/exhaustive-deps
  const subs = useMemo(() => {
    const picked = filters.crew.split(',').filter(Boolean)
    return picked.length ? allSubs.filter((s) => picked.includes(s.id)) : allSubs
  }, [allSubs, filters.crew])
  const filterOpts = useMemo(() => ({ ...filterOptions([...allScheduled, ...allUnscheduled].map(filterRow)), crews: allSubs.map((s) => ({ value: s.id, label: s.company_name })) }), [allScheduled, allUnscheduled, allSubs, orgTrades]) // eslint-disable-line react-hooks/exhaustive-deps

  const [placingJobId, setPlacingJobId] = useState<string | null>(null)
  const [placingInstallDays, setPlacingInstallDays] = useState<InstallDays>(1)
  const [assigning, setAssigning] = useState(false)
  const [dragOverCell, setDragOverCell] = useState<{ subId: string; dateIso: string } | null>(null)

  // Sub calendar availability — best-effort, fetched separately from the
  // board's own data (see the load effect below). Stays null (⇒ show nothing)
  // until a request actually succeeds.
  const [availability, setAvailability] = useState<AvailabilityState | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<PendingAssignConfirm | null>(null)

  const [toasts, setToasts] = useState<ToastState[]>([])
  const toastIdRef = useRef(0)

  const todayIso = todayISO()

  const windowDays = useMemo(() => {
    const days: string[] = []
    for (let i = 0; i < WINDOW_LENGTH_DAYS; i++) days.push(addDaysISO(windowStart, i))
    return days
  }, [windowStart])

  const windowEnd = windowDays[windowDays.length - 1]

  /* ---- fetch the board window ---- */
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    fetch(`/api/ops/install-schedule?start=${windowStart}&end=${windowEnd}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    })
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null)
          throw new Error((body && body.error) || `Failed to load schedule (${res.status})`)
        }
        return res.json() as Promise<InstallScheduleResponse>
      })
      .then((data) => {
        if (cancelled) return
        setSubs(Array.isArray(data?.subs) ? data.subs : [])
        setScheduled(Array.isArray(data?.scheduled) ? data.scheduled : [])
        setUnscheduled(Array.isArray(data?.unscheduled) ? data.unscheduled : [])
        setOrgTrades(Array.isArray(data?.orgTrades) ? data.orgTrades : [])
        setRollEnabled(Boolean(data?.rollEnabled))
      })
      .catch((err) => {
        if (cancelled) return
        setSubs([])
        setScheduled([])
        setUnscheduled([])
        setLoadError(err instanceof Error ? err.message : 'Failed to load schedule')
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
        // Availability is a SEPARATE request, fired only after the board's
        // own data has settled (success or failure) — it must never block or
        // break the board. Its own fetch below has its own try/catch and
        // never throws into this chain; a 404 (route not deployed yet), a
        // network error, or a malformed body all just mean "no availability
        // shown," same as today, with no toast and no error surfaced.
        fetchAvailability(windowStart, windowEnd, () => cancelled)
      })

    return () => {
      cancelled = true
    }
  }, [windowStart, windowEnd, reloadTick])

  /* ---- Esc cancels placing ---- */
  useEffect(() => {
    if (!placingJobId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlacingJobId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [placingJobId])

  /* ---- Esc dismisses the "sub shows busy" confirm ---- */
  useEffect(() => {
    if (!pendingConfirm) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingConfirm(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pendingConfirm])

  /** Fire-and-forget: never throws, never sets `loadError`, never blocks the
   *  board render. `isCancelled` mirrors the owning effect's `cancelled` flag
   *  so a stale response from a since-changed window can't clobber state. */
  function fetchAvailability(start: string, end: string, isCancelled: () => boolean) {
    fetch(`/api/ops/install-schedule/availability?start=${start}&end=${end}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    })
      .then((res) => (res.ok ? (res.json() as Promise<RawAvailabilityResponse>) : null))
      .then((data) => {
        if (isCancelled()) return
        setAvailability(parseAvailability(data))
      })
      .catch(() => {
        if (!isCancelled()) setAvailability(null)
      })
  }

  const placingJob = unscheduled.find((j) => j.id === placingJobId) ?? null

  const sortedUnscheduled = useMemo(() => {
    return [...unscheduled].sort((a, b) => {
      if (!a.sold_at && !b.sold_at) return a.job_number.localeCompare(b.job_number)
      if (!a.sold_at) return 1
      if (!b.sold_at) return -1
      return a.sold_at.localeCompare(b.sold_at)
    })
  }, [unscheduled])

  const jobsBySub = useMemo(() => {
    const map = new Map<string, ScheduledJob[]>()
    for (const job of scheduled) {
      const list = map.get(job.assigned_sub_id) ?? []
      list.push(job)
      map.set(job.assigned_sub_id, list)
    }
    return map
  }, [scheduled])

  const subLayouts = useMemo(() => {
    const totalDays = windowDays.length
    const out = new Map<string, RowLayout>()
    for (const sub of subs) {
      const jobs = jobsBySub.get(sub.id) ?? []
      const loadByDay = new Array(totalDays).fill(0)
      const candidates: { job: ScheduledJob; visStart: number; visEnd: number }[] = []

      for (const job of jobs) {
        const installDays = calendarDaySpan(job.install_days)
        const startIdx = diffDaysISO(windowStart, job.scheduled_date)
        const endIdxExclusive = startIdx + installDays
        const visStart = Math.max(startIdx, 0)
        const visEnd = Math.min(endIdxExclusive, totalDays)
        if (visEnd <= visStart) continue
        for (let d = visStart; d < visEnd; d++) loadByDay[d] += 1
        candidates.push({ job, visStart, visEnd })
      }

      candidates.sort((a, b) => a.visStart - b.visStart || a.visEnd - b.visEnd)
      const laneEnds: number[] = []
      const items: RowLayoutItem[] = []
      for (const c of candidates) {
        let lane = laneEnds.findIndex((end) => end <= c.visStart)
        if (lane === -1) {
          lane = laneEnds.length
          laneEnds.push(c.visEnd)
        } else {
          laneEnds[lane] = c.visEnd
        }
        items.push({ job: c.job, visStart: c.visStart, visSpan: c.visEnd - c.visStart, lane })
      }

      out.set(sub.id, { lanes: Math.max(1, laneEnds.length), items, loadByDay })
    }
    return out
  }, [subs, jobsBySub, windowDays, windowStart])

  /* ---- toasts ---- */
  function pushToast(message: string, tone: ToastState['tone']) {
    const id = ++toastIdRef.current
    setToasts((cur) => [...cur, { id, message, tone }])
    setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== id)), 6000)
  }
  function dismissToast(id: number) {
    setToasts((cur) => cur.filter((t) => t.id !== id))
  }

  /* ---- navigation ---- */
  function shiftWindow(days: number) {
    setWindowStart((cur) => addDaysISO(cur, days))
  }
  function goToday() {
    setWindowStart(startOfWeekISO(todayISO()))
  }

  /* ---- selection ("placing") ---- */
  function beginPlacing(job: UnscheduledJob) {
    setPlacingJobId((cur) => (cur === job.id ? null : job.id))
    setPlacingInstallDays(1)
  }

  /* ---- assignment: the same click/drop path handles a brand-new placement
   *      and moving an already-scheduled chip, since both are just
   *      "put this job on this sub's day". ---- */
  async function performAssign(jobId: string, subId: string, scheduledDate: string, installDays: InstallDays) {
    if (assigning) return
    setAssigning(true)
    setPlacingJobId(null)

    const fromUnscheduled = unscheduled.find((j) => j.id === jobId)
    const fromScheduled = scheduled.find((j) => j.id === jobId)
    const base = fromScheduled ?? fromUnscheduled

    // Optimistic UI — assignment must equal placement, so reflect it immediately.
    if (base) {
      if (fromUnscheduled) setUnscheduled((cur) => cur.filter((j) => j.id !== jobId))
      setScheduled((cur) => {
        const optimisticJob: ScheduledJob = {
          id: jobId,
          job_id: base.job_id,
          job_number: base.job_number,
          trade: base.trade,
          customer_name: base.customer_name,
          address_text: base.address_text,
          scheduled_date: scheduledDate,
          scheduled_time_start: fromScheduled?.scheduled_time_start ?? null,
          install_days: installDays,
          assigned_sub_id: subId,
          status: 'scheduled',
          job_status: base.job_status,
          total_squares: base.total_squares,
        }
        return [...cur.filter((j) => j.id !== jobId), optimisticJob]
      })
    }

    try {
      const res = await fetch('/api/ops/install-schedule/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ workOrderId: jobId, subId, scheduledDate, installDays }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error((body && body.error) || 'Failed to schedule job')
      }

      const subName = subs.find((s) => s.id === subId)?.company_name || 'the sub'
      const calendar: CalendarSyncResult | undefined = body?.calendar
      if (calendar === 'synced') {
        // A synced event only reaches the sub if they are an attendee on it,
        // which requires a scheduling email on file. Say which happened.
        if (body?.subNotified) {
          pushToast(`Scheduled — ${subName} was emailed the calendar invite.`, 'success')
        } else {
          pushToast(
            `Scheduled, but ${subName} was not notified — add a scheduling email to their record to send install invites.`,
            'warning'
          )
        }
      } else if (calendar === 'no_token') {
        pushToast(
          'Job scheduled — no calendar invite was sent because the scheduling user hasn’t connected a calendar.',
          'warning'
        )
      } else if (calendar === 'failed') {
        pushToast('Job scheduled, but the calendar invite failed to send.', 'warning')
      } else {
        pushToast('Job scheduled.', 'success')
      }
      // Reconcile with server truth in the background (load counts, canonical fields).
      setReloadTick((t) => t + 1)
    } catch (err) {
      // Don't trust the optimistic state after a failed write — refetch server truth.
      setReloadTick((t) => t + 1)
      pushToast(err instanceof Error ? err.message : 'Failed to schedule job', 'error')
    } finally {
      setAssigning(false)
    }
  }

  /** Gate between "place" and "POST". Nathan's call: warn, never block — a
   *  sub's shared calendar is free/busy only and doesn't cover work they do
   *  for other GCs, so a hard block would fight ops more than it would help.
   *  When the target span is clear (or we have no availability signal at
   *  all — no fetch yet, fetch failed, sub not in the response) this
   *  proceeds exactly as before, keeping the normal case a 2-click flow.
   *  Only an actual busy hit pauses for a confirm. */
  function attemptAssign(jobId: string, subId: string, dateIso: string, installDays: InstallDays) {
    if (assigning) return
    const busyDates = busyDatesInRange(availability?.subs.get(subId), dateIso, installDays)
    if (busyDates.length === 0) {
      performAssign(jobId, subId, dateIso, installDays)
      return
    }
    const subName = subs.find((s) => s.id === subId)?.company_name || 'This sub'
    setPendingConfirm({ jobId, subId, subName, dateIso, installDays, busyDates })
  }

  function handleCellClick(subId: string, dateIso: string) {
    if (assigning || !placingJob) return
    attemptAssign(placingJob.id, subId, dateIso, placingInstallDays)
  }

  function handleDrop(e: React.DragEvent, subId: string, dateIso: string) {
    e.preventDefault()
    setDragOverCell(null)
    if (assigning) return
    const raw = e.dataTransfer.getData('application/json')
    if (!raw) return
    try {
      const payload = JSON.parse(raw) as DragPayload
      if (!payload?.jobId) return
      attemptAssign(payload.jobId, subId, dateIso, (INSTALL_DAY_OPTIONS as readonly number[]).includes(Number(payload.installDays)) ? (Number(payload.installDays) as InstallDays) : 1)
    } catch {
      // malformed drag payload — ignore
    }
  }

  function handleDragStartUnscheduled(e: React.DragEvent, job: UnscheduledJob) {
    e.dataTransfer.effectAllowed = 'move'
    const payload: DragPayload = { jobId: job.id, installDays: 1 }
    e.dataTransfer.setData('application/json', JSON.stringify(payload))
  }

  function handleDragStartScheduled(e: React.DragEvent, job: ScheduledJob) {
    e.dataTransfer.effectAllowed = 'move'
    const payload: DragPayload = { jobId: job.id, installDays: job.install_days }
    e.dataTransfer.setData('application/json', JSON.stringify(payload))
  }

  /** "Not ready — roll": the next working day for this crew, through the one schedule writer (the server picks the day). */
  async function rollJob(job: ScheduledJob, reason: RollReason | null) {
    setRollBusy(true)
    try {
      const res = await fetch(`/api/ops/work-orders/${job.id}/roll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ reason, from: job.scheduled_date }) })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error((body && body.error) || 'Could not roll')
      pushToast(`${labelOf(job.trade)} ${job.job_number} rolled to the next working day.`, 'success')
      setRolling(null)
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not roll', 'error')
    } finally {
      setRollBusy(false)
      setReloadTick((t) => t + 1)
    }
  }

  async function unassignJob(job: ScheduledJob, subName: string) {
    const ok = window.confirm(
      `Remove ${labelOf(job.trade)} for ${job.job_number}${job.customer_name ? ` — ${job.customer_name}` : ''} from ${subName}'s schedule?\n\nThis un-schedules that crew and emails ${subName} that the date was removed.`
    )
    if (!ok) return

    setScheduled((cur) => cur.filter((j) => j.id !== job.id))
    setUnscheduled((cur) => [
      {
        id: job.id,
        job_id: job.job_id,
        job_number: job.job_number,
        trade: job.trade,
        customer_name: job.customer_name,
        address_text: job.address_text,
        job_status: job.job_status,
        total_squares: job.total_squares,
        sold_at: null,
      },
      ...cur,
    ])

    try {
      const res = await fetch('/api/ops/install-schedule/unassign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ workOrderId: job.id }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error((body && body.error) || 'Failed to remove from schedule')
      }
      pushToast(`Removed from ${subName}'s schedule.`, 'success')
      setReloadTick((t) => t + 1)
    } catch (err) {
      setReloadTick((t) => t + 1)
      pushToast(err instanceof Error ? err.message : 'Failed to remove from schedule', 'error')
    }
  }

  return (
    <div className={embedded ? '' : 'min-h-screen bg-[#f7f6f2]'}>
      {!embedded && <Nav />}

      <div className="mx-auto max-w-[1800px] px-4 py-6">
        <div className="mb-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-[#2c2c2a]">{scheduleTitle(orgTerms)}</h1>
            <p className="text-sm text-[#57574f]">
              {rw('Each crew on a job — roofing, gutters, siding — is its own card.', 'Each crew on a job is its own card.')} Put it on a sub&apos;s day.
            </p>
            {availability?.source === 'no_token' && (
              <p className="mt-1 text-xs text-[#57574f]">
                Sub availability isn&apos;t shown — connect a calendar to see who&apos;s already busy.
              </p>
            )}
          </div>
          <Link
            href="/ops"
            className="inline-flex min-h-tap items-center rounded-lg border border-[#c9c7c0] bg-white px-4 py-2 text-sm font-medium text-[#2c2c2a] hover:bg-[#f2f1ee]"
          >
            ← Back to Board
          </Link>
        </div>

        {placingJob && (
          <div className="sticky top-2 z-30 mb-4 flex flex-col gap-2 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-[#2c2c2a]">
              <span className="font-semibold">Placing:</span> {labelOf(placingJob.trade)} · {placingJob.job_number}
              {placingJob.customer_name ? ` · ${placingJob.customer_name}` : ''} — click (or tap) a day on a
              sub&apos;s row to schedule it.
            </div>
            <div className="flex items-center gap-3">
              <div className="flex overflow-hidden rounded-md border border-brand-200" role="group" aria-label="Crew time on site">
                {INSTALL_DAY_OPTIONS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={placingInstallDays === d}
                    onClick={() => setPlacingInstallDays(d)}
                    className={`flex min-h-[44px] items-center justify-center px-2.5 text-xs font-medium ${placingInstallDays === d ? 'bg-brand-700 text-white' : 'bg-white text-[#2c2c2a]'}`}
                  >
                    {formatInstallDays(d)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setPlacingJobId(null)}
                className="flex min-h-[44px] items-center justify-center rounded-md border border-[#c9c7c0] bg-white px-3 text-xs font-medium text-[#2c2c2a] hover:bg-[#f2f1ee]"
              >
                Cancel (Esc)
              </button>
            </div>
          </div>
        )}

        {loadError && (
          <div className="mb-4 flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 sm:flex-row sm:items-center sm:justify-between">
            <span>Couldn&apos;t load the schedule: {loadError}</span>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="self-start rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 sm:self-auto"
            >
              Retry
            </button>
          </div>
        )}

        {/* The filter bar is a Precision (service plans) feature: other companies' Board stays exactly as it was. */}
        {rollEnabled && (
          <div className="mb-4">
            <ScheduleFilterBar
              value={filters}
              onChange={setFilters}
              options={filterOpts}
              trades={orgTrades.map((t) => ({ slug: t.slug, label: t.label, color: tradeColor(t.slug, orgTrades), active: t.active }))}
              show={{ tech: false }}
              statusChoices={['needs_scheduling', 'scheduled']}
              viewsKey="sched_board"
              total={allScheduled.length + allUnscheduled.length}
              shown={scheduled.length + unscheduled.length}
            />
          </div>
        )}

        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-[#e5e3dc] bg-white p-3">
          <button
            type="button"
            onClick={() => shiftWindow(-7)}
            className="min-h-[44px] min-w-[44px] rounded-lg p-2 text-lg text-[#2c2c2a] hover:bg-[#f2f1ee]"
            aria-label="Previous week"
          >
            ‹
          </button>
          <div className="min-w-[210px] text-center text-sm font-semibold text-[#2c2c2a]">
            {formatShortDate(windowStart)} – {formatShortDate(windowEnd)}
          </div>
          <button
            type="button"
            onClick={() => shiftWindow(7)}
            className="min-h-[44px] min-w-[44px] rounded-lg p-2 text-lg text-[#2c2c2a] hover:bg-[#f2f1ee]"
            aria-label="Next week"
          >
            ›
          </button>
          <button
            type="button"
            onClick={goToday}
            className="min-h-[44px] rounded-lg border border-[#c9c7c0] px-3 py-1.5 text-sm text-[#2c2c2a] hover:bg-[#f2f1ee]"
          >
            Today
          </button>
          {loading && <span className="text-xs text-[#57574f]">Loading…</span>}
        </div>

        <div className="flex flex-col gap-4 lg:flex-row">
          {/* Persistent "to be scheduled" queue — left on desktop, top on mobile via order-1 */}
          <div className="order-1 w-full lg:order-2 lg:w-72 lg:flex-shrink-0">
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-bold uppercase tracking-wide text-amber-900">To be scheduled</h2>
                <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-900">
                  {sortedUnscheduled.length}
                </span>
              </div>
              {sortedUnscheduled.length === 0 ? (
                <p className="py-4 text-center text-xs text-amber-800">
                  Nothing waiting — every crew is on the board.
                </p>
              ) : (
                <div className="max-h-[70vh] space-y-2 overflow-y-auto pr-0.5">
                  {sortedUnscheduled.map((job) => {
                    const selected = placingJobId === job.id
                    const daysSinceSold = job.sold_at ? diffDaysISO(job.sold_at.slice(0, 10), todayIso) : null
                    return (
                      <div
                        key={job.id}
                        role="button"
                        tabIndex={0}
                        draggable
                        onDragStart={(e) => handleDragStartUnscheduled(e, job)}
                        onDragEnd={() => setDragOverCell(null)}
                        onClick={() => beginPlacing(job)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            beginPlacing(job)
                          }
                        }}
                        className={`min-h-[44px] cursor-pointer rounded-lg border p-2.5 text-left shadow-sm transition ${
                          selected
                            ? 'border-brand-600 bg-brand-100 ring-2 ring-brand-200'
                            : 'border-amber-200 bg-white hover:border-amber-400'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-[#2c2c2a]">
                            {job.job_number}
                          </span>
                          {daysSinceSold !== null && daysSinceSold >= 3 && (
                            <span className="shrink-0 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                              {daysSinceSold}d
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs text-[#57574f]">{job.customer_name || job.address_text}</div>
                        <div className="mt-1 flex items-center gap-2 text-[10px] text-[#57574f]">
                          <span className="rounded bg-[#e8e6df] px-1.5 py-0.5 font-semibold text-[#2c2c2a]">
                            {labelOf(job.trade)}
                          </span>
                          {job.total_squares ? <span>{job.total_squares} sq</span> : null}
                        </div>
                        {selected && (
                          <div className="mt-1 text-[10px] font-medium text-brand-800">
                            Placing — tap a day to schedule
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Board */}
          <div className="order-2 flex min-w-0 flex-1 flex-col lg:order-1">
            {loading && subs.length === 0 && !loadError ? (
              <div className="rounded-lg border border-[#e5e3dc] bg-white p-8 text-center text-sm text-[#57574f]">
                Loading schedule…
              </div>
            ) : subs.length === 0 && !loading ? (
              <div className="rounded-lg border border-[#e5e3dc] bg-white p-8 text-center text-sm text-[#57574f]">
                No {w('sub-contractors', 'many', { lower: true })} configured yet.{' '}
                <a href="/admin/subs" className="text-brand-700 hover:underline">
                  Add one in Admin → {w('Sub-Contractors', 'many')}
                </a>
                .
              </div>
            ) : (
              <>
                {/* Desktop / tablet: sub rows × day columns */}
                <div className="hidden overflow-x-auto rounded-lg border border-[#e5e3dc] bg-white lg:block lg:flex-1">
                  <div style={{ width: LABEL_COL_W + windowDays.length * DAY_COL_W }}>
                    <div className="flex border-b border-[#e5e3dc] bg-[#f7f6f2]">
                      <div
                        className="sticky left-0 z-10 shrink-0 border-r border-[#e5e3dc] bg-[#f7f6f2] px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[#57574f]"
                        style={{ width: LABEL_COL_W }}
                      >
                        {w('Subcontractor', 'one')}
                      </div>
                      {windowDays.map((dateIso) => {
                        const isToday = dateIso === todayIso
                        const weekend = isWeekendISO(dateIso)
                        return (
                          <div
                            key={dateIso}
                            className={`shrink-0 border-r border-[#e5e3dc] px-1 py-2 text-center ${weekend ? 'bg-[#efeee8]' : ''} ${isToday ? 'bg-brand-100' : ''}`}
                            style={{ width: DAY_COL_W }}
                          >
                            <div className="text-[10px] uppercase text-[#57574f]">
                              {formatWeekdayAbbrev(dateIso)}
                            </div>
                            <div className={`text-sm font-semibold ${isToday ? 'text-brand-800' : 'text-[#2c2c2a]'}`}>
                              {formatDayNum(dateIso)}
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {subs.map((sub) => {
                      const layout: RowLayout =
                        subLayouts.get(sub.id) ?? { lanes: 1, items: [], loadByDay: new Array(windowDays.length).fill(0) }
                      const subAvail = availability?.subs.get(sub.id)
                      return (
                        <div
                          key={sub.id}
                          className="flex border-b border-[#e5e3dc] last:border-b-0"
                          style={{ minHeight: rowHeightFor(layout) }}
                        >
                          <div
                            className="sticky left-0 z-10 shrink-0 border-r border-[#e5e3dc] bg-white px-3 py-2"
                            style={{ width: LABEL_COL_W }}
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: colorForSubId(sub.id) }}
                              />
                              <span className="truncate text-sm font-semibold text-[#2c2c2a]">{sub.company_name}</span>
                            </div>
                            {sub.phone && <div className="mt-0.5 truncate text-xs text-[#57574f]">{formatPhone(sub.phone)}</div>}
                            {!sub.scheduling_email && (
                              /* Say it BEFORE the job is placed, not after. Scheduling still works
                                 without an address, but nothing reaches the crew — and finding that
                                 out from a toast once the work is already booked is too late. */
                              <div
                                className="mt-0.5 truncate text-xs font-medium text-[#9a3412]"
                                title={`${sub.company_name} has no scheduling email, so they will not be sent install invites. Add one on the subcontractor record.`}
                              >
                                No email — won&apos;t be notified
                              </div>
                            )}
                            {/* Quieter than the email warning above on purpose — a missing
                                email means the crew never hears about the job; an unshared
                                calendar just means ops has less information. "ok" (the good
                                state) renders nothing at all. */}
                            {subAvail && subAvail.shareStatus !== 'ok' && (
                              <div
                                className="mt-0.5 truncate text-xs text-[#57574f]"
                                title={
                                  subAvail.shareStatus === 'error'
                                    ? `${brandNames.shortName} couldn't read this sub's calendar right now — availability just isn't shown until that clears.`
                                    : `${sub.company_name} hasn't shared their calendar with ${brandNames.shortName}. Ask them to share it with ${brandNames.shortName} at "See only free/busy" to show availability here.`
                                }
                              >
                                {subAvail.shareStatus === 'error' ? 'Calendar unavailable' : 'Calendar not shared'}
                              </div>
                            )}
                          </div>

                          <div className="relative flex" style={{ width: windowDays.length * DAY_COL_W }}>
                            {windowDays.map((dateIso, idx) => {
                              const isToday = dateIso === todayIso
                              const weekend = isWeekendISO(dateIso)
                              const load = layout.loadByDay[idx] || 0
                              const busy = subAvail?.busyDates.has(dateIso) ?? false
                              const isDragTarget = dragOverCell?.subId === sub.id && dragOverCell?.dateIso === dateIso
                              const cellLabel = `${sub.company_name} — ${formatShortDate(dateIso)}, ${
                                load === 0 ? 'free' : `${load} job${load === 1 ? '' : 's'}`
                              }${busy ? ', busy on their own calendar' : ''}`
                              return (
                                <button
                                  key={dateIso}
                                  type="button"
                                  onClick={() => handleCellClick(sub.id, dateIso)}
                                  onDragOver={(e) => {
                                    e.preventDefault()
                                    setDragOverCell({ subId: sub.id, dateIso })
                                  }}
                                  onDragLeave={() => setDragOverCell(null)}
                                  onDrop={(e) => handleDrop(e, sub.id, dateIso)}
                                  aria-label={cellLabel}
                                  title={cellLabel}
                                  tabIndex={placingJob ? 0 : -1}
                                  className={[
                                    'relative h-full shrink-0 border-r border-[#e5e3dc] px-1 pt-1 text-left align-top',
                                    weekend ? 'bg-[#f7f6f2]' : 'bg-white',
                                    isToday ? 'ring-2 ring-inset ring-brand-200' : '',
                                    placingJob ? 'cursor-pointer hover:bg-brand-50' : 'cursor-default',
                                    isDragTarget ? 'bg-brand-100' : '',
                                  ].join(' ')}
                                  style={busy ? { width: DAY_COL_W, ...BUSY_HATCH_STYLE } : { width: DAY_COL_W }}
                                >
                                  {placingJob && (
                                    <span
                                      aria-hidden="true"
                                      className="pointer-events-none absolute inset-0 flex items-center justify-center text-xl font-light text-brand-700"
                                    >
                                      +
                                    </span>
                                  )}
                                </button>
                              )
                            })}

                            <div className="pointer-events-none absolute inset-0">
                              {layout.items.map(({ job, visStart, visSpan, lane }) => {
                                const rsvp = availability?.rsvp[job.id] ?? null
                                const rsvpGlyph = rsvp === 'accepted' ? '✓' : rsvp === 'declined' ? '✗' : null
                                const rsvpText =
                                  rsvp === 'accepted'
                                    ? 'Sub accepted the invite'
                                    : rsvp === 'declined'
                                      ? 'Sub declined the invite'
                                      : rsvp === 'tentative'
                                        ? 'Sub marked the invite tentative'
                                        : rsvp === 'needsAction'
                                          ? "Sub hasn't responded to the invite yet"
                                          : null
                                const done = job.status === 'completed'
                                return (
                                  <div
                                    key={job.id}
                                    draggable={!done}
                                    onDragStart={(e) => handleDragStartScheduled(e, job)}
                                    onDragEnd={() => setDragOverCell(null)}
                                    className="group pointer-events-auto absolute overflow-hidden rounded-md border px-1.5 py-1 text-[11px] shadow-sm"
                                    style={{
                                      left: `${(visStart / windowDays.length) * 100}%`,
                                      width: `calc(${(visSpan / windowDays.length) * 100}% - 4px)`,
                                      top: 24 + lane * LANE_HEIGHT,
                                      height: LANE_HEIGHT - 4,
                                      backgroundColor: done ? 'rgb(var(--p-b-green-50, 238 246 240))' : `${colorForSubId(sub.id)}1f`,
                                      borderColor: done ? '#6b9a78' : colorForSubId(sub.id),
                                    }}
                                  >
                                    <div className="flex h-full items-center gap-1">
                                      {/* Two lines, not one. A day column gives the chip ~112px of
                                          text; "26-0041 · WITTERSHEIM" needs 134px and truncated to
                                          "26-0041 · …", losing the name entirely. Stacked, the job
                                          number and the surname each fit their own line inside the
                                          same 40px chip. The RSVP glyph (✓/✗) rides on the job-number
                                          line — a single extra character, well inside the ~112px of
                                          room a 7-char job number leaves. */}
                                      <Link
                                        href={`/ops/jobs/${job.job_id}#job-trades`}
                                        className="flex min-h-tap min-w-0 flex-1 flex-col justify-center leading-tight text-[#2c2c2a] hover:underline"
                                        title={`${labelOf(job.trade)} · ${formatInstallDays(job.install_days)} — ${job.job_number} — ${job.customer_name || job.address_text}${job.total_squares ? ` · ${job.total_squares} sq` : ''}${done ? ' · Done' : ''}${rsvpText ? ` · ${rsvpText}` : ''}`}
                                      >
                                        <span className="flex min-w-0 items-baseline gap-0.5 font-semibold">
                                          {/* `truncate` needs `min-w-0` on every flex ancestor down to
                                              itself to actually ellipsis instead of just overflowing —
                                              it lives on this inner span, not the flex row, so the
                                              shrink-0 glyph next to it is never at risk of being clipped. */}
                                          <span className="min-w-0 truncate">{job.job_number}</span>
                                          {job.install_days === 0.5 && (
                                            <span className="shrink-0 font-normal text-[#57574f]">½</span>
                                          )}
                                          {done && (
                                            <span aria-hidden="true" className="shrink-0 text-green-800">
                                              ✓
                                            </span>
                                          )}
                                          {rsvpGlyph && (
                                            <span
                                              aria-hidden="true"
                                              className={`shrink-0 ${rsvp === 'accepted' ? 'text-green-700' : 'text-red-700'}`}
                                            >
                                              {rsvpGlyph}
                                            </span>
                                          )}
                                        </span>
                                        {/* Trade first: one sub can hold a job's roofing AND its gutters. */}
                                        <span className="truncate text-[10px] text-[#2c2c2a]">
                                          <span className="font-semibold">{labelOf(job.trade)}</span>
                                          {shortCustomerName(job.customer_name) ? ` · ${shortCustomerName(job.customer_name)}` : ''}
                                          {rollEnabled && rolledLabel(job.roll_count) ? ` · ${rolledLabel(job.roll_count)}` : ''}
                                        </span>
                                      </Link>
                                      {rollEnabled && !done && job.can_roll && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.preventDefault()
                                            e.stopPropagation()
                                            setRolling(job)
                                          }}
                                          className="absolute right-10 top-1/2 flex min-h-tap min-w-tap -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-[#9a3412] opacity-0 shadow-sm transition-opacity hover:bg-white focus:opacity-100 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                                          aria-label={`Not ready — roll ${labelOf(job.trade)} ${job.job_number}`}
                                          title="Not ready — roll to the next working day"
                                        >
                                          ↷
                                        </button>
                                      )}
                                      {!done && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.preventDefault()
                                          e.stopPropagation()
                                          unassignJob(job, sub.company_name)
                                        }}
                                        /* Hidden until hover/keyboard focus: it un-schedules real work
                                           and emails the sub a cancellation, so it should not sit
                                           permanently under a thumb. Positioned ABSOLUTE, not just
                                           opacity-0: a transparent element still occupies its 32px of
                                           flex layout, which was squeezing the chip text to 74px and
                                           truncating it anyway. Kept visible on touch devices
                                           (hover:none), where a landscape tablet renders the lg grid
                                           but has no hover to reveal it with. */
                                        className="absolute right-0 top-1/2 flex min-h-tap min-w-tap -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-[#57574f] opacity-0 shadow-sm transition-opacity hover:bg-white hover:text-red-600 focus:opacity-100 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                                        aria-label={`Remove ${labelOf(job.trade)} ${job.job_number} from schedule`}
                                        title="Remove from schedule"
                                      >
                                        ×
                                      </button>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Mobile: per-day list, one card per day, subs listed inside */}
                <div className="space-y-3 lg:hidden">
                  {windowDays.map((dateIso, dayIdx) => {
                    const isToday = dateIso === todayIso
                    const weekend = isWeekendISO(dateIso)
                    return (
                      <div
                        key={dateIso}
                        className={`rounded-lg border border-[#e5e3dc] ${weekend ? 'bg-[#f7f6f2]' : 'bg-white'}`}
                      >
                        <div
                          className={`flex items-center justify-between rounded-t-lg border-b border-[#e5e3dc] px-3 py-2 ${isToday ? 'bg-brand-100' : ''}`}
                        >
                          <div className="text-sm font-semibold text-[#2c2c2a]">{formatShortDate(dateIso)}</div>
                          {isToday && (
                            <span className="text-[10px] font-semibold uppercase text-brand-800">Today</span>
                          )}
                        </div>
                        <div className="divide-y divide-[#efeee8]">
                          {subs.map((sub) => {
                            const layout = subLayouts.get(sub.id)
                            const dayJobs = (layout?.items ?? []).filter(
                              (it) => dayIdx >= it.visStart && dayIdx < it.visStart + it.visSpan
                            )
                            const load = layout?.loadByDay[dayIdx] ?? 0
                            const busy = availability?.subs.get(sub.id)?.busyDates.has(dateIso) ?? false
                            return (
                              <div
                                key={sub.id}
                                role="button"
                                tabIndex={0}
                                onClick={() => handleCellClick(sub.id, dateIso)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    handleCellClick(sub.id, dateIso)
                                  }
                                }}
                                onDragOver={(e) => placingJob && e.preventDefault()}
                                onDrop={(e) => handleDrop(e, sub.id, dateIso)}
                                className={`flex min-h-[44px] w-full items-start gap-2 px-3 py-2 text-left ${placingJob ? 'cursor-pointer active:bg-brand-50' : ''}`}
                                style={busy ? BUSY_HATCH_STYLE : undefined}
                              >
                                <span
                                  className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: colorForSubId(sub.id) }}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-medium text-[#2c2c2a]">
                                    {sub.company_name}
                                    {load > 0 && (
                                      <span className="ml-2 text-xs font-normal text-[#57574f]">
                                        ({load} job{load === 1 ? '' : 's'})
                                      </span>
                                    )}
                                  </span>
                                  {busy && (
                                    <span className="block text-[10px] font-medium text-[#57574f]">
                                      Busy on their own calendar
                                    </span>
                                  )}
                                  {dayJobs.length === 0 ? (
                                    placingJob && (
                                      <span className="text-xs text-brand-700">
                                        Tap to place {labelOf(placingJob.trade)} · {placingJob.job_number} here
                                      </span>
                                    )
                                  ) : (
                                    <span className="mt-0.5 flex flex-wrap gap-1">
                                      {dayJobs.map(({ job }) => {
                                        const rsvp = availability?.rsvp[job.id] ?? null
                                        const rsvpGlyph = rsvp === 'accepted' ? '✓' : rsvp === 'declined' ? '✗' : null
                                        const rsvpText =
                                          rsvp === 'accepted'
                                            ? 'Sub accepted the invite'
                                            : rsvp === 'declined'
                                              ? 'Sub declined the invite'
                                              : rsvp === 'tentative'
                                                ? 'Sub marked the invite tentative'
                                                : rsvp === 'needsAction'
                                                  ? "Sub hasn't responded to the invite yet"
                                                  : null
                                        return (
                                          <span
                                            key={job.id}
                                            className="inline-flex min-h-[32px] items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs"
                                            style={{
                                              backgroundColor: `${colorForSubId(sub.id)}1f`,
                                              borderColor: colorForSubId(sub.id),
                                            }}
                                          >
                                            <Link
                                              href={`/ops/jobs/${job.job_id}#job-trades`}
                                              className="inline-flex min-h-tap items-center text-[#2c2c2a] hover:underline"
                                              onClick={(e) => e.stopPropagation()}
                                              title={rsvpText ?? undefined}
                                            >
                                              <span className="font-semibold">{labelOf(job.trade)}</span>
                                              {` · ${job.job_number}`}
                                              {job.customer_name ? ` · ${job.customer_name}` : ''}
                                              {job.install_days !== 1 ? ` · ${formatInstallDays(job.install_days)}` : ''}
                                              {job.status === 'completed' ? ' ✓' : ''}
                                              {rollEnabled && rolledLabel(job.roll_count) ? ` · ${rolledLabel(job.roll_count)}` : ''}
                                              {rsvpGlyph && (
                                                <span
                                                  aria-hidden="true"
                                                  className={`ml-0.5 ${rsvp === 'accepted' ? 'text-green-700' : 'text-red-700'}`}
                                                >
                                                  {rsvpGlyph}
                                                </span>
                                              )}
                                            </Link>
                                            {rollEnabled && job.can_roll && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation()
                                                  setRolling(job)
                                                }}
                                                className="flex min-h-tap min-w-tap shrink-0 items-center justify-center text-[#9a3412]"
                                                aria-label={`Not ready — roll ${labelOf(job.trade)} ${job.job_number}`}
                                              >
                                                ↷
                                              </button>
                                            )}
                                            {job.status !== 'completed' && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation()
                                                  unassignJob(job, sub.company_name)
                                                }}
                                                className="flex min-h-tap min-w-tap shrink-0 items-center justify-center text-[#57574f] hover:text-red-600"
                                                aria-label={`Remove ${labelOf(job.trade)} ${job.job_number}`}
                                              >
                                                ×
                                              </button>
                                            )}
                                          </span>
                                        )
                                      })}
                                    </span>
                                  )}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {rolling && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:px-4" role="dialog" aria-modal="true" aria-labelledby="roll-heading">
          <div className="max-h-[100dvh] w-full overflow-y-auto rounded-t-lg border border-[#e5e3dc] bg-white p-4 shadow-xl sm:max-w-md sm:rounded-lg">
            <p id="roll-heading" className="mb-1 text-base font-semibold text-[#2c2c2a]">
              Not ready — roll {labelOf(rolling.trade)} · {rolling.job_number}
            </p>
            <p className="mb-3 text-sm text-[#2c2c2a]">Moves to the crew&apos;s next working day. Why?</p>
            <RollChips busy={rollBusy} onPick={(r) => void rollJob(rolling, r)} />
            <button type="button" onClick={() => setRolling(null)} className="mt-3 min-h-[44px] w-full rounded-md border border-[#c9c7c0] bg-white px-3 text-sm font-medium text-[#2c2c2a]">
              Cancel
            </button>
          </div>
        </div>
      )}

      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="busy-confirm-heading"
        >
          <div className="w-full max-w-sm rounded-lg border border-amber-300 bg-white p-4 shadow-xl">
            <div className="mb-3 flex items-start gap-2">
              <span aria-hidden="true" className="text-lg leading-none text-amber-600">
                ⚠
              </span>
              <p id="busy-confirm-heading" className="text-sm font-semibold text-[#2c2c2a]">
                {pendingConfirm.subName} shows busy {formatBusyDatesList(pendingConfirm.busyDates)} on their own
                calendar.
              </p>
            </div>
            <p className="mb-4 text-xs text-[#57574f]">
              Their calendar is free/busy only and doesn&apos;t include work for other GCs — you can schedule
              anyway.
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="min-h-[44px] rounded-md border border-[#c9c7c0] bg-white px-3 text-sm font-medium text-[#2c2c2a] hover:bg-[#f2f1ee]"
              >
                Pick another day
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = pendingConfirm
                  setPendingConfirm(null)
                  if (p) performAssign(p.jobId, p.subId, p.dateIso, p.installDays)
                }}
                className="min-h-[44px] rounded-md bg-amber-700 px-3 text-sm font-semibold text-white hover:bg-amber-800"
              >
                Schedule anyway
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex max-w-xs items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg ${
              t.tone === 'success'
                ? 'border-green-300 bg-green-50 text-green-900'
                : t.tone === 'warning'
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-red-300 bg-red-50 text-red-900'
            }`}
          >
            <span className="flex-1">{t.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              className="shrink-0 text-current opacity-60 hover:opacity-100"
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
