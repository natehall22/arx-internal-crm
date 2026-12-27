'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'
import { Chip } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { MoreMenu } from '@/components/ui/more-menu'
import { StatTiles } from '@/components/ui/stat-tiles'
import { ACTION_COLORS } from '@/lib/action-colors'
import Link from 'next/link'
import CloseScheduleModal, { type CloseScheduleConfirm } from '@/components/appointments/CloseScheduleModal'
import { FEEDBACK_PROMPT_DISPLAY_TIMEZONE } from '@/lib/scheduling-prompt'
import { EASTERN_TZ, easternDatetimeLocalToUtcIso } from '@/lib/eastern-datetime'
import { suggestedNextAttemptDays, type HandoffContext } from '@/lib/inside-sales-priority'
import { formatInTimeZone } from 'date-fns-tz'
import { formatPhone, telHref } from '@/lib/format'
import { cn } from '@/lib/cn'
import { BottomBar, ON_TAB_BAR } from '@/components/ui/bottom-bar'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { insideSalesFeatureTabs } from '@/lib/inside-sales-follow-up'

type ActivityRow = {
  id: string
  type: string
  body: string | null
  created_at: string
  users?: { full_name?: string | null } | { full_name?: string | null }[] | null
}

type QueueItem = {
  id: string
  customerName: string
  customerPhone: string | null
  address_text: string | null
  inspection_notes: string | null
  follow_up_at: string | null
  created_at: string | null
  followUpKind: 'didnt_sit' | 'handoff' | 'knockback' | 'storm'
  followUpOutcomeLabel: string | null
  knockback_reason: string | null
  closerName: string | null
  assignedToName: string | null
  callableNow: boolean
  eligibleAtIso: string | null
  story: string
  objective: string
  handoffContext: HandoffContext | null
  attemptCount: number
  lastAttemptAt: string | null
  lastAttemptSummary: string | null
  daysInQueue: number | null
  overdueDays: number | null
  priorityTier: number
  activities: ActivityRow[]
  /** Set when an adjuster meeting for this opportunity failed to reach Google Calendar. */
  adjusterMeetingSync: { failedAt: string; error: string | null } | null
}

type QueueCounts = {
  total: number
  readyToCall: number
  didntSit: number
  handoff: number
  knockback: number
  storm: number
  dueNow: number
  neverAttempted: number
  overdue: number
}

type TabId = 'up_next' | 'insurance' | 'didnt_sit' | 'knockback' | 'storm'

const ET = FEEDBACK_PROMPT_DISPLAY_TIMEZONE

const CALL_RESULTS = ['No Answer', 'Left Voicemail', 'Spoke with them', 'Wrong number']
const KNOCKBACK_CALL_RESULTS = ['No Answer', 'Left Voicemail', 'Spoke with them', 'Not Interested']

const CALL_WINDOW_LABELS: Record<string, string> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening',
  anytime: 'Anytime',
}

function formatEtShort(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: ET,
    month: 'short',
    day: 'numeric',
  })
}

function formatEtDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: ET,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function daysAgoLabel(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000))
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  return `${days} days ago`
}

function addDaysEtDatetimeLocal(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  // Default retry time: 10:00 ET
  const ymd = formatInTimeZone(d, ET, 'yyyy-MM-dd')
  return `${ymd}T10:00`
}

function addCalendarMonthsIso(months: number): string {
  const d = new Date()
  d.setMonth(d.getMonth() + months)
  return d.toISOString()
}

function isoToEtDatetimeLocalInput(iso: string): string {
  return formatInTimeZone(new Date(iso), ET, "yyyy-MM-dd'T'HH:mm")
}

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    /* ignore */
  }
}

function handoffChips(ctx: HandoffContext | null): string[] {
  if (!ctx) return []
  const chips: string[] = []
  if (ctx.claim_filed === 'yes') {
    chips.push(
      `Claim filed${ctx.insurance_carrier ? ` — ${ctx.insurance_carrier}` : ''}${ctx.claim_number ? ` #${ctx.claim_number}` : ''}`
    )
  } else if (ctx.claim_filed === 'no') {
    chips.push('Claim NOT filed')
  } else if (ctx.claim_filed === 'customer_filing') {
    chips.push('Customer filing claim')
  }
  if (ctx.adjuster_meeting_at) chips.push(`Adjuster: ${formatEtDateTime(ctx.adjuster_meeting_at)}`)
  if (ctx.decision_maker) chips.push(`Ask for: ${ctx.decision_maker}`)
  if (ctx.best_call_window && CALL_WINDOW_LABELS[ctx.best_call_window]) {
    chips.push(`Best time: ${CALL_WINDOW_LABELS[ctx.best_call_window]}`)
  }
  return chips
}

/** Leads drawn at first and with each "Show more": the first calls matter, a few hundred cards only slow the page. */
const LIST_STEP = 25

export default function InsideSalesPage() {
  const [items, setItems] = useState<QueueItem[]>([])
  const [counts, setCounts] = useState<QueueCounts | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<TabId>('up_next')
  const [shown, setShown] = useState(LIST_STEP)
  /**
   * Company feature switches (Settings → Features). The "Insurance" tab is really every inspection-outcome handoff
   * (followUpKind 'handoff'), so with Insurance off it stays, renamed "Follow-ups"; the Storm tab hides with Storm alerts.
   */
  const features = useOrgFeatures()
  const featureTabs = insideSalesFeatureTabs(features)
  // Inside-sales reps get the one-lead conveyor as the whole page; managers get the list.
  const [viewerIsRep, setViewerIsRep] = useState(false)
  const [workMode, setWorkMode] = useState(false)
  const [workIndex, setWorkIndex] = useState(0)
  const [sessionLogged, setSessionLogged] = useState(0)
  const [modalItem, setModalItem] = useState<QueueItem | null>(null)
  const [modalMode, setModalMode] = useState<'log' | 'reschedule' | null>(null)
  const [callResult, setCallResult] = useState('')
  const [spokeWith, setSpokeWith] = useState('')
  const [note, setNote] = useState('')
  const [nextFollowUp, setNextFollowUp] = useState('')
  const [nextFollowUpTouched, setNextFollowUpTouched] = useState(false)
  const [scheduleItem, setScheduleItem] = useState<QueueItem | null>(null)
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false)
  const [scheduleUsers, setScheduleUsers] = useState<Array<{ id: string; full_name: string; has_calendar?: boolean }>>([])
  const [scheduleTeams, setScheduleTeams] = useState<Array<{ id: string; name: string }>>([])
  const [inspectionDuration, setInspectionDuration] = useState(60)
  const [scheduleDataLoaded, setScheduleDataLoaded] = useState(false)
  const [scheduleNote, setScheduleNote] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [syncNotice, setSyncNotice] = useState<{ kind: 'ok' | 'fail'; message: string } | null>(null)
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  /** A call, booking or move being saved (the transition above does not stay pending across the request). */
  const [moving, setMoving] = useState(false)
  const movingRef = useRef(false)
  /** Just after a lead leaves: a quick second tap must not land on the next customer. */
  const [tapGuard, setTapGuard] = useState(false)
  const failureToast = useRef<string | number | null>(null)
  const sessionRef = useRef<HTMLDivElement>(null)

  const loadQueue = useCallback(async () => {
    try {
      const res = await fetch('/api/opportunities/inside-sales', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (res.status === 403) {
        setError('You do not have access to Inside Sales.')
        setItems([])
        return
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to load queue')
      }
      const data = await res.json()
      setItems(Array.isArray(data.items) ? data.items : [])
      setCounts(data.counts || null)
      setViewerIsRep(Boolean(data.canSelfAssign))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load queue')
      setItems([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadQueue()
    const interval = setInterval(loadQueue, 60_000)
    return () => clearInterval(interval)
  }, [loadQueue])

  // Server order IS the call order — filter per tab, never re-sort.
  const upNextItems = useMemo(
    () => items.filter((item) => item.callableNow),
    [items]
  )
  const insuranceItems = useMemo(
    () => items.filter((item) => item.followUpKind === 'handoff'),
    [items]
  )
  const didntSitItems = useMemo(
    () => items.filter((item) => item.followUpKind === 'didnt_sit'),
    [items]
  )
  const knockbackItems = useMemo(
    () => items.filter((item) => item.followUpKind === 'knockback'),
    [items]
  )
  const stormItems = useMemo(
    () => items.filter((item) => item.followUpKind === 'storm'),
    [items]
  )

  const loggedToday = useMemo(() => {
    const todayEt = formatInTimeZone(new Date(), ET, 'yyyy-MM-dd')
    let n = 0
    for (const item of items) {
      for (const activity of item.activities) {
        if (
          (activity.type === 'call' || activity.type === 'text') &&
          formatInTimeZone(new Date(activity.created_at), ET, 'yyyy-MM-dd') === todayEt
        ) {
          n += 1
        }
      }
    }
    return n
  }, [items])

  const workQueue = upNextItems
  const conveyorActive = viewerIsRep || workMode
  const workItem = conveyorActive
    ? workQueue[Math.min(workIndex, Math.max(workQueue.length - 1, 0))] ?? null
    : null
  // A new lead is read from the top, and an earlier lead's failure does not follow it.
  const workItemId = workItem?.id
  useEffect(() => {
    if (failureToast.current !== null) {
      toast.dismiss(failureToast.current)
      failureToast.current = null
    }
    if (!workItemId) return
    window.scrollTo({ top: 0 })
    if (sessionRef.current) sessionRef.current.scrollTop = 0
  }, [workItemId])

  /** Where the person is looking, in a list or in the call session, until they close it or the lead changes. */
  function showFailure(item: QueueItem, err: unknown, fallback: string) {
    failureToast.current = toast.error(`Not saved for ${item.customerName}. ${err instanceof Error ? err.message : fallback}`)
  }

  const nextScheduled = useMemo(() => {
    const now = Date.now()
    return items
      .filter((item) => item.follow_up_at && new Date(item.follow_up_at).getTime() > now)
      .sort((a, b) => new Date(a.follow_up_at!).getTime() - new Date(b.follow_up_at!).getTime())[0]
  }, [items])

  async function postAction(opportunityId: string, payload: Record<string, unknown>) {
    const res = await fetch(`/api/opportunities/${opportunityId}/inside-sales-follow-up`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data.error || 'Action failed')
    }
    return data as {
      google_synced?: boolean
      google_sync_error?: string
      google_event_id?: string
      conflict_warning?: string
    }
  }

  /**
   * Re-push an adjuster meeting to the attending rep's Google Calendar.
   *
   * The meeting itself is never at risk here — it is already booked in the CRM.
   * This only retries the calendar push, so a failure just leaves the warning up.
   */
  function handleRetryCalendarSync(opportunityId: string) {
    startTransition(async () => {
      setSyncNotice(null)
      setActionError(null)
      try {
        const result = await postAction(opportunityId, { action: 'retry_adjuster_meeting_sync' })
        if (result?.google_synced) {
          setSyncNotice({ kind: 'ok', message: 'Adjuster meeting is on the rep’s calendar now.' })
        } else {
          setSyncNotice({
            kind: 'fail',
            message:
              result?.google_sync_error ||
              'Still could not reach Google Calendar. Nathan has been emailed.',
          })
        }
        await loadQueue()
      } catch (err) {
        setSyncNotice({
          kind: 'fail',
          message: err instanceof Error ? err.message : 'Retry failed',
        })
      }
    })
  }

  function openLogModal(item: QueueItem, mode: 'log' | 'reschedule' = 'log') {
    setModalItem(item)
    setModalMode(mode)
    setCallResult('')
    setSpokeWith('')
    setNote('')
    setNextFollowUp('')
    setNextFollowUpTouched(false)
    setActionError(null)
  }

  function closeModal() {
    setModalItem(null)
    setModalMode(null)
    setActionError(null)
  }

  function pickCallResult(result: string) {
    setCallResult(result)
    setActionError(null)
    if (!nextFollowUpTouched) {
      const days = suggestedNextAttemptDays(result)
      setNextFollowUp(days !== null ? addDaysEtDatetimeLocal(days) : '')
    }
  }

  /** One tap, one save: a second tap while the first is on its way does nothing. */
  async function saveOnce(save: () => Promise<void>) {
    if (movingRef.current) return
    movingRef.current = true
    setMoving(true)
    try {
      await save()
    } finally {
      movingRef.current = false
      setMoving(false)
    }
  }

  function handleModalSubmit() {
    if (!modalItem) return
    if (modalMode === 'log' && !callResult) {
      setActionError('Pick an outcome.')
      return
    }
    if (modalMode === 'reschedule' && !nextFollowUp) {
      setActionError('Pick a follow-up date.')
      return
    }

    void saveOnce(async () => {
      try {
        const followUpIso = nextFollowUp ? easternDatetimeLocalToUtcIso(nextFollowUp) : null
        await postAction(modalItem.id, {
          action: 'log_call',
          result: modalMode === 'reschedule' ? 'Follow-up rescheduled' : callResult,
          spoke_with: spokeWith.trim() || undefined,
          note: note.trim() || undefined,
          next_follow_up_at: followUpIso || undefined,
          next_follow_up_timezone: EASTERN_TZ,
        })
        if (modalMode === 'log') setSessionLogged((n) => n + 1)
        toast.success(modalMode === 'log' ? 'Call logged' : 'Follow-up saved')
        closeModal()
        await loadQueue()
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to save')
      }
    })
  }

  /**
   * No Undo: the outcome and closer notes mostly survive in inspection_status_updates, but the follow-up date is kept
   * nowhere, and nothing here puts any of it (or the cancelled insurance calls) back.
   */
  async function handleQuickAction(item: QueueItem, action: 'mark_unresponsive' | 'mark_lost') {
    await saveOnce(async () => {
      if (failureToast.current !== null) toast.dismiss(failureToast.current)
      try {
        await postAction(item.id, { action })
        setTapGuard(true)
        await loadQueue()
        toast.success(`${item.customerName} marked ${action === 'mark_lost' ? 'lost' : 'unresponsive'}`)
        setTimeout(() => setTapGuard(false), 800)
      } catch (err) {
        showFailure(item, err, 'Action failed')
      }
    })
  }

  async function markUnresponsive(item: QueueItem) {
    if (!(await confirmDialog({ title: `Mark ${item.customerName} unresponsive?`, description: `This clears the follow-up date and cancels booked ${features.insurance ? 'insurance' : 'follow-up'} calls.` /* roofing-ok: the insurance switch picks the word */, confirmLabel: 'Mark unresponsive', cancelLabel: 'Keep', destructive: true }))) return
    await handleQuickAction(item, 'mark_unresponsive')
  }

  /** Lost leaves the call queue, so one tap never does it. */
  async function markLost(item: QueueItem) {
    if (!(await confirmDialog({ title: `Mark ${item.customerName} as lost?`, description: 'They leave the call list.', confirmLabel: 'Mark lost', destructive: true }))) return
    await handleQuickAction(item, 'mark_lost')
  }

  async function loadSchedulingData() {
    if (scheduleDataLoaded) return
    const res = await fetch('/api/canvass/data', { credentials: 'same-origin' })
    if (!res.ok) throw new Error('Failed to load scheduling options')
    const data = await res.json()
    setScheduleUsers(Array.isArray(data.users) ? data.users : [])
    setScheduleTeams(Array.isArray(data.teams) ? data.teams : [])
    if (typeof data.inspectionDuration === 'number' && data.inspectionDuration > 0) {
      setInspectionDuration(data.inspectionDuration)
    }
    setScheduleDataLoaded(true)
  }

  function openScheduleBack(item: QueueItem) {
    startTransition(async () => {
      try {
        await loadSchedulingData()
        setScheduleItem(item)
        setScheduleNote('')
        setScheduleModalOpen(true)
      } catch (err) {
        showFailure(item, err, 'Failed to load scheduling')
      }
    })
  }

  function handleScheduleConfirm(confirm: CloseScheduleConfirm) {
    if (!scheduleItem) return
    void saveOnce(async () => {
      try {
        await postAction(scheduleItem.id, {
          action: 'schedule_back_to_closer',
          note: scheduleNote.trim() || undefined,
          schedule: confirm,
        })
        setScheduleModalOpen(false)
        setScheduleItem(null)
        await loadQueue()
      } catch (err) {
        showFailure(scheduleItem, err, 'Failed to schedule')
      }
    })
  }

  function handleCopyPhone(phone: string) {
    copyToClipboard(phone)
    setCopiedPhone(phone)
    setTimeout(() => setCopiedPhone(null), 2000)
  }

  function renderPhone(phone: string | null, large = false) {
    if (!phone) return <span className="text-gray-600 text-sm">No phone</span>
    return (
      <button
        type="button"
        onClick={() => handleCopyPhone(phone)}
        className={`inline-flex min-h-tap items-center font-semibold text-brand-800 hover:text-brand-900 hover:underline ${
          large ? 'text-2xl tracking-wide' : 'text-sm'
        }`}
        title="Tap to copy for the dialer"
      >
        {copiedPhone === phone ? 'Copied!' : formatPhone(phone)}
      </button>
    )
  }

  function kindChip(item: QueueItem) {
    const reason = (item.knockback_reason || 'knockback').replace(/_/g, ' ')
    const word =
      item.followUpKind === 'knockback'
        ? reason.charAt(0).toUpperCase() + reason.slice(1)
        : item.followUpKind === 'didnt_sit'
          ? 'Didn’t sit'
          : item.followUpKind === 'storm'
            ? 'Storm (est.)'
            : item.followUpOutcomeLabel || 'Handoff'
    return <Badge tone="neutral">{word}</Badge>
  }

  function urgencyBadge(item: QueueItem) {
    if (!item.callableNow) return <Badge tone="neutral">{item.eligibleAtIso ? `Opens ${formatEtDateTime(item.eligibleAtIso)}` : 'Waiting on rep'}</Badge>
    if (typeof item.overdueDays === 'number' && item.overdueDays > 0) return <Badge tone="danger">Overdue {item.overdueDays} day{item.overdueDays === 1 ? '' : 's'}</Badge>
    if (item.priorityTier === 1) return <Badge tone="danger">Due now{item.follow_up_at ? ` — ${formatEtDateTime(item.follow_up_at)}` : ''}</Badge>
    if (item.follow_up_at && new Date(item.follow_up_at).getTime() > Date.now()) return <Badge tone="neutral">Scheduled {formatEtDateTime(item.follow_up_at)}</Badge>
    if (item.attemptCount === 0 && item.priorityTier === 2) return <Badge tone="success">New — call first</Badge>
    return <Badge tone="success">Ready to call</Badge>
  }

  function factLine(item: QueueItem) {
    const facts: string[] = []
    facts.push(
      item.attemptCount === 0
        ? 'Never called'
        : `${item.attemptCount} attempt${item.attemptCount === 1 ? '' : 's'}`
    )
    if (item.lastAttemptAt) facts.push(`last ${daysAgoLabel(item.lastAttemptAt)}`)
    if (typeof item.daysInQueue === 'number') facts.push(`in queue ${item.daysInQueue}d`)
    if (item.closerName) facts.push(`closer ${item.closerName}`)
    return facts.join(' · ')
  }

  function renderCardBody(item: QueueItem, large = false) {
    const chips = handoffChips(item.handoffContext)
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          {kindChip(item)}
          {urgencyBadge(item)}
        </div>
        <div className={`mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 ${large ? 'mt-4' : ''}`}>
          <h3 className={`font-bold text-gray-900 ${large ? 'text-2xl' : 'text-ui-lg sm:text-base'}`}>{item.customerName}</h3>
          {item.customerPhone ? renderPhone(item.customerPhone, large) : (
            <Link href={`/opportunities/${item.id}`} className="inline-flex min-h-tap items-center text-sm font-semibold text-ink underline">No phone: open the record</Link>
          )}
          {!large && item.customerPhone ? (
            <Link href={`/opportunities/${item.id}`} className="hidden min-h-tap items-center text-ui-sm font-semibold text-ink underline sm:inline-flex">Full record</Link>
          ) : null}
        </div>
        {!large && <p className="mt-0.5 text-sm text-ink">{item.address_text || 'No address'}</p>}
        <p className={`mt-2 text-gray-800 ${large ? 'text-base' : 'text-sm'}`}>
          {item.story}{' '}
          <span className="font-semibold text-gray-900">→ {item.objective}</span>
        </p>
        <p className="mt-1 text-sm font-medium text-gray-700">{factLine(item)}</p>
        {chips.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <span
                key={chip}
                className="rounded-md border border-surface-line bg-inset px-2 py-0.5 text-ui-sm font-medium text-ink"
              >
                {chip}
              </span>
            ))}
          </div>
        )}
        {item.adjusterMeetingSync && (
          <div
            className="mt-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2"
            style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}
          >
            <p className="text-sm font-semibold" style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}>
              Adjuster meeting is not on the rep’s calendar
            </p>
            <p className="mt-0.5 text-sm" style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}>
              The meeting is booked, but it did not reach Google Calendar, so the
              attending rep will not get a phone reminder.
              {item.adjusterMeetingSync.error ? ` ${item.adjusterMeetingSync.error}` : ''}
            </p>
            <button
              type="button"
              onClick={() => handleRetryCalendarSync(item.id)}
              disabled={isPending}
              className="mt-2 rounded-md border border-amber-700 bg-white px-3 py-1.5 text-sm font-semibold hover:bg-amber-100 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
              style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}
            >
              {isPending ? 'Retrying…' : 'Retry calendar sync'}
            </button>
            {syncNotice && (
              <p
                className="mt-2 text-sm font-medium"
                style={{ color: syncNotice.kind === 'ok' ? 'rgb(var(--p-hex-text-1a5c2e, 26 92 46))' : 'rgb(var(--p-hex-text-8a2010, 138 32 16))' }}
              >
                {syncNotice.message}
              </p>
            )}
          </div>
        )}
        {item.handoffContext?.context_line && (
          <p className="mt-2 rounded-md bg-gray-50 border border-gray-200 px-2 py-1.5 text-sm text-gray-800">
            Rep said: {item.handoffContext.context_line}
          </p>
        )}
        {large && <p className="mt-2 text-sm text-ink">{item.address_text || 'No address'}</p>}
        {item.inspection_notes && (
          <p className={`mt-2 text-sm text-ink ${large ? '' : 'line-clamp-1 sm:line-clamp-2'}`}>
            Closer notes: {item.inspection_notes}
          </p>
        )}
        {item.lastAttemptSummary && (
          <p className={`mt-1 break-words text-sm text-gray-700 ${large ? 'line-clamp-2' : 'line-clamp-1'}`}>Last: {item.lastAttemptSummary}</p>
        )}
      </>
    )
  }

  /** Phone, one lead at a time: Call and Log call stay on screen above the tab bar, however long the card is. */
  function renderCallBar(item: QueueItem) {
    const href = telHref(item.customerPhone)
    return (
      <>
        {href ? (
          <a href={href} draggable={false} className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'flex-1')}>
            Call
          </a>
        ) : (
          <Link href={`/opportunities/${item.id}`} className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'flex-1 whitespace-normal text-center !text-ui-sm')}>
            No phone: open the record
          </Link>
        )}
        <Button type="button" size="lg" className="flex-[2]" onClick={() => openLogModal(item)}>
          Log call
        </Button>
      </>
    )
  }

  /** `pinned`: the phone already has Log call in the bar at the bottom, so the card's own shows from tablet up. */
  /** `pinned` also means the one-lead view, which offers Skip and Full record. */
  function renderActions(item: QueueItem, pinned = false) {
    return (
      <div>
        <Button type="button" size="lg" className={cn('w-full', pinned && 'hidden sm:inline-flex')} onClick={() => openLogModal(item)}>
          Log call
        </Button>
        {/* Skip shares this line: under the answers it had a row to itself on a phone. */}
        <div className={cn('mb-1 flex items-center justify-between gap-2', pinned ? 'sm:mt-3' : 'mt-3')}>
          <p className="text-ui-sm font-medium text-ink">Or move this lead</p>
          {pinned && (
            <Button type="button" variant="ghost" onClick={() => setWorkIndex((i) => Math.min(i + 1, Math.max(workQueue.length - 1, 0)))}>
              Skip
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 [&>button]:px-3">
          {item.followUpKind !== 'knockback' && (
            <Button type="button" variant="secondary" onClick={() => openScheduleBack(item)}>
              Schedule back
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={() => openLogModal(item, 'reschedule')}>
            Reschedule
          </Button>
          <Button type="button" variant="secondary" disabled={moving} onClick={() => void markUnresponsive(item)}>
            Unresponsive
          </Button>
          <Button type="button" variant="secondary" disabled={moving} onClick={() => void markLost(item)}>
            Lost
          </Button>
          {pinned && (
            <Link href={`/opportunities/${item.id}`} className="inline-flex min-h-tap items-center px-2 text-ui-sm font-semibold text-ink underline">
              Full record
            </Link>
          )}
        </div>
      </div>
    )
  }

  /** A lead in the list, on a phone: Call, Log call and More on one line, so the next lead is in sight. */
  function renderPhoneActions(item: QueueItem) {
    const href = telHref(item.customerPhone)
    return (
      <div className="flex items-center gap-2 sm:hidden">
        {href ? (
          <a href={href} draggable={false} className={cn(buttonVariants({ variant: 'secondary' }), ACTION_COLORS.call, 'flex-1')}>
            Call
          </a>
        ) : null}
        <Button type="button" className="flex-1" onClick={() => openLogModal(item)}>
          Log call
        </Button>
        <MoreMenu
          items={[
            ...(item.followUpKind !== 'knockback' ? [{ key: 'back', label: 'Schedule back', onSelect: () => openScheduleBack(item) }] : []),
            { key: 'reschedule', label: 'Reschedule', onSelect: () => openLogModal(item, 'reschedule') },
            { key: 'unresponsive', label: 'Unresponsive', disabled: moving, onSelect: () => void markUnresponsive(item) },
            { key: 'lost', label: 'Lost', disabled: moving, onSelect: () => void markLost(item) },
            { key: 'record', label: 'Full record', href: `/opportunities/${item.id}` },
          ]}
        />
      </div>
    )
  }

  function renderRow(item: QueueItem) {
    return (
      <div key={item.id} className="look-card min-w-0 rounded-card border border-surface-line bg-surface p-4 shadow-card">
        <div className="flex h-full flex-col justify-between gap-3">
          <div className="min-w-0">{renderCardBody(item)}</div>
          {renderPhoneActions(item)}
          <div className="hidden sm:block">{renderActions(item)}</div>
        </div>
      </div>
    )
  }

  const allTabDefs: Array<{ id: TabId; label: string; count: number; alert?: number }> = [
    { id: 'up_next', label: 'Up Next', count: upNextItems.length, alert: counts?.dueNow || 0 },
    { id: 'insurance', label: featureTabs.handoffLabel, count: insuranceItems.length },
    { id: 'didnt_sit', label: "Didn't Sit", count: didntSitItems.length },
    { id: 'knockback', label: 'Knockbacks', count: knockbackItems.length },
    { id: 'storm', label: 'Storm (est.)', count: stormItems.length },
  ]
  const tabDefs = allTabDefs.filter((t) => featureTabs.showStorm || t.id !== 'storm')

  const tabItems: Record<TabId, QueueItem[]> = {
    up_next: upNextItems,
    insurance: insuranceItems,
    didnt_sit: didntSitItems,
    knockback: knockbackItems,
    storm: stormItems,
  }

  const callResults = modalItem?.followUpKind === 'knockback' ? KNOCKBACK_CALL_RESULTS : CALL_RESULTS

  const tapShield = tapGuard ? <div data-testid="tap-guard" aria-hidden className="fixed inset-0 z-[70]" /> : null

  // Inside-sales rep: one lead at a time — the queue decides, the rep dials.
  if (viewerIsRep) {
    return (
      <PageShell width="detail" className={workItem ? 'max-sm:pb-36' : undefined}>
        <PageHeader title="Next Call" meta={`${upNextItems.length} to call · ${loggedToday} logged today`} className="pb-0" />

        {error && <div className="rounded-card border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>}

        {loading ? (
          <Card className="p-8 text-center">Loading…</Card>
        ) : workItem ? (
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card className="p-4 sm:p-6">
              {renderCardBody(workItem, true)}
              <div className="mt-5 border-t border-surface-line pt-4">{renderActions(workItem, true)}</div>
            </Card>
            {workQueue.length > 1 ? (
              <Card className="hidden p-2 lg:block">
                <h2 className="px-2 py-1 text-ui-lg font-semibold">Up next</h2>
                <ul className="max-h-[32rem] divide-y divide-surface-line overflow-y-auto">
                  {workQueue.map((q) => (
                    <li key={q.id}>
                      <div aria-current={q.id === workItem.id ? 'true' : undefined} className={`flex min-h-tap w-full items-center justify-between gap-3 rounded-box px-2 py-2 ${q.id === workItem.id ? 'bg-accent-soft' : ''}`}>
                        <span className="min-w-0 break-words text-ui-base font-medium">{q.customerName}</span>
                        <span className="shrink-0">{urgencyBadge(q)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </div>
        ) : (
          <Card className="p-8 text-center">
            <p className="text-ui-lg font-semibold">Nothing to call right now.</p>
            {nextScheduled?.follow_up_at && (
              <p className="mt-2 text-ui-base">
                Next scheduled call: {formatEtDateTime(nextScheduled.follow_up_at)} — {nextScheduled.customerName}
              </p>
            )}
          </Card>
        )}

        {/* Flush on the tab bar, so the card never shows through between the two. */}
        {workItem && !loading && !modalItem && (
          <BottomBar nav className={cn(ON_TAB_BAR, 'sm:hidden')}>{renderCallBar(workItem)}</BottomBar>
        )}

        {tapShield}
        {modalItem && renderLogModal()}

        <CloseScheduleModal
          open={scheduleModalOpen}
          onClose={() => setScheduleModalOpen(false)}
          onConfirm={handleScheduleConfirm}
          closeDurationMinutes={inspectionDuration}
          users={scheduleUsers}
          teams={scheduleTeams}
        />
      </PageShell>
    )
  }

  return (
    <div className="min-h-screen bg-surface-subtle">
      <PageShell width="list">
        <PageHeader
          title="Inside Sales"
          meta={
            <>
              <span className="hidden sm:inline">Calls are in order. Start at the top.</span>
              {/* Phone: the tiles' numbers in one line, so the first call is on screen. */}
              {counts ? (
                <span className="text-ink sm:hidden">
                  <strong className={counts.dueNow > 0 ? 'text-red-800' : undefined}>{counts.dueNow} due</strong> · {counts.neverAttempted} never called · {loggedToday} logged today
                </span>
              ) : null}
            </>
          }
          className="pb-0"
          primary={upNextItems.length > 0 ? (
            <Button type="button" onClick={() => { setWorkIndex(0); setSessionLogged(0); setWorkMode(true) }}>
              Start calling ({upNextItems.length})
            </Button>
          ) : undefined}
        />

        <div className="hidden sm:block">
          <StatTiles
            tiles={[
              { label: 'Due / overdue', value: counts ? counts.dueNow : null, tone: counts && counts.dueNow > 0 ? 'bad' : undefined },
              { label: 'Never called', value: counts ? counts.neverAttempted : null },
              { label: 'Ready now', value: counts ? counts.readyToCall : null },
              { label: 'Logged today', value: counts ? loggedToday : null },
            ]}
          />
        </div>

        {error && <div className="rounded-card border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>}

        <div className="flex gap-2 sm:flex-wrap max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:py-1 max-sm:[&>*]:shrink-0">
          {tabDefs.map((tab) => (
            <Chip key={tab.id} on={activeTab === tab.id} className={activeTab === tab.id ? 'text-ink' : undefined} onClick={() => { setActiveTab(tab.id); setShown(LIST_STEP) }}>
              {tab.label} ({tab.count}){tab.alert && tab.alert > 0 ? <span className="max-sm:hidden">&nbsp;· {tab.alert} due</span> : null}
            </Chip>
          ))}
        </div>

        {loading ? (
          <Card className="p-8 text-center">Loading queue…</Card>
        ) : tabItems[activeTab].length > 0 ? (
          <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{tabItems[activeTab].slice(0, shown).map(renderRow)}</div>
            {tabItems[activeTab].length > shown ? (
              <Button type="button" variant="secondary" className="mx-auto" onClick={() => setShown((n) => n + LIST_STEP)}>
                Show more ({tabItems[activeTab].length - shown} left)
              </Button>
            ) : null}
          </>
        ) : (
          <Card className="p-8 text-center">{activeTab === 'up_next' ? 'Nothing to call right now.' : 'No leads in this queue.'}</Card>
        )}
      </PageShell>

      {/* Work mode: one lead at a time, ordered by the engine */}
      {workMode && (
        <div ref={sessionRef} className="fixed inset-0 z-40 overflow-y-auto bg-black/90">
          <div className="mx-auto max-w-2xl px-4 py-8 max-sm:pb-28">
            <div className="mb-4 flex items-center justify-between text-white">
              <p className="text-sm font-semibold">
                Call session · {Math.min(workIndex + 1, workQueue.length)} of {workQueue.length} · logged {sessionLogged}
              </p>
              <button
                type="button"
                onClick={() => setWorkMode(false)}
                className="min-h-tap min-w-tap rounded-lg border border-white/30 px-4 py-1.5 text-sm font-medium hover:bg-white/10"
              >
                Exit
              </button>
            </div>
            {workItem ? (
              <div className="rounded-2xl bg-white p-6 shadow-2xl">
                {renderCardBody(workItem, true)}
                <div className="mt-5 border-t pt-4">{renderActions(workItem, true)}</div>
                <BottomBar className="sm:hidden">{renderCallBar(workItem)}</BottomBar>
              </div>
            ) : (
              <div className="rounded-2xl bg-white p-8 text-center text-gray-700">
                Queue cleared. Nothing left to call.
              </div>
            )}
          </div>
        </div>
      )}

      {tapShield}
      {modalItem && renderLogModal()}

      <CloseScheduleModal
        open={scheduleModalOpen}
        onClose={() => setScheduleModalOpen(false)}
        onConfirm={handleScheduleConfirm}
        closeDurationMinutes={inspectionDuration}
        users={scheduleUsers}
        teams={scheduleTeams}
      />
    </div>
  )

  function renderLogModal() {
    if (!modalItem) return null
    return (
      <Dialog open onOpenChange={(open) => { if (!open) closeModal() }}>
        <DialogContent title={`${modalMode === 'reschedule' ? 'Reschedule follow-up' : 'Log call'} — ${modalItem.customerName}`} className="gap-0 sm:max-w-md">
            {modalMode === 'log' && (
              <div className="mt-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">Outcome</label>
                <div className="grid grid-cols-2 gap-2">
                  {callResults.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => pickCallResult(r)}
                      className={`min-h-tap rounded-lg border px-3 py-2.5 text-sm font-medium ${
                        callResult === r
                          ? 'border-brand-600 bg-brand-50 text-brand-900'
                          : 'border-gray-300 bg-white text-gray-700 hover:border-gray-400'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {modalMode === 'log' && callResult === 'Spoke with them' && (
              <div className="mt-3">
                <label className="block text-sm font-medium text-gray-700 mb-2">Spoke with (optional)</label>
                <input
                  type="text"
                  value={spokeWith}
                  onChange={(e) => setSpokeWith(e.target.value)}
                  className="min-h-tap w-full rounded-lg border border-gray-300 px-3 py-2 text-base"
                  placeholder="Name of person spoken to"
                />
              </div>
            )}

            <div className="mt-3">
              <label className="block text-sm font-medium text-gray-700 mb-2">Notes (optional)</label>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                className="w-full resize-none rounded-lg border border-gray-300 px-3 py-2 text-base"
              />
            </div>

            <div className="mt-3">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Next follow-up <span className="text-gray-600 font-normal">(ET{modalMode === 'log' && nextFollowUp && !nextFollowUpTouched ? ', auto-suggested' : ''})</span>
              </label>
              {modalItem.followUpKind === 'knockback' && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {[2, 4, 6].map((mo) => (
                    <button
                      key={mo}
                      type="button"
                      onClick={() => {
                        setNextFollowUp(isoToEtDatetimeLocalInput(addCalendarMonthsIso(mo)))
                        setNextFollowUpTouched(true)
                      }}
                      className="min-h-tap rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:border-amber-400"
                    >
                      +{mo} months
                    </button>
                  ))}
                </div>
              )}
              <input
                type="datetime-local"
                value={nextFollowUp}
                onChange={(e) => {
                  setNextFollowUp(e.target.value)
                  setNextFollowUpTouched(true)
                }}
                className="min-h-tap w-full rounded-lg border border-gray-300 px-3 py-2 text-base"
              />
            </div>

            {actionError && <p role="alert" className="mt-3 text-sm font-medium text-red-700">{actionError}</p>}

            <DialogFooter className="mt-5">
              <Button type="button" variant="secondary" onClick={closeModal}>
                Cancel
              </Button>
              <Button type="button" onClick={handleModalSubmit} disabled={moving}>
                {moving ? 'Saving…' : 'Save'}
              </Button>
            </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
}
