'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Nav from '@/components/Nav'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import Link from 'next/link'
import BackLink from '@/components/BackLink'
import { PageHeader } from '@/components/ui/page-header'
import FeedbackSteps, { choiceClass, feedbackField, type FeedbackStep } from '@/components/inspection/FeedbackSteps'
import {
  DEFAULT_CLOSE_OUTCOMES,
  getCloseOutcomeAction,
  getCloseOutcomeInsideSalesHandoff,
  sortCloseOutcomes,
  type CloseOutcomeConfigRow,
} from '@/lib/close-outcomes'
import { visibleOutcomeRows } from '@/lib/inspection-outcomes'
import { FEEDBACK_PROMPT_DISPLAY_TIMEZONE, calendarDateYmdInTimezone } from '@/lib/scheduling-prompt'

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
  const [success, setSuccess] = useState(false)

  const [customerName, setCustomerName] = useState<string>('—')
  const [closerName, setCloserName] = useState<string | null>(null)
  const [address, setAddress] = useState<string>('—')
  const [scheduledFor, setScheduledFor] = useState<string | null>(null)

  const [outcome, setOutcome] = useState<string | null>(null)
  const insuranceOn = useOrgFeatures().insurance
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

  const loadContext = useCallback(async () => {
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
  }, [opportunityId, closeId, scheduledAppointmentId, router])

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

      setSuccess(true)
      setTimeout(() => router.replace(`/opportunities/${opportunityId}`), 2000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit')
    } finally {
      setSubmitting(false)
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
            <h2 className="text-xl font-semibold text-green-800 mb-2">Feedback Submitted!</h2>
            <p className="text-green-600">Returning to the opportunity…</p>
          </div>
        </div>
      </div>
    )
  }

  // No ids at all: already on the way to the list.
  if (!opportunityId || (!closeId && !scheduledAppointmentId)) return null

  if (!loading && !contextOk) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-2xl mx-auto px-4 py-8">
          <div className="bg-red-50 border border-red-200 rounded-xl p-8 text-center">
            <p className="text-red-700">{error || 'Unable to load this page.'}</p>
            <Link href="/dashboard" className="mt-4 inline-block text-brand-700 hover:text-brand-900">
              Return to Dashboard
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
  steps.push({
    key: 'notes',
    title: 'Any notes?',
    ready: !!outcome,
    body: (
      <div className="flex flex-col gap-3">
        <div className="text-base text-ink">
          {scheduledFor ? <p>Visit: {formatEt(scheduledFor)} (ET)</p> : null}
          {closerName ? <p>Closer: {closerName}</p> : null}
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
