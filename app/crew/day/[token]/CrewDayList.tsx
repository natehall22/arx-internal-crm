'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { CircleCheck, Navigation, OctagonX, Pause, Play, TriangleAlert } from 'lucide-react'
import { crewBtn, crewCard, crewCurrent } from '@/components/crew/ui'
import { formatDateWeekday } from '@/lib/format'
import { directionsHref } from '@/lib/route-order'
import { MY_DAY_TOKEN_PREFIX, SKIP_REASONS, SKIP_REASON_LABELS, type SkipReason, type StepResultOption } from '@/lib/service-plans'
import { unchecked, type ChecklistItem } from '@/lib/visit-checklist'
import { formatCents } from '@/lib/format'
import { QrCode } from '@/components/ui/QrCode'
import type { RollReason } from '@/lib/work-order-rolls'
import type { CrewMoney } from '@/lib/visit-collections'
import { CrewPhotoButtons } from './CrewPhotoButtons'
import { DayClockCard } from '@/components/time/DayClockCard'
import { clockTime, useClock, usePresence, type ClockState } from '@/components/time/useClock'
import CrewScoreboardCard from '@/components/crew/CrewScoreboardCard'
import type { Scoreboard } from '@/lib/crew-incentives-db'
import { beforeYouText } from '@/lib/before-you'
import { CANT_FINISH_ROLL_REASON, durationText, flowStopsOf, loadList, sideBySideGroup, type CantFinishReason, type FlowStop } from '@/lib/crew-flow'
import { newTapId as newOutboxTapId, setOutboxGate, setOutboxOwner, useTimeClockQueue } from '@/lib/time-clock-queue'
import { UPLOADED_EVENT as CREW_PHOTO_UPLOADED, crewPhotosBusy, flushCrewPhotos, queueCrewPhotos, useCrewPhotoQueue } from '@/lib/crew-photo-queue'
import { applyJobChecklistOverlay, applyVisitOverlay, crewDayOverlay, offlineNote, overlayItems } from '@/lib/crew-offline'
import { calendarDateYmdInTimezone } from '@/lib/scheduling-prompt'
import { CHECKLIST_PHOTO_TAG_PREFIX, checklistBlocker, checklistPhotoTag, type ChecklistRow } from '@/lib/job-checklist'
import JobChecklistCard, { CheckRow, type CrewChecklistRow } from './JobChecklistCard'
import { forgetCrewPage, registerCrewServiceWorker } from '@/lib/service-worker-scope'
import CrewOutboxBanner from './CrewOutboxBanner'
import { ROLL_REASONS, type RollReason as RollReasonKey } from '@/lib/work-order-rolls'
import type { CrewProjectStop } from '@/lib/crew-day-projects'
import type { CrewDrawing } from '@/lib/files/drawings'
import { formatDate as formatCalendarDay } from '@/lib/format'
import type { CrewLotItems } from '@/lib/lot-work'
import LotAddItems from './LotAddItems'
import AfterPhotosChecklist from './AfterPhotosChecklist'
import { afterPhotosRefusal } from '@/lib/after-photos'
import { REQUIRED_FINAL_PHOTO_TAGS } from '@/lib/final-photo-tags'
import EndDayCard from './EndDayCard'
import FinishSheet, { type FinishInput } from './FinishSheet'
import LoadListCard from './LoadListCard'
import BeforeYouRollCard from './BeforeYouRollCard'
import type { CrewFleetView } from '@/lib/equipment-logs-db'
import StopProblemSheet, { type ProblemInput } from './StopProblemSheet'
import CrewRunSheetBox from '@/components/crew/CrewRunSheetBox'
import { EmergencyBadge } from '@/components/schedule/EmergencyBadge'
import type { CrewRunSheet } from '@/lib/job-run-sheet'

export type CrewDayVisit = {
  id: string
  /** The day it is booked on (a roll is compare-and-set against it). */
  scheduledDate?: string
  planName: string
  address: string | null
  lat: number | null
  lng: number | null
  accessNotes: string | null
  status: string
  skipReason: string | null
  photoCount: number
  routePosition: number | null
  /** A follow-on step's result options (empty = just "done"). */
  resultOptions: StepResultOption[]
  /** What the office wrote for the crew about this visit. */
  officeNotes: string | null
  /** The services sold, with what has been checked (empty = nothing to check). */
  checklist: ChecklistItem[]
  /** What the customer still owes, when anything (never a price line). */
  money: CrewMoney | null
  /** Times this visit was rolled to a later day. */
  rolls?: number
  /** "8:00 AM – 10:00 AM" when the office set an arrival window (company clock); absent = any time. */
  arrive?: string | null
  /** An Emergency call (red badge). */
  emergency?: boolean
}

/** Money tap state for the visit whose panel is open. */
type MoneyPanel = { id: string; kind: 'collect' | 'qr'; method: 'cash' | 'check'; amount: string; checkNumber: string; qrUrl: string | null; tapId: string }

const newTapId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(36).slice(2)}`)

/** How long a one-tap skip waits (with Undo) before it is sent. */
const UNDO_MS = 6000

/** How often an open page re-checks that its link still works (and wipes itself if not). */
const RECHECK_MS = 5 * 60_000


const btn = crewBtn

/**
 * Field UI for one crew's day: big targets, dark text on a light ground (readable in sun), one visit per card in stop
 * order. Done can carry photos; Skip needs a reason. Talks only to /api/crew/day/<token>/…
 */
/** "Lot 14 + Lot 15": the community is on each card, so it is only repeated here when the lots don't share one. */
export function togetherText(labels: string[]): string {
  const parts = labels.map((l) => l.split(' · '))
  const same = parts.every((p) => p.slice(1).join() === parts[0].slice(1).join())
  return (same ? parts.map((p) => p[0]) : labels).join(' + ')
}

/** The one plain line before the first job start when the company flags starts away from the lot (the phone's location is sent with Start job). */
export function startLocationNote(locateStarts: boolean | undefined, anyRunning: boolean): string | null {
  return locateStarts && !anyRunning ? 'Your location is checked when you start a job.' : null
}

export default function CrewDayList({
  token,
  crewName,
  companyName,
  today,
  visits: initial,
  projects = [],
  pallets = {},
  lotItems = {},
  afterTags: initialAfterTags = {},
  clock: initialClock = null,
  onTheWay = false,
  scoreboard = null,
  officeNote = null,
  tomorrow = null,
  lookVars = null,
  runSheets = {},
  rememberedCrew = [],
  workedToday = [],
  palletsLoaded = { ready: false, value: null },
  renderedAt = '',
  timeZone = 'UTC',
  viewerId = null,
  checklists = {},
  drawings = {},
  fleet = null,
}: {
  token: string
  crewName: string
  companyName: string
  today: string
  visits: CrewDayVisit[]
  /** Project work today for a crew that clocks in (lib/crew-day-projects.ts): clock, directions, and the trade's photo / notes link. */
  projects?: CrewProjectStop[]
  /** Pallets sold / used per lot job id (a count only). A job missing here is not a lot, or the database update is not applied: no field. */
  pallets?: Record<string, { sold: number; used: number | null; note: string | null }>
  /** "Add item" per lot job id (lib/lot-work-db.ts loadCrewLotItems): names / units to pick from and this crew's own lines. Never a price. */
  lotItems?: Record<string, CrewLotItems>
  /** "Required after photos": per OPEN lot stop / service visit the company requires them on (key present = gated), the angles already uploaded. */
  afterTags?: Record<string, string[]>
  /** The crew's time clock (only when the company uses it AND this crew clocks in; subs never get one). */
  clock?: ClockState | null
  /** The company emails the customer when the crew taps "On my way" (Settings → Customer messages). */
  onTheWay?: boolean
  /** This crew's bonuses this week (only when the company turned crew incentives on; never another crew's). */
  scoreboard?: Scoreboard | null
  /** The office's note to this crew for today (the same words the printed sheet carries). */
  officeNote?: string | null
  /** One collapsed line about tomorrow (lib/crew-tomorrow.ts); null = nothing booked or the read failed. */
  tomorrow?: string | null
  /** The company's look as CSS variables (lib/company-look-server.ts loadOrgLookStyle); null = Plain, which renders as before. */
  lookVars?: Record<string, string> | null
  /** The office's run sheet per project job id (notes + scope counts; never prices). Lot work lines are merged in as scope by the page. */
  runSheets?: Record<string, CrewRunSheet>
  /** Who worked with this crew on its last working day: ticked for Start day (leads always). Empty = everyone. */
  rememberedCrew?: string[]
  /** Stops that already have closed job time today (server): out of the way unless a clock runs on them. */
  workedToday?: string[]
  /** "Pallets loaded on truck" today (ready = the database update is applied). */
  palletsLoaded?: { ready: boolean; value: number | null }
  /** When the server read this day (ISO). A page opened from the phone's saved copy says "Offline — showing the day as of …". */
  renderedAt?: string
  /** The company's time zone (times shown to the crew). */
  timeZone?: string
  /** My day only: the signed-in person (their taps and saved page are theirs alone on a shared phone). Null on a texted link. */
  viewerId?: string | null
  /** Each project job's checklist (lib/job-checklist-db.ts loadJobChecklists), by job id. Missing = no checklist (or the database update is not in). */
  checklists?: Record<string, ChecklistRow[]>
  /** Fleet "Before you roll" (company switch `equipment`): this crew's rig and machines vs what today's stops need. Null = no card. */
  fleet?: CrewFleetView | null
  /** The current Drawings and Permit set per project job id (lib/files/drawings.ts): titles and revision dates only, never a price. */
  drawings?: Record<string, CrewDrawing[]>
}) {
  const [baseVisits, setVisits] = useState<CrewDayVisit[]>(() => initial.map((v) => ({ ...v, checklist: v.checklist ?? [] })))
  // ---- No signal (lib/crew-offline.ts): the server's day + every tap still on the phone or sent since this page was read ----
  const [mounted, setMounted] = useState(false)
  const [openedAt, setOpenedAt] = useState(0)
  const [online, setOnline] = useState(true)
  useEffect(() => {
    setMounted(true)
    setOpenedAt(Date.now())
    setOnline(navigator.onLine !== false)
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    // My day: this phone's signed-in person sends their own waiting taps (another lead's wait for that lead).
    if (viewerId) setOutboxOwner(viewerId)
    void registerCrewServiceWorker(viewerId)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [viewerId])
  const enqueue = useTimeClockQueue((s) => s.enqueue)
  const pendingAll = useTimeClockQueue((s) => s.pending)
  const sentAll = useTimeClockQueue((s) => s.sent)
  // Empty until mounted: the server never saw the phone's outbox (no hydration mismatch).
  const outboxMine = useMemo(() => (mounted ? overlayItems(pendingAll, sentAll, token, renderedAt, viewerId) : []), [mounted, pendingAll, sentAll, token, renderedAt, viewerId])
  const overlay = useMemo(() => crewDayOverlay(outboxMine, token), [outboxMine, token])
  const photoQ = useCrewPhotoQueue()
  /** Photos that reached the server since this page was read (a queued photo counts as taken until then). */
  const [photosUp, setPhotosUp] = useState<Record<string, number>>({})
  // A stop's Done waits in the outbox while that stop's photos are still uploading (the server checks the required ones).
  useEffect(
    () =>
      setOutboxGate(async (key) => {
        if (!key.startsWith('photos:')) return false
        const busy = await crewPhotosBusy(key.slice('photos:'.length))
        if (busy) void flushCrewPhotos()
        return busy
      }),
    []
  )
  /** A skip waiting out its Undo seconds (not in the outbox yet). */
  const [draftSkip, setDraftSkip] = useState<{ id: string; reason: string } | null>(null)
  const visits = useMemo<Array<CrewDayVisit & { resultLabel?: string }>>(
    () =>
      baseVisits.map((v) => {
        if (draftSkip?.id === v.id && v.status === 'scheduled') return { ...v, status: 'skipped', skipReason: draftSkip.reason, accessNotes: null }
        const o = overlay.visits[v.id]
        const next = applyVisitOverlay(v, o)
        const label = o?.result ? v.resultOptions.find((r) => r.key === o.result)?.label : undefined
        const added = (photosUp[v.id] ?? 0) + (photoQ.byStop[v.id]?.count ?? 0)
        return { ...next, photoCount: v.photoCount + added, ...(label ? { resultLabel: label } : {}) }
      }),
    [baseVisits, draftSkip, overlay, photosUp, photoQ.byStop]
  )
  const [busy, setBusy] = useState<string | null>(null)
  /** One save at a time across the whole page (money, texts, photos, Done): a second tap while one is out is refused, never doubled. */
  const errorRef = useRef<HTMLParagraphElement>(null)
  const actInFlight = useRef(false)
  function claim(id: string): boolean {
    if (actInFlight.current) {
      setError('Wait — saving the other stop. Try again in a moment.')
      return false
    }
    actInFlight.current = true
    setBusy(id)
    setError(null)
    return true
  }
  function release() {
    actInFlight.current = false
    setBusy(null)
  }
  const [afterTags, setAfterTags] = useState<Record<string, string[]>>(initialAfterTags)
  /** Checklist photo items uploaded since this page was read, per stop (their item keys). */
  const [checklistPhotosUp, setChecklistPhotosUp] = useState<Record<string, string[]>>({})
  const stopsDone = useMemo(() => new Set(overlay.stopsDone), [overlay])
  /** A gated stop's angles: on the server, uploaded since, or still on the phone (a queued photo counts as taken). */
  const tagsFor = (id: string): string[] | undefined => {
    const have = afterTags[id]
    if (!have) return undefined
    const queued = photoQ.byStop[id]?.tags ?? []
    return Array.from(new Set([...have, ...queued]))
  }
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ stopId: string; tag: string | null }>).detail
      if (!d?.stopId) return
      setPhotosUp((m) => ({ ...m, [d.stopId]: (m[d.stopId] ?? 0) + 1 }))
      if (d.tag?.startsWith(CHECKLIST_PHOTO_TAG_PREFIX)) setChecklistPhotosUp((m) => ({ ...m, [d.stopId]: [...(m[d.stopId] ?? []), d.tag!.slice(CHECKLIST_PHOTO_TAG_PREFIX.length)] }))
      if (d.tag) setAfterTags((m) => (m[d.stopId] && !m[d.stopId].includes(d.tag!) ? { ...m, [d.stopId]: [...m[d.stopId], d.tag!] } : m))
    }
    window.addEventListener(CREW_PHOTO_UPLOADED, on)
    return () => window.removeEventListener(CREW_PHOTO_UPLOADED, on)
  }, [])
  // Photos finished uploading: a Done waiting on them can go now.
  useEffect(() => {
    void useTimeClockQueue.getState().flush()
  }, [photoQ.byStop])
  /** Stops this crew rolled away today (waiting on the phone or sent): they now sit on a later day, so they leave this list. */
  const rolledAway = useMemo(() => new Set(overlay.rolled), [overlay])
  const [error, setError] = useState<string | null>(null)
  // A new error scrolls into view (it sits at the top of the page, the tap was far below); it never floats over a field being typed in.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [error])
  const [skipping, setSkipping] = useState<{ id: string; reason: SkipReason | ''; notes: string } | null>(null)
  /** The one panel open under the next stop: Finish job, Can't finish, Skip / Problem. */
  const [mode, setMode] = useState<{ id: string; kind: 'finish' | 'cant' | 'problem' } | null>(null)
  /** Stops finished on this phone today (kept across a reload: a stop with no server "done" — no photo rule, a sub — stays out of the way). */
  const finishedKey = `crew-flow:${token.slice(0, 12)}:${today}`
  const [finished, setFinished] = useState<Set<string>>(new Set())
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(finishedKey)
      if (raw) setFinished(new Set(JSON.parse(raw) as string[]))
    } catch {
      /* private mode: this session only */
    }
  }, [finishedKey])
  const markFinished = (id: string) =>
    setFinished((f) => {
      const n = new Set(f).add(id)
      try {
        window.localStorage.setItem(finishedKey, JSON.stringify(Array.from(n)))
      } catch {
        /* private mode */
      }
      return n
    })
  const palletsUsed = useMemo<Record<string, number | null>>(() => {
    const m: Record<string, number | null> = Object.fromEntries(Object.entries(pallets).map(([k, v]) => [k, v.used]))
    for (const [stopId, n] of Object.entries(overlay.pallets)) {
      const jobId = projects.find((p) => p.id === stopId)?.jobId
      if (jobId) m[jobId] = n
    }
    return m
  }, [pallets, overlay, projects])
  const loaded = overlay.loaded !== undefined ? overlay.loaded : palletsLoaded.value
  const [loadPin, setLoadPin] = useState<boolean | null>(null)
  const [dayEnded, setDayEnded] = useState(false)
  // 0 until mounted: the server and the phone never render different minutes (no hydration mismatch).
  const [now, setNow] = useState(0)
  useEffect(() => {
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  const [panel, setPanel] = useState<MoneyPanel | null>(null)
  const [payNote, setPayNote] = useState<Record<string, string>>({})
  const [dead, setDead] = useState(false)
  // A skip waits a few seconds so a wrong tap can be undone; it is sent at once if the page is closed or hidden.
  const pendingSkip = useRef<{ id: string; body: Record<string, unknown>; label: string; timer: number } | null>(null)
  const [undoFor, setUndoFor] = useState<string | null>(null)
  // "On my way" answers per visit (what the customer was told).
  const [told, setTold] = useState<Record<string, string>>({})
  // Hooks run either way; with no clock the endpoint is never called (the empty state renders nothing).
  const clock = useClock(`/api/crew/day/${token}/clock`, {
    tapperKey: token.slice(0, 12),
    initial: initialClock ?? { ready: true, people: [], equipment: [], equipmentChoices: [], finishQuestions: [], captureLocation: false, timeZone: 'UTC' },
  })
  const [present, setPresent] = usePresence(clock, rememberedCrew)
  const clockOn = !!initialClock && initialClock.people.length > 0
  const visitBase = (id: string) => `/api/crew/day/${token}/visits/${id}`
  // A replaced or expired link must not keep showing addresses and gate codes on a phone that still has the page open:
  // re-check on focus, on return to the tab / back-forward cache, and every few minutes; wipe everything when it's dead.
  const recheck = useCallback(async () => {
    // A signed-in lead's My day (`me.<crew>`): freshen the session first (the same call as SessionKeepalive).
    const mine = token.startsWith(MY_DAY_TOKEN_PREFIX)
    if (mine) await fetch('/api/auth/refresh', { method: 'POST' }).catch(() => null)
    const res = await fetch(`/api/crew/day/${token}/status`, { cache: 'no-store' }).catch(() => null)
    if (!res) return // no signal: keep what is on screen until we know
    const out = (await res.json().catch(() => ({}))) as { active?: boolean; signedOut?: boolean }
    if (res.ok && out.active === true) return
    // Still signed out: sign in again and come back here (never the dead-link text). The saved copy is forgotten first.
    if (mine && out.signedOut) {
      await forgetCrewPage(window.location.href, viewerId)
      return void window.location.assign('/login?next=%2Fmy-day')
    }
    if (pendingSkip.current) window.clearTimeout(pendingSkip.current.timer)
    pendingSkip.current = null
    setDraftSkip(null)
    void forgetCrewPage(window.location.href, viewerId)
    setVisits([])
    setSkipping(null)
    setMode(null)
    setPanel(null)
    setUndoFor(null)
    setDead(true)
  }, [token, viewerId])
  useEffect(() => {
    const onShow = () => void recheck()
    const onVisible = () => document.visibilityState === 'visible' && void recheck()
    window.addEventListener('focus', onShow)
    window.addEventListener('pageshow', onShow)
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(onShow, RECHECK_MS)
    return () => {
      window.removeEventListener('focus', onShow)
      window.removeEventListener('pageshow', onShow)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [recheck])

  const base = useCallback((id: string) => `/api/crew/day/${token}/visits/${id}`, [token])

  /** The waiting skip goes into the outbox now (saved on the phone at once; it sends when there is signal). */
  const flushSkip = useCallback(() => {
    const p = pendingSkip.current
    if (!p) return
    pendingSkip.current = null
    window.clearTimeout(p.timer)
    setUndoFor((u) => (u === p.id ? null : u))
    enqueue(base(p.id), { ...p.body, at: new Date().toISOString() }, undefined, { label: p.label })
    setDraftSkip((d) => (d?.id === p.id ? null : d))
  }, [base, enqueue])
  useEffect(() => {
    const onHide = () => flushSkip()
    const onVisibility = () => document.visibilityState === 'hidden' && onHide()
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [flushSkip])

  function skipNow(v: CrewDayVisit, reason: SkipReason, notes: string) {
    flushSkip() // one waiting skip at a time
    setSkipping(null)
    setError(null)
    setDraftSkip({ id: v.id, reason })
    // The tap id is fixed now: a resend (or a second tap) is one skip.
    pendingSkip.current = { id: v.id, body: { action: 'skip', reason, notes, tapId: newOutboxTapId() }, label: `${labelOf(v.id)} skipped`, timer: window.setTimeout(() => flushSkip(), UNDO_MS) }
    setUndoFor(v.id)
  }

  function undoSkip() {
    const p = pendingSkip.current
    if (!p) return
    window.clearTimeout(p.timer)
    pendingSkip.current = null
    setDraftSkip(null)
    setUndoFor(null)
  }

  const dateLabel = formatDateWeekday(today)


  /**
   * "Not ready — roll": the stop moves to the crew's next working day (server picks the day); the office sees the reason.
   * Into the outbox (the stop leaves the list at once); returns the tap id so the clock stop can follow only a roll that went through.
   */
  function rollStop(id: string, from: string | undefined, label: string, reason: RollReason | null, problem?: Record<string, unknown>): string {
    return enqueue(`/api/crew/day/${token}/roll`, { id, from: from ?? today, reason, ...(problem ? { problem } : {}), at: new Date().toISOString() }, undefined, { label: `${label} rolled` })
  }

  /** When each stop's Done was last tapped: a second tap within a few seconds is the same Done (one Done, one clock move). */
  const doneTapped = useRef(new Map<string, number>())
  const firstDoneTap = (id: string): boolean => {
    const last = doneTapped.current.get(id)
    if (last && Date.now() - last < 3000) return false
    doneTapped.current.set(id, Date.now())
    return true
  }

  /** A visit's Done: into the outbox with the tap time; it waits for that visit's photos to upload first. */
  function act(id: string, body: Record<string, unknown>, label: string): boolean {
    if (actInFlight.current) return false
    setError(null)
    enqueue(base(id), { ...body, at: new Date().toISOString() }, undefined, { waitFor: `photos:${id}`, label })
    return true
  }

  /** One tap on a service: shows at once (from the outbox), saves when there is signal; a refusal drops it and the banner says so. */
  function toggleLine(v: CrewDayVisit, label: string, done: boolean) {
    setError(null)
    enqueue(`${base(v.id)}/checklist`, { label, done, at: new Date().toISOString() }, undefined, { label: `${label} ${done ? 'checked' : 'unchecked'}` })
  }

  async function payLink(v: CrewDayVisit, mode: 'text' | 'qr') {
    if (!claim(v.id)) return
    const res = await fetch(`${base(v.id)}/pay-link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; message?: string; url?: string; amountCents?: number; status?: string }
    release()
    if (res && res.status === 404) return void recheck()
    if (mode === 'qr') {
      if (!res || !res.ok || !out.url) return setError(out.error || 'No signal? Try again in a moment.')
      // The link pays ONE invoice (the oldest open one): say that invoice's amount, not everything the customer owes.
      return setPanel({ id: v.id, kind: 'qr', method: 'cash', amount: typeof out.amountCents === 'number' ? formatCents(out.amountCents) : '', checkNumber: '', qrUrl: out.url, tapId: '' })
    }
    if (!res) return setError('No signal? Try again in a moment.')
    if (res.ok) return setPayNote((n) => ({ ...n, [v.id]: out.message || 'Pay link texted to the customer.' }))
    // The text could not go (no OK to text, texting hours, …): say why and hand over the QR code instead.
    setPayNote((n) => ({ ...n, [v.id]: `${out.message || out.error || 'The text could not be sent.'} Use the QR code instead.` }))
    void payLink(v, 'qr')
  }

  async function saveCollection(v: CrewDayVisit, p: MoneyPanel) {
    if (!claim(v.id)) return
    const body = { amount: p.amount, method: p.method, checkNumber: p.method === 'check' ? p.checkNumber : undefined, tapId: p.tapId }
    const res = await fetch(`${base(v.id)}/collect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; money?: CrewMoney }
    release()
    if (!res || !res.ok) {
      if (res && res.status === 404) void recheck()
      return setError(out.error || 'No signal? Try again in a moment.')
    }
    setVisits((vs) => vs.map((x) => (x.id === v.id ? { ...x, money: out.money ?? null } : x)))
    setPanel(null)
    setPayNote((n) => ({ ...n, [v.id]: 'Saved. The office will confirm it.' }))
  }

  async function onMyWay(id: string) {
    if (!claim(id)) return
    const res = await fetch(`${base(id)}/on-the-way`, { method: 'POST' }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { message?: string; error?: string }
    release()
    if (!res || !res.ok) {
      if (res && res.status === 404) void recheck()
      setError(out.message || out.error || 'No signal? Try again in a moment.')
      return
    }
    setTold((t) => ({ ...t, [id]: out.message || 'Customer told you’re on the way' }))
  }

  /** A visit's photos: saved on the phone first, uploaded when there is signal (lib/crew-photo-queue.ts). */
  async function onPhotos(id: string, files: File[]) {
    if (files.length === 0) return
    const n = await queueCrewPhotos(id, `${base(id)}/photos`, files, null).catch(() => 0)
    if (n === 0) setError('Couldn’t save the photo on this phone. Try again.')
  }

  // ---- The day in route order (the sheet's numbering), with what is out of the way ----
  const people = useMemo(() => clock.state?.people ?? [], [clock.state])
  const running = useMemo(() => {
    const set = new Set<string>()
    if (clockOn) for (const p of people) if (p.open) for (const id of p.open.workOrderIds?.length ? p.open.workOrderIds : [p.open.workOrderId]) if (id) set.add(id)
    return set
  }, [clockOn, people])
  const liveVisits = visits.filter((v) => !rolledAway.has(v.id))
  const liveProjects = projects.filter((p) => !rolledAway.has(p.id))
  const flow: FlowStop[] = useMemo(
    () =>
      flowStopsOf(
        liveVisits,
        liveProjects.map((p) => ({ ...p, status: stopsDone.has(p.id) ? 'completed' : p.status })),
        { running, worked: new Set([...workedToday, ...Array.from(finished)]) }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visits, projects, rolledAway, stopsDone, running, finished, workedToday]
  )
  const numberOf = useMemo(() => new Map(flow.map((s) => [s.id, s.position])), [flow])
  const group = sideBySideGroup(flow)
  const groupIds = new Set(group.map((s) => s.id))
  const upNext = flow.filter((s) => !s.closed && !groupIds.has(s.id))
  const doneStops = flow.filter((s) => s.closed)
  const visitOf = (id: string) => visits.find((v) => v.id === id)
  const projectOf = (id: string) => projects.find((p) => p.id === id)
  const labelOf = (id: string): string => {
    const pr = projectOf(id)
    if (pr) return pr.lot ?? `${pr.tradeLabel}${pr.address ? ` — ${pr.address}` : ''}`
    const v = visitOf(id)
    return `Stop ${numberOf.get(id) ?? ''}${v?.address ? ` — ${v.address}` : ''}`
  }
  /** When the job clock started on a stop (earliest person there); null = not running. */
  const startedAt = (id: string): string | null =>
    people.filter((p) => p.open && (p.open.workOrderId === id || p.open.workOrderIds?.includes(id))).reduce<string | null>((a, p) => (!a || p.open!.startedAt < a ? p.open!.startedAt : a), null)
  const onBreakAt = (id: string) => people.some((p) => p.onBreak && p.open && (p.open.workOrderId === id || p.open.workOrderIds?.includes(id)))
  /** With no clock (a sub, or a company without the time clock) a stop opens straight into its work: there is no job clock to start. */
  const isRunning = (id: string) => !clockOn || running.has(id)

  // Load list: every job stop's crew scope once per job (lib/crew-flow.ts loadList). Counts only.
  const loadItems = useMemo(() => {
    const jobs = Array.from(new Set(projects.map((p) => p.jobId)))
    return loadList(jobs.map((j) => runSheets[j]?.scope ?? []))
  }, [projects, runSheets])
  const lotJobsToday = Array.from(new Set(projects.filter((p) => pallets[p.jobId]).map((p) => p.jobId)))
  const usedToday = lotJobsToday.length ? lotJobsToday.reduce((t, j) => t + (palletsUsed[j] ?? 0), 0) : null

  // ---- Taps ----
  /** Start job: the job clock for that stop (or the side-by-side lots), starting the day first when nobody's day is running. */
  async function startJob(ids: string[]) {
    setError(null)
    await flushSkip()
    if (!clockOn) return
    const pick = present.length ? present : people.map((p) => p.userId)
    if (pick.length === 0) return setError('Check who is working first (Crew · Change at the top).')
    // Day first does this on the server with the same tap; otherwise the day is started here, in order, before the job.
    if (!clock.state?.dayFirst) {
      const idle = pick.filter((id) => !people.find((p) => p.userId === id)?.shift)
      if (idle.length) void clock.tap('day_start', { userIds: idle })
    }
    void clock.tap('clock_in', ids.length > 1 ? { userIds: pick, workOrderId: ids[0], workOrderIds: ids } : { userIds: pick, workOrderId: ids[0] })
  }

  /** The job clock leaves this stop: lots still worked side by side keep a clock (re-split from now); otherwise the crew drives on (paid). */
  async function stopClockAt(id: string, after?: string) {
    if (!clockOn || !running.has(id)) return
    const ids = await clock.latestOpen(id)
    if (ids.length === 0) return
    const shared = people.find((p) => p.open?.workOrderIds?.includes(id))?.open?.workOrderIds ?? []
    const rest = shared.filter((x) => x !== id && !finished.has(x) && !stopsDone.has(x))
    const opts = after ? { after } : {}
    if (rest.length > 0) void clock.tap('clock_in', rest.length > 1 ? { userIds: ids, workOrderId: rest[0], workOrderIds: rest } : { userIds: ids, workOrderId: rest[0] }, opts)
    else void clock.tap('clock_out', { userIds: ids, forTravel: true }, opts)
  }

  /**
   * Done on a job stop: pallets (the one pallets writer), the stop done (photo rule on; it waits for the stop's photos to upload),
   * then the clock leaves and the next stop opens. All into the outbox in that order, with no signal too.
   */
  async function finishProject(p: CrewProjectStop, input: FinishInput): Promise<boolean> {
    if (!firstDoneTap(p.id) || !claim(p.id)) return false
    try {
      const at = new Date().toISOString()
      if (pallets[p.jobId] && input.used !== '') enqueue(`/api/crew/day/${token}/pallets`, { id: p.id, used: input.used, note: input.note, at }, undefined, { label: `${labelOf(p.id)} pallets` })
      if (afterTags[p.id] && p.status !== 'completed') enqueue(`/api/crew/day/${token}/stops/${p.id}/done`, { at }, undefined, { waitFor: `photos:${p.id}`, label: `${labelOf(p.id)} done` })
    } finally {
      release()
    }
    markFinished(p.id)
    setMode(null)
    await stopClockAt(p.id)
    return true
  }

  /** Done on a visit: the visit's own done (result for a step visit, note), then the clock leaves and the next stop opens. */
  async function finishVisit(v: CrewDayVisit, input: FinishInput): Promise<boolean> {
    if (!firstDoneTap(v.id)) return false
    const ok = act(v.id, { action: 'done', ...(input.result ? { result: input.result } : {}), ...(input.note ? { notes: input.note } : {}) }, `${labelOf(v.id)} done`)
    if (!ok) return false
    setMode(null)
    await stopClockAt(v.id)
    return true
  }

  /** Can't finish / Skip-Problem: keep what was laid, stop the clock, move the stop to the next working day (roll) and tell the office. */
  async function reportProblem(id: string, kind: 'cant' | 'problem', input: ProblemInput): Promise<boolean> {
    const p = projectOf(id)
    const v = visitOf(id)
    if (!claim(id)) return false
    let rollId = ''
    try {
      if (p && kind === 'cant' && pallets[p.jobId] && input.palletsSoFar !== '') enqueue(`/api/crew/day/${token}/pallets`, { id: p.id, used: input.palletsSoFar, note: input.note, at: new Date().toISOString() }, undefined, { label: `${labelOf(id)} pallets` })
      if (input.photo) {
        const photoBase = p ? photoBaseOf(p) : `${visitBase(id)}/photos`
        if (photoBase) await queueCrewPhotos(id, photoBase, [input.photo], p ? 'other_final' : null).catch(() => setError('The photo didn’t save on this phone. The problem is still sent.'))
      }
      // The roll goes into the outbox (the stop leaves the list at once); the clock stop rides AFTER it: if the roll is refused
      // (already moved), the clock stop is not sent either, the stop comes back and the banner says so.
      const reason: RollReasonKey | null = kind === 'cant' ? CANT_FINISH_ROLL_REASON[input.reason as CantFinishReason] ?? 'other' : (ROLL_REASONS as readonly string[]).includes(input.reason) ? (input.reason as RollReasonKey) : 'other'
      rollId = rollStop(id, p?.scheduledDate ?? v?.scheduledDate, labelOf(id), reason, {
        kind: kind === 'cant' ? 'cant_finish' : 'problem',
        reason: input.reason,
        palletsSoFar: input.palletsSoFar === '' ? null : input.palletsSoFar,
        note: input.note || null,
      })
    } finally {
      release()
    }
    await stopClockAt(id, rollId)
    setMode(null)
    return true
  }

  async function endDay() {
    if (!clockOn) return setDayEnded(true)
    const ids = await clock.latestOnClock()
    if (ids.length) void clock.tap('day_end', { userIds: ids })
    setDayEnded(true)
  }

  const stopRefs = useRef<Record<string, HTMLLIElement | null>>({})
  const firstRunning = flow.find((s) => running.has(s.id)) ?? null
  const crewSeconds = people.reduce((t, p) => t + (p.paidTodaySeconds ?? 0), 0)
  // "started 12:02 PM" under the title (who, only when it isn't the whole crew). An old clock is the day card's yellow box instead.
  const onDay = clockOn ? people.filter((p) => p.shift) : []
  const dayStart = onDay.reduce<string | null>((a, p) => (!a || p.shift!.startedAt < a ? p.shift!.startedAt : a), null)
  const startedText =
    dayStart && !onDay.some((p) => p.shiftLate)
      ? `${onDay.every((p) => p.onBreak) ? 'on break · ' : ''}started\u00a0${clockTime(dayStart, clock.state?.timeZone ?? 'UTC').replace(/\s/g, '\u00a0')}${onDay.length < people.length ? ` (${onDay.map((p) => p.name).join(', ')})` : ''}`
      : null

  // ---- Pieces of a stop card ----
  const photoBaseOf = (p: CrewProjectStop) => (p.photoLinkPath ? `/api/crew${p.photoLinkPath.replace(/^\/crew/, '')}/photos` : null)

  /** The job's checklist as this phone shows it: the server's list + waiting ticks / signatures + photos still on the phone or sent since. */
  function jobChecklistOf(p: CrewProjectStop): CrewChecklistRow[] | null {
    const base = checklists[p.jobId]
    if (!base || base.length === 0) return null
    const keys = new Set<string>()
    for (const s of projects.filter((x) => x.jobId === p.jobId)) {
      for (const t of photoQ.byStop[s.id]?.tags ?? []) if (t.startsWith(CHECKLIST_PHOTO_TAG_PREFIX)) keys.add(t.slice(CHECKLIST_PHOTO_TAG_PREFIX.length))
      for (const k of checklistPhotosUp[s.id] ?? []) keys.add(k)
    }
    return applyJobChecklistOverlay(base, overlay.jobChecklist[p.jobId], keys)
  }

  function jobChecklistBlock(p: CrewProjectStop) {
    const items = jobChecklistOf(p)
    if (!items) return null
    const url = `/api/crew/day/${token}/jobs/${p.jobId}/checklist`
    const photoBase = photoBaseOf(p)
    return (
      <JobChecklistCard
        items={items}
        photoBase={photoBase}
        onTick={(label, done) => {
          setError(null)
          enqueue(url, { action: 'tick', label, done, at: new Date().toISOString() }, undefined, { label: `${label} ${done ? 'checked' : 'unchecked'}` })
        }}
        onPhoto={(label, file) => {
          if (photoBase) void queueCrewPhotos(p.id, photoBase, [file], checklistPhotoTag(label)).catch(() => setError('Couldn’t save the photo on this phone. Try again.'))
        }}
        onSign={(label, name, signature) => {
          setError(null)
          enqueue(url, { action: 'signoff', label, name, signature, at: new Date().toISOString() }, undefined, { label: `${label} signed` })
        }}
      />
    )
  }

  /** Drawings: the job's current drawings and permit set, one tap each (opens the PDF / picture in the phone's viewer). */
  function drawingsBox(p: CrewProjectStop | undefined) {
    const list = p ? drawings[p.jobId] : undefined
    if (!p || !list?.length) return null
    return (
      <div className="mt-3 rounded-ui border border-surface-line bg-white px-3 py-2" data-testid="crew-drawings">
        <p className="text-base font-bold">Drawings</p>
        <ul className="mt-1 flex flex-col gap-1">
          {list.map((d) => (
            <li key={d.id}>
              <a
                href={`/api/crew/day/${encodeURIComponent(token)}/jobs/${encodeURIComponent(p.jobId)}/drawings/${encodeURIComponent(d.id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[52px] flex-col justify-center break-words text-base font-semibold text-[#2c2c2a] underline underline-offset-2"
              >
                {d.title}
                <span className="text-sm font-normal no-underline">{`${d.categoryLabel} · v${d.version}${d.revisionDate ? ` · Rev ${formatCalendarDay(d.revisionDate)}` : ''}`}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  /** Gate code, hazards and notes. They stay up while the job runs; only "Before you" drops away once it has started. */
  function readBox(id: string, started = false) {
    const p = projectOf(id)
    const v = visitOf(id)
    const sheet = p ? runSheets[p.jobId] : undefined
    const before = started ? [] : p?.before ?? []
    const hasAny = !!(before.length || v?.accessNotes || v?.officeNotes || sheet?.headsUp.length)
    if (!hasAny) return null
    return (
      <div className="mt-3 flex flex-col gap-2">
        {v?.accessNotes ? (
          <p className="whitespace-pre-wrap break-words rounded-ui border border-amber-600 bg-[#fff4cc] px-3 py-2 text-base">
            <span className="font-bold">Gate / access: </span>
            {v.accessNotes}
          </p>
        ) : null}
        {v?.officeNotes ? (
          <p className="whitespace-pre-wrap break-words text-base">
            <span className="font-bold">Notes: </span>
            {v.officeNotes}
          </p>
        ) : null}
        {sheet ? <CrewRunSheetBox sheet={sheet} part="read" readTitle={started ? 'Be careful' : undefined} /> : null}
        {before.length > 0 ? (
          <div className="rounded-lg bg-[#f1efe8] px-3 py-2 text-base" data-testid="before-you">
            <p className="font-bold">Before you</p>
            <ul>
              {before.map((l) => (
                <li key={l.trade}>{beforeYouText(l)}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    )
  }

  function finishPanel(id: string) {
    const p = projectOf(id)
    const v = visitOf(id)
    const tags = tagsFor(id)
    const gated = !!tags
    const photoBase = p ? photoBaseOf(p) : `${visitBase(id)}/photos`
    const photos = gated ? (
      <AfterPhotosChecklist
        photoBase={photoBase}
        tags={tags}
        waiting={photoQ.byStop[id]?.tags ?? []}
        onTake={(tag, file) => {
          if (photoBase) void queueCrewPhotos(id, photoBase, [file], tag).catch(() => setError('Couldn’t save the photo on this phone. Try again.'))
        }}
      />
    ) : v ? (
      <CrewPhotoButtons disabled={busy !== null} savedCount={v.photoCount} onFiles={(files) => void onPhotos(v.id, files)} />
    ) : p?.photoLinkPath ? (
      <a href={p.photoLinkPath} className={`${btn} border-2 border-[#2c2c2a] bg-white`}>
        Photos &amp; notes
      </a>
    ) : null
    const notChecked = v ? unchecked(v.checklist) : []
    // "Mark done" stays locked until every item of the job's checklist is ticked (the server refuses it too).
    const checklistLock = p ? checklistBlocker(jobChecklistOf(p) ?? []) : null
    return (
      <FinishSheet
        pallets={p && pallets[p.jobId] ? { sold: pallets[p.jobId].sold, used: palletsUsed[p.jobId] ?? null } : null}
        photos={photos}
        photosMissing={(gated ? afterPhotosRefusal(tags) : null) ?? checklistLock}
        allowNote={!!v || !!(p && pallets[p.jobId])}
        results={v?.resultOptions ?? []}
        warning={notChecked.length ? `Not checked: ${notChecked.map((c) => c.label).join(', ')}. Done anyway is OK.` : null}
        busy={busy === id}
        onDone={(input) => (p ? finishProject(p, input) : v ? finishVisit(v, input) : Promise.resolve(false))}
        onCancel={() => setMode(null)}
      />
    )
  }

  /** The next stop, open: Directions → Read before you start → Start job; running: timer, scope, + Add item, Finish job. */
  function nextCard(s: FlowStop, inGroup: boolean) {
    const p = projectOf(s.id)
    const v = visitOf(s.id)
    const on = isRunning(s.id)
    const since = clockOn ? startedAt(s.id) : null
    const sheet = p ? runSheets[p.jobId] : undefined
    const m = mode?.id === s.id ? mode.kind : null
    return (
      <li key={s.id} ref={(el) => { stopRefs.current[s.id] = el }} className={`${crewCard} ${crewCurrent} crew-stop !p-4`} data-testid={p ? 'project-stop' : 'visit-stop'} data-stop={s.id}>
        <p className="text-base font-semibold uppercase tracking-wide">
          {`Stop ${s.position ?? ''}`}
          {p ? ` · ${p.tradeLabel}${p.dayCount ? ` · day ${p.dayNumber} of ${p.dayCount}` : ''}` : ''}
        </p>
        {p?.lot ? <p className="text-xl font-bold break-words">{p.lot}</p> : null}
        <p className="text-lg font-bold break-words">{s.address?.replace(/ (\d{5})/, '\u00a0$1') ?? 'No address on file'}</p>
        {v ? <p className="text-base">{v.planName}</p> : null}
        {v?.emergency ? <EmergencyBadge className="mt-1 text-base" /> : null}
        {v?.arrive ? <p className="text-base font-bold" data-testid="visit-arrive">{`Arrive ${v.arrive}`}</p> : null}
        {p?.jobNumber ? <p className="text-base">Job {p.jobNumber}</p> : null}
        <div className="mt-3 grid grid-cols-2 gap-2">
          {(p ?? v) && (s.address || ((p ?? v)!.lat != null && (p ?? v)!.lng != null)) ? (
            <a href={directionsHref([(p ?? v)!]) ?? '#'} target="_blank" rel="noopener noreferrer" className={`${btn} ${onTheWay && v && !told[v.id] ? '' : 'col-span-2'} border-2 border-[#2c2c2a] bg-white`}>
              <Navigation aria-hidden className="h-5 w-5" />
              Directions
            </a>
          ) : null}
          {onTheWay && v && !told[v.id] ? (
            <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} disabled={busy !== null} onClick={() => void onMyWay(v.id)}>
              On my way
            </button>
          ) : null}
        </div>
        {v && told[v.id] ? (
          <p role="status" className="mt-2 text-base font-semibold">
            {told[v.id]}
          </p>
        ) : null}
        {readBox(s.id, on && clockOn)}
        {drawingsBox(p)}
        {!on && !inGroup && startLocationNote(clock.state?.locateStarts, running.size > 0) ? (
          <p className="mt-3 text-base font-semibold text-[#2c2c2a]" data-testid="start-location-note">{startLocationNote(clock.state?.locateStarts, running.size > 0)}</p>
        ) : null}
        {!on && !inGroup ? (
          <button type="button" data-testid="start-job" className={`${btn} look-btn-primary mt-3 min-h-[64px] w-full bg-green-800 text-2xl font-extrabold text-white`} onClick={() => void startJob([s.id])}>
            <Play aria-hidden className="h-7 w-7 fill-current" />
            Start job
          </button>
        ) : null}
        {on ? (
          <>
            {since && now > 0 ? (
              // A clock left running over a day says the date, in yellow, never "1056h".
              now - Date.parse(since) < 24 * 3600_000 ? (
                <p className="mt-3 rounded-ui bg-[#e8f3ea] px-3 py-2 text-lg font-bold" data-testid="job-timer" role="status">
                  {`${onBreakAt(s.id) ? 'Paused' : 'Started'} ${clockTime(since, clock.state?.timeZone ?? 'UTC')} · ${durationText(now - Date.parse(since))}`}
                </p>
              ) : (
                <p className="mt-3 rounded-ui border border-amber-600 bg-[#fff4cc] px-3 py-2 text-lg font-bold" data-testid="job-timer" role="status">
                  {`Clock still on since ${formatDateWeekday(calendarDateYmdInTimezone(clock.state?.timeZone ?? 'UTC', new Date(since)))}`}
                </p>
              )
            ) : null}
            {sheet ? <div className={m ? 'hidden' : undefined}><CrewRunSheetBox sheet={sheet} part="scope" scopeOpen /></div> : null}
            {v ? <>{visitChecklist(v)}</> : null}
            {p ? jobChecklistBlock(p) : null}
            {p && lotItems[p.jobId] ? <div className={m ? 'hidden' : undefined}><LotAddItems token={token} stopId={p.id} items={lotItems[p.jobId]} renderedAt={renderedAt} viewerId={viewerId} /></div> : null}
            {m === 'finish' ? finishPanel(s.id) : m ? null : (
              <button type="button" data-testid="finish-job" className={`${btn} look-btn-primary mt-3 min-h-[64px] w-full bg-[#2c2c2a] text-2xl font-extrabold text-white`} onClick={() => setMode({ id: s.id, kind: 'finish' })}>
                <CircleCheck aria-hidden className="h-7 w-7" />
                Finish job
              </button>
            )}
            {clockOn && !m ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className={`${btn} !gap-1.5 !px-2 border-2 border-[#2c2c2a] bg-white`}
                  onClick={() => {
                    const ids = people.filter((x) => x.open && (x.open.workOrderId === s.id || x.open.workOrderIds?.includes(s.id))).map((x) => x.userId)
                    if (ids.length) void clock.tap(onBreakAt(s.id) ? 'break_end' : 'break_start', { userIds: ids })
                  }}
                >
                  {onBreakAt(s.id) ? <Play aria-hidden className="h-5 w-5" /> : <Pause aria-hidden className="h-5 w-5" />}
                  {onBreakAt(s.id) ? 'Back from pause' : 'Pause'}
                </button>
                <button type="button" className={`${btn} !gap-1.5 !px-2 whitespace-nowrap border-2 border-red-800 bg-white text-red-800`} onClick={() => setMode({ id: s.id, kind: 'cant' })}>
                  <OctagonX aria-hidden className="h-5 w-5" />
                  Can’t finish
                </button>
              </div>
            ) : null}
          </>
        ) : null}
        {v ? moneyBlock(v) : null}
        {m === 'cant' ? <StopProblemSheet mode="cant" askPallets={!!(p && pallets[p.jobId])} busy={busy === s.id} onSend={(input) => reportProblem(s.id, 'cant', input)} onCancel={() => setMode(null)} /> : null}
        {m === 'problem' ? <StopProblemSheet mode="problem" askPallets={false} busy={busy === s.id} onSend={(input) => reportProblem(s.id, 'problem', input)} onCancel={() => setMode(null)} /> : null}
        {v && skipping?.id === v.id ? skipForm(v) : null}
        {!m && skipping?.id !== s.id ? (
          <button
            type="button"
            className="mt-2 inline-flex min-h-[52px] w-full items-center justify-center gap-2 text-base font-semibold underline"
            onClick={() => (v ? setSkipping({ id: v.id, reason: '', notes: '' }) : setMode({ id: s.id, kind: 'problem' }))}
          >
            <TriangleAlert aria-hidden className="h-5 w-5" />
            Skip / Problem
          </button>
        ) : null}
      </li>
    )
  }

  function visitChecklist(v: CrewDayVisit) {
    const closed = v.status !== 'scheduled'
    return (
      <>
                {!closed && v.checklist.length > 0 ? (
                  <ul className="mt-3 flex flex-col gap-2" aria-label="Services to do">
                    {v.checklist.map((c) => (
                      <li key={c.label}>
                        <CheckRow label={c.label} done={c.done} onClick={() => void toggleLine(v, c.label, !c.done)} />
                      </li>
                    ))}
                  </ul>
                ) : null}

      </>
    )
  }

  function moneyBlock(v: CrewDayVisit) {
    return (
      <>
                {v.status !== 'skipped' && (v.money || payNote[v.id]) ? (
                  <div className="mt-3 flex flex-col gap-2 border-t-2 border-[#e5e3dc] pt-3">
                    {v.money && v.money.dueCents > 0 ? <p className="text-lg font-bold">Customer owes {formatCents(v.money.dueCents)}</p> : null}
                    {v.money && v.money.pendingCents > 0 ? (
                      <p className="text-base font-semibold">{formatCents(v.money.pendingCents)} collected — waiting for the office to confirm</p>
                    ) : null}
                    {payNote[v.id] ? (
                      <p role="status" className="text-base font-semibold">
                        {payNote[v.id]}
                      </p>
                    ) : null}
                    {v.money && v.money.dueCents > 0 && panel?.id !== v.id ? (
                      <div className="grid grid-cols-1 gap-2">
                        {v.money.canPayOnline ? (
                          <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} disabled={busy !== null} onClick={() => void payLink(v, 'text')}>
                            Text pay link
                          </button>
                        ) : null}
                        {v.money.canPayOnline ? (
                          <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} disabled={busy !== null} onClick={() => void payLink(v, 'qr')}>
                            Show QR code
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={`${btn} border-2 border-[#2c2c2a] bg-white`}
                          onClick={() => setPanel({ id: v.id, kind: 'collect', method: 'cash', amount: ((v.money?.dueCents ?? 0) / 100).toFixed(2), checkNumber: '', qrUrl: null, tapId: newTapId() })}
                        >
                          Collected cash / check
                        </button>
                      </div>
                    ) : null}
                    {panel?.id === v.id && panel.kind === 'qr' && panel.qrUrl ? (
                      <div className="flex flex-col items-center gap-2">
                        <p className="text-base font-bold">Customer scans this to pay {panel.amount}</p>
                        <QrCode value={panel.qrUrl} size={260} label="Pay link QR code" />
                        <button type="button" className={`${btn} w-full border-2 border-[#2c2c2a] bg-white`} onClick={() => setPanel(null)}>
                          Close
                        </button>
                      </div>
                    ) : null}
                    {panel?.id === v.id && panel.kind === 'collect' ? (
                      <form
                        className="flex flex-col gap-2"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void saveCollection(v, panel)
                        }}
                      >
                        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="How was it paid?">
                          {(['cash', 'check'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              role="radio"
                              aria-checked={panel.method === m}
                              className={`${btn} border-2 ${panel.method === m ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-[#2c2c2a] bg-white'}`}
                              onClick={() => setPanel({ ...panel, method: m })}
                            >
                              {m === 'cash' ? 'Cash' : 'Check'}
                            </button>
                          ))}
                        </div>
                        <label className="flex flex-col gap-1 text-base font-semibold">
                          Amount ($)
                          <input
                            className="min-h-[52px] rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-base font-normal"
                            inputMode="decimal"
                            autoComplete="off"
                            value={panel.amount}
                            onChange={(e) => setPanel({ ...panel, amount: e.target.value })}
                          />
                        </label>
                        {panel.method === 'check' ? (
                          <label className="flex flex-col gap-1 text-base font-semibold">
                            Check number (optional)
                            <input
                              className="min-h-[52px] rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-base font-normal"
                              inputMode="numeric"
                              autoComplete="off"
                              maxLength={40}
                              value={panel.checkNumber}
                              onChange={(e) => setPanel({ ...panel, checkNumber: e.target.value })}
                            />
                            <span className="text-base font-normal">Tip: tap “Take photo” for a picture of the check.</span>
                          </label>
                        ) : null}
                        <div className="grid grid-cols-2 gap-2">
                          <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => setPanel(null)}>
                            Cancel
                          </button>
                          <button type="submit" className={`${btn} bg-green-800 text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400`} disabled={busy === v.id || !panel.amount.trim()}>
                            Save
                          </button>
                        </div>
                        <p className="text-base">The office confirms it before it counts as paid.</p>
                      </form>
                    ) : null}
                  </div>
                ) : null}

      </>
    )
  }

  function skipForm(v: CrewDayVisit) {
    return (
      <>
                {skipping?.id === v.id ? (
                  <form
                    className="mt-3 flex flex-col gap-2 border-t-2 border-[#e5e3dc] pt-3"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (skipping.reason === 'other' && skipping.notes.trim()) skipNow(v, 'other', skipping.notes)
                    }}
                  >
                    <p className="text-base font-bold">Why skip? (one tap)</p>
                    <div className="grid grid-cols-2 gap-2">
                      {SKIP_REASONS.map((r) => (
                        <button
                          key={r}
                          type="button"
                          aria-pressed={skipping.reason === r}
                          className={`${btn} border-2 ${skipping.reason === r ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-[#2c2c2a] bg-white'}`}
                          onClick={() => (r === 'other' ? setSkipping({ ...skipping, reason: r }) : skipNow(v, r, ''))}
                        >
                          {SKIP_REASON_LABELS[r]}
                        </button>
                      ))}
                    </div>
                    {skipping.reason === 'other' ? (
                      <label className="flex flex-col gap-1 text-base font-semibold">
                        What happened?
                        <textarea
                          className="min-h-[5rem] rounded-lg border-2 border-[#2c2c2a] bg-white p-2 text-base font-normal"
                          maxLength={2000}
                          value={skipping.notes}
                          onChange={(e) => setSkipping({ ...skipping, notes: e.target.value })}
                        />
                      </label>
                    ) : null}
                    <div className="grid grid-cols-2 gap-2">
                      <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => setSkipping(null)}>
                        Cancel
                      </button>
                      {skipping.reason === 'other' ? (
                        <button type="submit" className={`${btn} bg-[#2c2c2a] text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400`} disabled={!skipping.notes.trim()}>
                          Skip visit
                        </button>
                      ) : null}
                    </div>
                  </form>
                ) : null}

      </>
    )
  }

  const stopsLeft = flow.filter((s) => !s.closed).length
  const rolledNote = overlay.lastRoll ? `${overlay.lastRoll.label ?? 'The stop'}${overlay.lastRoll.to ? ` to ${formatDateWeekday(overlay.lastRoll.to)}.` : ' to the next working day. It sends when you have signal.'}` : null
  const offline = mounted ? offlineNote(renderedAt, timeZone, { openedAt, online }) : null

  // The card sits above the stops until pallets are saved, then below. It never moves while open, so "Saved" stays in view.
  const loadOnTop = loadPin ?? loaded == null
  const loadCard = projects.length > 0 ? (
    <div id="crew-load-list" key="crew-load-list">
      <LoadListCard token={token} items={loadItems} loaded={{ ready: palletsLoaded.ready, value: loaded }} showPallets={lotJobsToday.length > 0} onOpenChange={(open) => setLoadPin(open ? loaded == null : null)} />
    </div>
  ) : null

  if (dead) {
    return (
      <main className="min-h-dvh bg-[#f7f6f2] px-4 py-10 text-[#2c2c2a]">
        <div className="mx-auto max-w-md rounded-xl border border-[#e5e3dc] bg-white p-6 text-center">
          <h1 className="text-xl font-bold">This link isn’t active</h1>
          <p className="mt-2 text-base">{`Ask ${companyName} for a new link.`}</p>
        </div>
      </main>
    )
  }

  return (
    <main className={`crew-skin min-h-dvh px-4 pb-10 pt-3 text-[#2c2c2a] ${lookVars ? 'bg-theme-page' : 'bg-[#f7f6f2]'}`} data-look={lookVars ? 'themed' : undefined} style={lookVars ? (lookVars as React.CSSProperties) : undefined}>
      <div className="mx-auto flex max-w-md flex-col gap-4 md:max-w-xl">
        <header className="look-header">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-base font-semibold">{companyName}</p>
              <h1 className="break-words text-2xl font-bold">{crewName}</h1>
            </div>
            {flow.length > 0 ? (
              <details className="relative" data-testid="crew-more">
                <summary className="inline-flex min-h-[52px] cursor-pointer list-none items-center rounded-ui border-2 border-[#2c2c2a] bg-white px-4 text-base font-semibold">More</summary>
                <div className="absolute right-0 z-10 mt-1 w-56 rounded-lg border-2 border-[#2c2c2a] bg-white p-1 shadow-lg">
                  <a href={`/api/crew/day/${token}/sheet`} target="_blank" rel="noopener noreferrer" className="flex min-h-[52px] items-center rounded px-3 text-base font-semibold">
                    Print today’s sheet
                  </a>
                </div>
              </details>
            ) : null}
          </div>
          <p className="text-base" data-testid="day-line">
            {[formatDateWeekday(today), flow.length === 0 ? 'No stops today.' : stopsLeft === 0 ? 'All stops finished. Nice work.' : `${stopsLeft} of ${flow.length} stop${flow.length === 1 ? '' : 's'} left`, startedText].filter(Boolean).join(' · ')}
          </p>
        </header>
        {officeNote ? (
          <section aria-label="Note from the office" className={crewCard}>
            <h2 className="text-base font-bold">Note from the office</h2>
            <p className="mt-1 whitespace-pre-wrap break-words text-base">{officeNote}</p>
          </section>
        ) : null}
        {error ? (
          <p ref={errorRef} role="alert" className="rounded-lg border-2 border-red-700 bg-white p-3 text-base font-semibold text-red-800">
            {error}
          </p>
        ) : null}
        {offline ? (
          <div role="status" className="flex flex-col gap-2 rounded-ui border border-amber-600 bg-[#fff4cc] p-3 text-[#2c2c2a]" data-testid="crew-offline-note">
            <p className="text-base font-semibold">{offline}</p>
            {online ? (
              <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]`} onClick={() => window.location.reload()}>
                Refresh
              </button>
            ) : null}
          </div>
        ) : null}
        <CrewOutboxBanner token={token} viewerId={viewerId} photos={photoQ.byStop} onRetryPhotos={() => void photoQ.retry()} />
        {rolledNote ? (
          <p role="status" className={`${crewCard} text-base font-semibold`}>
            {rolledNote}
          </p>
        ) : null}
        {clockOn ? <DayClockCard clock={clock} selected={present} setSelected={setPresent} title="Crew day" variant="flow" /> : null}
        {/* Before you roll: after the day is started (day-first clock) or at once for a crew without the clock. Whoever opens the
            crew page gets it (the lead today); no member-specific rules. */}
        {fleet && (!clockOn || people.some((p) => p.shift || p.open)) ? (
          <BeforeYouRollCard
            token={token}
            fleet={fleet}
            loadItems={projects.length > 0 ? loadItems.length : 0}
            timeZone={timeZone}
            canCheck
            onLoadTap={() => document.getElementById('crew-load-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          />
        ) : null}
        {loadOnTop ? loadCard : null}

        {group.length > 1 ? (
          <section aria-label="Lots side by side" className="flex flex-col gap-3" data-testid="side-by-side">
            <p className="text-lg font-bold">{`Do together: ${togetherText(group.map((g) => projectOf(g.id)?.lot ?? labelOf(g.id)))}`}</p>
            <ul className="flex flex-col gap-3">{group.map((g) => nextCard(g, true))}</ul>
            {group.some((g) => !running.has(g.id)) && clockOn && startLocationNote(clock.state?.locateStarts, running.size > 0) ? (
              <p className="text-base font-semibold text-[#2c2c2a]" data-testid="start-location-note">{startLocationNote(clock.state?.locateStarts, running.size > 0)}</p>
            ) : null}
            {group.some((g) => !running.has(g.id)) && clockOn ? (
              <button type="button" data-testid="start-job" className={`${btn} look-btn-primary min-h-[64px] w-full bg-green-800 text-2xl font-extrabold text-white`} onClick={() => void startJob(group.map((g) => g.id))}>
                <Play aria-hidden className="h-7 w-7 fill-current" />
                {`Start job (${group.length} lots)`}
              </button>
            ) : null}
          </section>
        ) : group.length === 1 ? (
          <ul className="flex flex-col gap-3">{nextCard(group[0], false)}</ul>
        ) : null}

        {loadOnTop ? null : loadCard}

        {upNext.length > 0 ? (
          // One line (the next stop + how many after it); the rest opens in place. No buttons: finish or skip the open stop first.
          <details className={`${crewCard} !py-0`} data-testid="up-next-list">
            <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-2 text-base">
              {(() => {
                const s = upNext[0]
                const p = projectOf(s.id)
                const v = visitOf(s.id)
                return (
                  <span className="min-w-0" data-testid="up-next">
                    <span className="font-bold">Up next: </span>
                    {`Stop ${s.position ?? ''}${p?.lot ? ` · ${p.lot}` : p ? ` · ${p.tradeLabel}` : v ? ` · ${v.planName}` : ''}`}
                    {upNext.length > 1 ? <span className="font-semibold">{` + ${upNext.length - 1} more`}</span> : null}
                  </span>
                )
              })()}
              <span aria-hidden className="font-bold">›</span>
            </summary>
            <ul className="flex flex-col gap-1 pb-2">
              {upNext.map((s, i) => {
                const p = projectOf(s.id)
                const v = visitOf(s.id)
                return (
                  <li key={s.id} className="border-t border-surface-line py-1" {...(i > 0 ? { 'data-testid': 'up-next' } : {})}>
                    <p className="text-base font-semibold">{`Stop ${s.position ?? ''}${p?.lot ? ` · ${p.lot}` : p ? ` · ${p.tradeLabel}` : v ? ` · ${v.planName}` : ''}`}</p>
                    <p className="break-words text-base">{s.address ?? 'No address on file'}</p>
                    {v?.emergency || v?.arrive ? (
                      <p className="flex flex-wrap items-center gap-2 text-base font-semibold">
                        {v.emergency ? <EmergencyBadge /> : null}
                        {v.arrive ? `Arrive ${v.arrive}` : null}
                      </p>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </details>
        ) : null}

        {doneStops.length > 0 ? (
          <section aria-label="Done today" className="flex flex-col gap-2">
            <h2 className="text-lg font-bold">Done today</h2>
            <ul className="flex flex-col gap-2">
              {doneStops.map((s) => {
                const v = visitOf(s.id)
                const p = projectOf(s.id)
                return (
                  <li key={s.id} className={`${crewCard} !py-2`} data-testid="done-stop">
                    {/* Name only (2026-12-22, Nathan): a finished stop shows no address, lot, notes, photos or codes; the server sends none. */}
                    <p className="text-base font-semibold">
                      {`✓ Stop ${s.position ?? ''} · ${p ? p.tradeLabel : v?.planName ?? ''} — `}
                      {v
                        ? v.status === 'completed'
                          ? `Done${v.resultLabel ? ` — ${v.resultLabel}` : ''}`
                          : `Skipped — ${SKIP_REASON_LABELS[v.skipReason as SkipReason] ?? 'other'}`
                        : 'Done'}
                    </p>
                    {v && undoFor === v.id ? (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-[#2c2c2a] px-3 py-2 text-white" role="status">
                        <span className="text-base font-semibold">Skipped.</span>
                        <button type="button" className={`${btn} bg-white text-[#2c2c2a]`} onClick={undoSkip}>
                          Undo
                        </button>
                      </div>
                    ) : null}
                    {v && v.status !== 'skipped' ? moneyBlock(v) : null}
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        {scoreboard ? <CrewScoreboardCard data={scoreboard} /> : null}

        {flow.length > 0 ? (
          <EndDayCard
            stopsDone={doneStops.length}
            stopsTotal={flow.length}
            palletsUsed={usedToday}
            palletsLoaded={loaded}
            hoursText={clockOn && crewSeconds > 0 ? `Crew hours today: ${Math.round((crewSeconds / 3600) * 10) / 10} h` : null}
            openStopLabel={firstRunning ? labelOf(firstRunning.id) : null}
            onFinishOpen={() => {
              if (!firstRunning) return
              setMode({ id: firstRunning.id, kind: 'finish' })
              stopRefs.current[firstRunning.id]?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }}
            onEndDay={clockOn && people.some((p) => p.shift || p.open) ? endDay : null}
            ended={dayEnded}
          />
        ) : null}

        {tomorrow ? (
          <p data-testid="crew-tomorrow" className={`${crewCard} text-base font-semibold`}>
            {tomorrow}
          </p>
        ) : null}
      </div>
    </main>
  )
}
