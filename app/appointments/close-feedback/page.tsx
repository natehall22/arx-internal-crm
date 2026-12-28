'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Nav from '@/components/Nav'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { bookVisitHref } from '@/lib/appointment-outcome'
import { roofSectionsAvailable } from '@/lib/org-profile'
import type { SchedulingPeople } from '@/lib/scheduling-people'
import CloseScheduleModal, { type CloseScheduleConfirm } from '@/components/appointments/CloseScheduleModal'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import Link from 'next/link'
import BackLink from '@/components/BackLink'
import { PageHeader } from '@/components/ui/page-header'
import FeedbackSteps, { choiceClass, feedbackField, type FeedbackStep } from '@/components/inspection/FeedbackSteps'
import {
  DEFAULT_CLOSE_OUTCOMES,
  closeOutcomeNeedsVisit,
  getCloseOutcomeAction,
  getCloseOutcomeInsideSalesHandoff,
  sortCloseOutcomes,
  type CloseOutcomeConfigRow,
} from '@/lib/close-outcomes'
import { visibleOutcomeRows } from '@/lib/inspection-outcomes'
import { FEEDBACK_PROMPT_DISPLAY_TIMEZONE, calendarDateYmdInTimezone } from '@/lib/scheduling-prompt'

/** What the scheduler needs for the next visit (`/api/close-appointments/context?book=1`). */
type Booking = SchedulingPeople & { can_book: boolean; closer_user_id: string | null; duration_minutes: number; notes: string | null; opportunity: { customer_name: string | null; address_text: string | null } }

/**
 * A close visit: its question cards, then the one scheduler when the answer needs another visit. `book=1` opens on the scheduler (Moving
 * to close on an inspection, and "Book the visit" on the deal). The answer is always saved first; leaving the scheduler loses nothing.
 */
export default function CloseAppointmentFeedbackPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const opportunityId = searchParams.get('opportunity_id')
  const closeId = searchParams.get('id')
  const scheduledAppointmentId = searchParams.get('scheduled_appointment_id')

  const [loading, setLoading] = useState(true)
  const [contextOk, setContextOk] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [booking, setBooking] = useState<Booking | null>(null)
  const sending = useRef(false)

  /** The calendar visit being answered (a link by close row learns it from the row). */
  const [visitId, setVisitId] = useState<string | null>(scheduledAppointmentId)
  const [customerName, setCustomerName] = useState<string>('—')
  const [closerName, setCloserName] = useState<string | null>(null)
  const [address, setAddress] = useState<string>('—')
  const [scheduledFor, setScheduledFor] = useState<string | null>(null)

  const [outcome, setOutcome] = useState<string | null>(null)
  const features = useOrgFeatures()
  const insuranceOn = features.insurance
  const hasRoofReport = roofSectionsAvailable(useOrgProfile(), features).report
  const [outcomeRows, setOutcomeRows] = useState<CloseOutcomeConfigRow[]>(() =>
    sortCloseOutcomes([...DEFAULT_CLOSE_OUTCOMES], { includeInactive: false })
  )
  const [notes, setNotes] = useState('')
  const [insuranceFollowUpDate, setInsuranceFollowUpDate] = useState('')
  const [insuranceFollowUpTime, setInsuranceFollowUpTime] = useState('')
  const [knockbackReason, setKnockbackReason] = useState<string | null>(null)
  const [knockbackMonths, setKnockbackMonths] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/close-appointments/outcomes', { credentials: 'same-origin' })
        if (!res.ok) return
        const data = await res.json()
        if (!cancelled && Array.isArray(data.outcomes) && data.outcomes.length > 0) {
          setOutcomeRows(data.outcomes)
        }
      } catch {
        // keep defaults
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const reportLabel = 'Open roof report' // roofing-ok: shown only when the company has roof reports (hasRoofReport)
  const dealHref = opportunityId ? `/opportunities/${opportunityId}` : '/dashboard'
  const startBooking = searchParams.get('book') === '1'

  /** The answer's own save already opened the scheduler: the address change it makes does not load it again. */
  const opened = useRef(false)
  const loadBooking = useCallback(async (visitId: string | null) => {
    opened.current = true
    const params = new URLSearchParams({ opportunity_id: opportunityId ?? '', book: '1', ...(visitId ? { scheduled_appointment_id: visitId } : {}) })
    const res = await fetch(`/api/close-appointments/context?${params}`, { credentials: 'same-origin' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'Could not open the scheduler')
    setCustomerName(data.opportunity?.customer_name || '—')
    setAddress(data.opportunity?.address_text || '—')
    setBooking(data)
  }, [opportunityId])

  const loadContext = useCallback(async () => {
    if (opportunityId && startBooking) {
      if (opened.current) return
      try {
        await loadBooking(scheduledAppointmentId)
        setContextOk(true)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load')
      } finally {
        setLoading(false)
      }
      return
    }
    if (!opportunityId || (!closeId && !scheduledAppointmentId)) {
      // Opened with nothing to give feedback on: the list of visits, not an error.
      router.replace('/appointments')
      return
    }

    try {
      let url = `/api/close-appointments/context?opportunity_id=${encodeURIComponent(opportunityId)}`
      if (closeId) {
        url += `&id=${encodeURIComponent(closeId)}`
      } else if (scheduledAppointmentId) {
        url += `&scheduled_appointment_id=${encodeURIComponent(scheduledAppointmentId)}`
      }

      const response = await fetch(url, { credentials: 'same-origin' })
      if (!response.ok) {
        if (response.status === 401) {
          router.push('/login')
          return
        }
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to load')
      }

      const data = await response.json()
      setCustomerName(data.opportunity?.customer_name || '—')
      setCloserName(data.closer_name || null)
      setAddress(data.opportunity?.address_text || '—')

      if (data.mode === 'close_row' && data.close_appointment) {
        setScheduledFor(data.close_appointment.scheduled_for)
        setVisitId(data.close_appointment.scheduled_appointment_id ?? null)
        if (data.close_appointment.outcome) {
          setOutcome(String(data.close_appointment.outcome))
        }
        if (data.close_appointment.notes) {
          setNotes(data.close_appointment.notes)
        }
      } else if (data.mode === 'legacy_scheduled' && data.scheduled_appointment) {
        setScheduledFor(data.scheduled_appointment.scheduled_for)
      }
      setContextOk(true)
    } catch (err) {
      setContextOk(false)
      setError(err instanceof Error ? err.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [opportunityId, closeId, scheduledAppointmentId, router, startBooking, loadBooking])

  useEffect(() => {
    loadContext()
  }, [loadContext])

  const handleSubmit = async () => {
    if (!outcome || !opportunityId) {
      setError('Please select an outcome')
      return
    }

    if (outcome?.toLowerCase() === 'insurance_follow_up' && (!insuranceFollowUpDate || !insuranceFollowUpTime)) {
      setError('Please select a date and time for the insurance follow-up')
      return
    }

    if ((knockbackReason && !knockbackMonths) || (!knockbackReason && knockbackMonths)) {
      setError('Knockback requires both a reason and follow-up months')
      return
    }

    // Off until it fails: a second tap would send the answer twice.
    if (sending.current) return
    sending.current = true
    setSubmitting(true)
    setError(null)

    try {
      const body: Record<string, string | number | undefined | null> = {
        opportunity_id: opportunityId,
        outcome,
        notes: notes || undefined,
        knockback_reason: knockbackReason || null,
        knockback_follow_up_months: knockbackMonths || null,
      }
      if (outcome?.toLowerCase() === 'insurance_follow_up') {
        body.follow_up_date = `${insuranceFollowUpDate}T${insuranceFollowUpTime}`
      }
      if (closeId) {
        body.close_appointment_id = closeId
      }
      if (scheduledAppointmentId) {
        body.scheduled_appointment_id = scheduledAppointmentId
      }

      const response = await fetch('/api/close-appointments/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      })

      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error || 'Failed to submit')
      }

      if (data.needs_visit) {
        // Reload and Back open the scheduler, not the question that is already answered.
        window.history.replaceState(null, '', `${window.location.pathname}?${bookVisitHref(opportunityId, visitId).split('?')[1]}`)
        await loadBooking(visitId).catch(() => router.replace(dealHref))
        return
      }
      setSuccess('Feedback Submitted!')
      setTimeout(() => router.replace(dealHref), 2000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit')
      sending.current = false
      setSubmitting(false)
    }
  }

  const [bookingNow, setBookingNow] = useState(false)
  const posting = useRef(false)
  const bookVisit = async (slot: CloseScheduleConfirm) => {
    if (posting.current) return
    posting.current = true
    setBookingNow(true)
    try {
      const res = await fetch('/api/inspections/schedule-close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(visitId ? { original_appointment_id: visitId } : { opportunity_id: opportunityId }),
          scheduled_for: slot.scheduledLocal,
          use_round_robin: slot.useRoundRobin,
          team_id: slot.teamId,
          closer_user_id: slot.closerUserId,
          notes: booking?.notes || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not book this visit. Try again.')
      setSuccess('Visit booked')
      setTimeout(() => router.replace(dealHref), 1500)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not book this visit. Try again.')
      posting.current = false
      setBookingNow(false)
    }
  }

  const minDateYmd = calendarDateYmdInTimezone(FEEDBACK_PROMPT_DISPLAY_TIMEZONE)

  const showKnockbackPrompt = (() => {
    if (!outcome) return false
    const norm = outcome.toLowerCase()
    if (norm === 'insurance_follow_up' || norm === 'waiting_on_insurance') return false
    const action = getCloseOutcomeAction(outcomeRows, outcome)
    if (action === 'won' || action === 'lost') return false
    if (getCloseOutcomeInsideSalesHandoff(outcomeRows, outcome).enabled) return false
    return true
  })()

  const formatEt = (iso: string) =>
    new Date(iso).toLocaleString('en-US', {
      timeZone: FEEDBACK_PROMPT_DISPLAY_TIMEZONE,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-2xl mx-auto px-4 py-8">
          <div className="animate-pulse">
            <div className="h-8 bg-gray-200 rounded w-1/2 mb-4"></div>
            <div className="h-64 bg-gray-200 rounded"></div>
          </div>
        </div>
      </div>
    )
  }

  if (success) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-2xl mx-auto px-4 py-8">
          <div className="bg-green-50 border border-green-200 rounded-xl p-8 text-center">
            <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 className="text-xl font-semibold text-green-800 mb-2">{success}</h2>
            <p className="text-green-600">Returning to the opportunity…</p>
          </div>
        </div>
      </div>
    )
  }

  if (booking) {
    // Opened from the deal there is no answer to speak of.
    const saved = visitId ? 'Your answer is saved. ' : ''
    return (
      <div className="min-h-screen bg-surface-subtle">
        <Nav />
        <div className="mx-auto max-w-2xl px-4 pb-[calc(5rem+var(--safe-area-inset-bottom))] pt-4">
          <PageHeader title="Next visit" />
          <section className="rounded-card border border-surface-line bg-surface p-4 text-base text-ink shadow-card">
            <p className="break-words font-semibold">{customerName}</p>
            <p className="break-words">{address}</p>
            <p className="mt-3">{`${saved}${booking.can_book ? 'The next visit is not booked yet.' : 'You can’t book visits: ask the office to book the next one.'}`}</p>
            <div className="mt-4 flex flex-col gap-2">
              {hasRoofReport ? <Button asChild variant="secondary" className="min-h-[52px] text-base"><Link href={`/opportunities/${opportunityId}/report`}>{reportLabel}</Link></Button> : null}
              <Button asChild variant="secondary" className="min-h-[52px] text-base"><Link href={dealHref}>Go to the deal</Link></Button>
            </div>
          </section>
        </div>
        {booking.can_book ? (
          <CloseScheduleModal
            open
            onClose={() => router.replace(dealHref)}
            onConfirm={(slot) => void bookVisit(slot)}
            busy={bookingNow}
            closeDurationMinutes={booking.duration_minutes}
            slotKind="close"
            users={booking.users}
            teams={booking.teams}
            initialCloserId={booking.closer_user_id}
            modalTitle="Book the next visit"
            intro={<><p className="break-words font-semibold">{customerName}</p><p className="break-words">{address}</p><p className="mt-2">{saved}Pick who goes, then a time.</p></>}
            summaryHint="You will be asked how it went after this visit."
          />
        ) : null}
      </div>
    )
  }

  // No ids at all: already on the way to the list.
  if (!opportunityId || (!startBooking && !closeId && !scheduledAppointmentId)) return null

  if (!loading && !contextOk) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-2xl mx-auto px-4 py-8">
          <div className="bg-red-50 border border-red-200 rounded-xl p-8 text-center">
            <p className="text-red-700">{error || 'Unable to load this page.'}</p>
            <Link href={dealHref} className="mt-4 inline-block text-brand-700 hover:text-brand-900">
              {opportunityId ? 'Go to the deal' : 'Return to Dashboard'}
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const steps: FeedbackStep[] = [
    {
      key: 'outcome',
      title: 'What happened?',
      ready: !!outcome,
      body: (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {visibleOutcomeRows(outcomeRows, insuranceOn).map((row) => {
            const selected = outcome != null && row.id.toLowerCase() === outcome.toLowerCase()
            return (
              <button
                key={row.id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setOutcome(row.id)
                  setKnockbackReason(null)
                  setKnockbackMonths(null)
                }}
                className={choiceClass(selected)}
              >
                <span aria-hidden className={`h-4 w-4 shrink-0 rounded-full ${row.color?.startsWith('#') ? '' : 'bg-gray-500'}`} style={row.color?.startsWith('#') ? { backgroundColor: row.color } : undefined} />
                <span className="min-w-0 break-words">
                  {row.label}
                  {row.description ? <span className="block text-base font-normal">{row.description.replace('Schedule when to return (same as inspection feedback)', 'Pick a date to go back')}</span> : null}
                </span>
              </button>
            )
          })}
        </div>
      ),
    },
  ]
  if (outcome?.toLowerCase() === 'insurance_follow_up') {
    steps.push({
      key: 'follow-up',
      title: 'When is the insurance follow-up?',
      ready: !!insuranceFollowUpDate && !!insuranceFollowUpTime,
      body: (
        <div className="flex flex-col gap-3">
          <p className="text-base text-ink">You’ll be asked for feedback after it.</p>
          <label className="block text-base font-semibold text-ink">Date<input type="date" value={insuranceFollowUpDate} onChange={(e) => setInsuranceFollowUpDate(e.target.value)} min={minDateYmd} className={`${feedbackField} mt-1`} /></label>
          <label className="block text-base font-semibold text-ink">Time<input type="time" value={insuranceFollowUpTime} onChange={(e) => setInsuranceFollowUpTime(e.target.value)} className={`${feedbackField} mt-1`} /></label>
        </div>
      ),
    })
  }
  if (showKnockbackPrompt) {
    steps.push({
      key: 'knockback',
      title: 'Send to the follow-up queue?',
      // Both or neither: a reason alone (or months alone) is refused.
      ready: !knockbackReason === !knockbackMonths,
      optional: true,
      body: (
        <div className="flex flex-col gap-2">
          <p className="text-base text-ink">Skip this with Next if not.</p>
          {[
            { id: 'credit_fail', label: 'Credit fail' },
            { id: 'not_ready', label: 'Not ready' },
            { id: 'price_objection', label: 'Price objection' },
          ].map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={knockbackReason === r.id}
              onClick={() => {
                // A second tap takes it back.
                setKnockbackReason(knockbackReason === r.id ? null : r.id)
                if (knockbackReason === r.id) setKnockbackMonths(null)
              }}
              className={choiceClass(knockbackReason === r.id)}
            >
              {r.label}
            </button>
          ))}
          {knockbackReason && (
            <>
              <p className="mt-2 text-base font-semibold text-ink">Call back in</p>
              <div className="grid grid-cols-3 gap-2">
                {[2, 4, 6].map((mo) => (
                  <button key={mo} type="button" aria-pressed={knockbackMonths === mo} onClick={() => setKnockbackMonths(mo)} className={`${choiceClass(knockbackMonths === mo)} justify-center !px-2`}>
                    {mo} months
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      ),
    })
  }
  const goesBack = closeOutcomeNeedsVisit(outcomeRows, outcome)
  steps.push({
    key: 'notes',
    title: 'Any notes?',
    ready: !!outcome,
    body: (
      <div className="flex flex-col gap-3">
        <div className="text-base text-ink">
          {scheduledFor ? <p>Visit: {formatEt(scheduledFor)} (ET)</p> : null}
          {closerName ? <p>Closer: {closerName}</p> : null}
          {goesBack ? <p className="mt-2 font-semibold">Next you book the visit.</p> : null}
        </div>
        <label className="block text-base font-semibold text-ink">
          Notes (optional)
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} className={`${feedbackField} mt-1 resize-none py-3 leading-normal`} />
        </label>
      </div>
    ),
  })

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className="mx-auto max-w-2xl px-4 pb-[calc(5rem+var(--safe-area-inset-bottom))] pt-4">
        <BackLink href={opportunityId ? `/opportunities/${opportunityId}` : '/dashboard'} label="Opportunity" />
        <PageHeader title="Close feedback" />
        <div className="mb-3 text-ui-base text-ink">
          <p className="break-words font-semibold">{customerName}</p>
          <p className="break-words">{address}</p>
        </div>
        <FeedbackSteps steps={steps} error={error} submitting={submitting} onSubmit={() => void handleSubmit()} fix={scheduledAppointmentId ? `outcome:${scheduledAppointmentId}` : undefined} />
      </div>
    </div>
  )
}
