'use client'

import { useState, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Nav from '@/components/Nav'
import { useOrgFeatures, useOrgTimeZone } from '@/hooks/useOrgFeatures'
import Link from 'next/link'
import BackLink from '@/components/BackLink'
import CloseVisitDebriefWizard from '@/components/inspection/CloseVisitDebriefWizard'
import {
  DEFAULT_INSPECTION_OUTCOMES,
  inspectionOutcomeRequiresCloseSchedule,
  sortActiveOutcomes,
  visibleOutcomeRows,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { easternDatetimeLocalToUtcIso, getEasternTodayIso } from '@/lib/eastern-datetime'
import {
  buildInsuranceHandoffContext,
  defaultInsuranceCallDate,
  isInsuranceFollowUpOutcomeId,
  isRescheduledOutcomeId,
} from '@/lib/insurance-call-booking'
import PhoneLink from '@/components/PhoneLink'
import { Phone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import FeedbackSteps, { choiceClass, feedbackField, type FeedbackStep } from '@/components/inspection/FeedbackSteps'
import { todayYmd } from '@/lib/timezone'

interface Appointment {
  id: string
  scheduled_for: string
  duration_minutes: number
  address_text: string | null
  notes: string | null
  status: string
  leads?: {
    homeowner_name: string | null
    phone: string | null
  }
  setter?: {
    full_name: string | null
  }
}

interface Lead {
  id: string
  homeowner_name: string | null
  phone: string | null
  address_text: string | null
  inspection_scheduled_for: string | null
}

export default function AppointmentFeedbackPage() {
  const timeZone = useOrgTimeZone()
  const router = useRouter()
  const searchParams = useSearchParams()
  const appointmentId = searchParams.get('id')
  const leadId = searchParams.get('lead_id')
  const redirectPath = leadId ? `/leads/${leadId}` : '/dashboard'

  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [appointment, setAppointment] = useState<Appointment | null>(null)
  const [lead, setLead] = useState<Lead | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  // Form state — outcome id from org settings (admin Inspection Outcomes)
  const insuranceOn = useOrgFeatures().insurance
  const [outcomeRows, setOutcomeRows] = useState<InspectionOutcomeConfigRow[]>(() =>
    sortActiveOutcomes([...DEFAULT_INSPECTION_OUTCOMES])
  )
  const [outcome, setOutcome] = useState<string | null>(null)
  const [feedbackNotes, setFeedbackNotes] = useState('')
  
  // Reschedule state
  const [showReschedule, setShowReschedule] = useState(false)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [rescheduleTime, setRescheduleTime] = useState('')

  // Inside-sales handoff state (insurance call booking + structured context for the call center)
  const [insuranceCallDate, setInsuranceCallDate] = useState(() => defaultInsuranceCallDate())
  const [insuranceCallTime, setInsuranceCallTime] = useState('10:00')
  const [claimFiled, setClaimFiled] = useState('')
  const [insuranceCarrier, setInsuranceCarrier] = useState('')
  const [claimNumber, setClaimNumber] = useState('')
  const [adjusterMeeting, setAdjusterMeeting] = useState('')
  const [decisionMaker, setDecisionMaker] = useState('')
  const [bestCallWindow, setBestCallWindow] = useState('')
  const [contextLine, setContextLine] = useState('')
  
  const [schedulingUsers, setSchedulingUsers] = useState<
    Array<{ id: string; full_name: string; has_calendar?: boolean }>
  >([])
  const [schedulingTeams, setSchedulingTeams] = useState<Array<{ id: string; name: string }>>([])
  const [closeDurationMinutes, setCloseDurationMinutes] = useState(60)
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const [closeVisitDebrief, setCloseVisitDebrief] = useState<{ opportunityId: string } | null>(null)

  useEffect(() => {
    if (appointmentId) {
      loadAppointment()
    } else if (leadId) {
      loadLead()
    } else {
      // Opened with nothing to give feedback on: the list of visits, not an error.
      router.replace('/appointments')
    }
  }, [appointmentId, leadId])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/canvass/data')
        if (!res.ok) return
        const data = await res.json()
        if (cancelled) return
        if (Array.isArray(data.users)) {
          setSchedulingUsers(
            data.users.map((u: { id: string; full_name: string; has_calendar?: boolean }) => ({
              id: u.id,
              full_name: u.full_name,
              has_calendar: u.has_calendar,
            }))
          )
        }
        if (Array.isArray(data.teams)) {
          setSchedulingTeams(data.teams.map((t: { id: string; name: string }) => ({ id: t.id, name: t.name })))
        }
        if (typeof data.closeDurationMinutes === 'number' && data.closeDurationMinutes > 0) {
          setCloseDurationMinutes(data.closeDurationMinutes)
        }
        if (typeof data.currentUserRole === 'string') {
          setCurrentUserRole(data.currentUserRole)
        }
        if (typeof data.currentUserId === 'string') {
          setCurrentUserId(data.currentUserId)
        }
      } catch {
        /* non-fatal */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/inspections/outcomes')
        if (!res.ok) return
        const data = await res.json()
        const rows = data?.outcomes as InspectionOutcomeConfigRow[] | undefined
        if (cancelled || !Array.isArray(rows) || rows.length === 0) return
        setOutcomeRows(sortActiveOutcomes(rows))
      } catch {
        /* keep defaults */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const loadAppointment = async () => {
    try {
      const response = await fetch(`/api/appointments/${appointmentId}`)
      
      if (!response.ok) {
        if (response.status === 401) {
          router.push('/login')
          return
        }
        // If appointment not found but we have a lead_id, fall back to loading the lead
        if (response.status === 404 && leadId) {
          console.log('Appointment not found, falling back to lead_id:', leadId)
          await loadLead()
          return
        }
        throw new Error('Failed to load appointment')
      }

      const data = await response.json()
      setAppointment(data.appointment)
    } catch (err) {
      // If we have a lead_id, try to fall back to it
      if (leadId) {
        console.log('Appointment load failed, falling back to lead_id:', leadId)
        await loadLead()
        return
      }
      setError(err instanceof Error ? err.message : 'Failed to load appointment')
    } finally {
      setLoading(false)
    }
  }

  const loadLead = async () => {
    try {
      const response = await fetch(`/api/leads/${leadId}`)
      
      if (!response.ok) {
        if (response.status === 401) {
          router.push('/login')
          return
        }
        throw new Error('Failed to load lead')
      }

      const data = await response.json()
      setLead(data.lead)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load lead')
    } finally {
      setLoading(false)
    }
  }

  const handleOutcomeChange = (newOutcomeId: string) => {
    setOutcome(newOutcomeId)
    setShowReschedule(isRescheduledOutcomeId(newOutcomeId))
  }

  const handleSubmit = async () => {
    if (!outcome) {
      setError('Please select an outcome')
      return
    }

    // Reschedule only works with appointment ID
    if (isRescheduledOutcomeId(outcome) && !appointmentId) {
      setError('Cannot reschedule without an existing appointment. Please select a different outcome.')
      return
    }

    if (isInsuranceFollowUpOutcomeId(outcome) && (!insuranceCallDate || !insuranceCallTime)) {
      setError('Pick the insurance call date and time')
      return
    }

    if (isInsuranceFollowUpOutcomeId(outcome) && !claimFiled) {
      setError('Select whether the claim was filed')
      return
    }

    if (isRescheduledOutcomeId(outcome) && (!rescheduleDate || !rescheduleTime)) {
      setError('Please select a new date and time for the reschedule')
      return
    }

    setSubmitting(true)
    setError(null)

    const handoffContextPayload = buildInsuranceHandoffContext({
      claimFiled,
      insuranceCarrier,
      claimNumber,
      adjusterMeeting,
      decisionMaker,
      bestCallWindow,
      contextLine,
    })

    try {
      if (isRescheduledOutcomeId(outcome)) {
        // Handle reschedule - send local time string directly
        const localDateTime = `${rescheduleDate}T${rescheduleTime}`
        
        const response = await fetch('/api/inspections/reschedule', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            original_appointment_id: appointmentId,
            new_scheduled_for: localDateTime,
            notes: feedbackNotes || 'Rescheduled via feedback form',
          }),
        })

        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.error || 'Failed to reschedule')
        }

        setSuccess(true)
        setTimeout(() => router.replace(redirectPath), 2000)
      } else if (
        outcome &&
        inspectionOutcomeRequiresCloseSchedule(
          outcomeRows.find((o) => o.id === outcome) ?? { id: outcome, label: '' }
        )
      ) {
        const statusResponse = await fetch('/api/inspections/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appointment_id: appointmentId || undefined,
            lead_id: leadId || undefined,
            outcome,
            notes: feedbackNotes,
            setter_feedback: feedbackNotes,
          }),
        })

        if (!statusResponse.ok) {
          const data = await statusResponse.json()
          throw new Error(data.error || 'Failed to submit feedback')
        }

        const statusData = (await statusResponse.json()) as { opportunity_id?: string | null }
        if (!statusData.opportunity_id) {
          throw new Error(
            'Could not resolve an opportunity for this lead. Ensure Moving to Close is allowed for your org and try again.'
          )
        }

        setCloseVisitDebrief({ opportunityId: statusData.opportunity_id })
        return
      } else if (outcome && isInsuranceFollowUpOutcomeId(outcome)) {
        const insuranceCallIso = easternDatetimeLocalToUtcIso(
          `${insuranceCallDate}T${insuranceCallTime}`
        )
        if (!insuranceCallIso) {
          throw new Error('Could not parse the insurance call date and time. Check the fields and try again.')
        }
        const response = await fetch('/api/inspections/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appointment_id: appointmentId || undefined,
            lead_id: leadId || undefined,
            outcome,
            notes: feedbackNotes,
            setter_feedback: feedbackNotes,
            insurance_call_at: insuranceCallIso,
            handoff_context: handoffContextPayload,
          }),
        })

        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.error || 'Failed to submit feedback')
        }

        setSuccess(true)
        setTimeout(() => router.replace(redirectPath), 2000)
      } else {
        // Handle other outcomes (sale, said_no, not_home, no_problems_found, needs_repair)
        const response = await fetch('/api/inspections/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appointment_id: appointmentId || undefined,
            lead_id: leadId || undefined,
            outcome: outcome,
            notes: feedbackNotes,
            setter_feedback: feedbackNotes,
            handoff_context: handoffContextPayload,
          }),
        })

        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.error || 'Failed to submit feedback')
        }

        setSuccess(true)
        setTimeout(() => router.replace(redirectPath), 2000)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit feedback')
    } finally {
      setSubmitting(false)
    }
  }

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
            <p className="text-green-600">Redirecting to dashboard...</p>
          </div>
        </div>
      </div>
    )
  }

  // No id at all: already on the way to the list.
  if (!appointmentId && !leadId) return null

  if (!appointment && !lead) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-2xl mx-auto px-4 py-8">
          <div className="bg-red-50 border border-red-200 rounded-xl p-8 text-center">
            <p className="text-red-700">{error || 'Appointment or lead not found'}</p>
            <Link href="/dashboard" className="mt-4 inline-block text-brand-700 hover:text-brand-900">
              Return to Dashboard
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const appointmentDate = appointment ? new Date(appointment.scheduled_for) : null
  const inspectionDate = lead?.inspection_scheduled_for ? new Date(lead.inspection_scheduled_for) : null
  const backLink = leadId ? `/leads/${leadId}` : '/dashboard'

  const selectedOutcomeRow = outcome ? outcomeRows.find((o) => o.id === outcome) : undefined
  const showMovingToCloseNote =
    selectedOutcomeRow != null && inspectionOutcomeRequiresCloseSchedule(selectedOutcomeRow)

  const finishCloseVisitDebrief = () => {
    setCloseVisitDebrief(null)
    setSuccess(true)
    setTimeout(() => router.replace(redirectPath), 2000)
  }

  if (closeVisitDebrief) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-2xl mx-auto px-4 pt-8 pb-[calc(4rem+var(--safe-area-inset-bottom))]">
          <div className="mb-6">
            <BackLink href={backLink} label={leadId ? 'Lead' : 'Dashboard'} />
          </div>
          <CloseVisitDebriefWizard
            opportunityId={closeVisitDebrief.opportunityId}
            inspectionAppointmentId={appointmentId}
            currentUserRole={currentUserRole}
            currentUserId={currentUserId}
            closeDurationMinutes={closeDurationMinutes}
            users={schedulingUsers}
            teams={schedulingTeams}
            onComplete={finishCloseVisitDebrief}
            onFinishLater={() => router.push(redirectPath)}
          />
        </div>
      </div>
    )
  }

  const when = appointmentDate ?? inspectionDate
  const phone = appointment?.leads?.phone || lead?.phone
  const steps: FeedbackStep[] = [
    {
      key: 'outcome',
      title: 'What happened?',
      ready: !!outcome,
      body: (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {visibleOutcomeRows(outcomeRows, insuranceOn).map((opt) => (
            <button key={opt.id} type="button" aria-pressed={outcome === opt.id} onClick={() => handleOutcomeChange(opt.id)} className={choiceClass(outcome === opt.id)}>
              <span aria-hidden className={`h-4 w-4 shrink-0 rounded-full ${opt.color?.startsWith('#') ? '' : opt.color || 'bg-gray-500'}`} style={opt.color?.startsWith('#') ? { backgroundColor: opt.color } : undefined} />
              <span className="min-w-0 break-words">
                {opt.label}
                {opt.description ? <span className="block text-base font-normal">{opt.description}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ),
    },
  ]
  if (showReschedule) {
    steps.push({
      key: 'reschedule',
      title: 'New date and time',
      ready: !!rescheduleDate && !!rescheduleTime,
      body: (
        <div className="flex flex-col gap-3">
          <label className="block text-base font-semibold text-ink">Date<input type="date" value={rescheduleDate} onChange={(e) => setRescheduleDate(e.target.value)} min={todayYmd(timeZone)} className={`${feedbackField} mt-1`} /></label>
          <label className="block text-base font-semibold text-ink">Time<input type="time" value={rescheduleTime} onChange={(e) => setRescheduleTime(e.target.value)} className={`${feedbackField} mt-1`} /></label>
        </div>
      ),
    })
  }
  if (isInsuranceFollowUpOutcomeId(outcome)) {
    steps.push({
      key: 'call',
      title: 'When is the insurance call?',
      ready: !!insuranceCallDate && !!insuranceCallTime,
      body: (
        <div className="flex flex-col gap-3">
          <p className="text-base text-ink">Book it with the customer now.</p>
          <label className="block text-base font-semibold text-ink">Call date<input type="date" value={insuranceCallDate} onChange={(e) => setInsuranceCallDate(e.target.value)} min={getEasternTodayIso()} className={`${feedbackField} mt-1`} /></label>
          <label className="block text-base font-semibold text-ink">Call time (ET)<input type="time" value={insuranceCallTime} onChange={(e) => setInsuranceCallTime(e.target.value)} className={`${feedbackField} mt-1`} /></label>
        </div>
      ),
    })
    steps.push({
      key: 'claim',
      title: 'Claim filed?',
      ready: !!claimFiled,
      body: (
        <div className="flex flex-col gap-3">
          {[
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
            { value: 'customer_filing', label: 'Customer filing' },
          ].map((opt) => (
            <button key={opt.value} type="button" aria-pressed={claimFiled === opt.value} onClick={() => setClaimFiled(opt.value)} className={choiceClass(claimFiled === opt.value)}>
              {opt.label}
            </button>
          ))}
          <label className="block text-base font-semibold text-ink">Insurance company<input type="text" value={insuranceCarrier} onChange={(e) => setInsuranceCarrier(e.target.value)} className={`${feedbackField} mt-1`} /></label>
          <label className="block text-base font-semibold text-ink">Claim #<input type="text" value={claimNumber} onChange={(e) => setClaimNumber(e.target.value)} className={`${feedbackField} mt-1`} /></label>
          <label className="block text-base font-semibold text-ink">Adjuster meeting (if known, ET)<input type="datetime-local" value={adjusterMeeting} onChange={(e) => setAdjusterMeeting(e.target.value)} className={`${feedbackField} mt-1`} /></label>
        </div>
      ),
    })
  }
  if (outcome && !isInsuranceFollowUpOutcomeId(outcome) && !isRescheduledOutcomeId(outcome) && selectedOutcomeRow?.inside_sales_handoff_enabled === true) {
    steps.push({
      key: 'call-center',
      title: 'For the call center',
      ready: true,
      body: (
        <div className="flex flex-col gap-3">
          <label className="block text-base font-semibold text-ink">
            Best time to call
            <select value={bestCallWindow} onChange={(e) => setBestCallWindow(e.target.value)} className={`${feedbackField} mt-1`}>
              <option value="">—</option>
              <option value="morning">Morning</option>
              <option value="afternoon">Afternoon</option>
              <option value="evening">Evening</option>
              <option value="anytime">Anytime</option>
            </select>
          </label>
          <label className="block text-base font-semibold text-ink">Ask for<input type="text" value={decisionMaker} onChange={(e) => setDecisionMaker(e.target.value)} className={`${feedbackField} mt-1`} /></label>
          <label className="block text-base font-semibold text-ink">What you told the customer<input type="text" value={contextLine} onChange={(e) => setContextLine(e.target.value)} maxLength={200} className={`${feedbackField} mt-1`} /></label>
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
          {when ? <p>{`Visit: ${when.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' })} at ${when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/New_York' })}`}</p> : null}
          {appointment?.setter?.full_name ? <p>Set by {appointment.setter.full_name}</p> : null}
          {phone ? <p><PhoneLink value={phone} /></p> : null}
        </div>
        {showMovingToCloseNote && <p className="text-base text-ink">Next you add photos and notes for the closer, and can book the close.</p>}
        <label className="block text-base font-semibold text-ink">
          Notes (optional)
          <textarea value={feedbackNotes} onChange={(e) => setFeedbackNotes(e.target.value)} rows={4} className={`${feedbackField} mt-1 resize-none py-3 leading-normal`} />
        </label>
      </div>
    ),
  })

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className="mx-auto max-w-2xl px-4 pb-[calc(5rem+var(--safe-area-inset-bottom))] pt-4">
        <BackLink href={backLink} label={leadId ? 'Lead' : 'Dashboard'} />
        <PageHeader title={appointment ? 'Visit feedback' : 'Inspection result'} />
        {/* Who this is about, on every step: name, address and a call button. The rest is on the last step. */}
        <div className="mb-3 flex items-center justify-between gap-3 text-ui-base text-ink">
          <div className="min-w-0">
            <p className="break-words font-semibold">{appointment?.leads?.homeowner_name || lead?.homeowner_name || 'Customer'}</p>
            {appointment?.address_text || lead?.address_text ? <p className="break-words">{appointment?.address_text || lead?.address_text}</p> : null}
          </div>
          {phone ? (
            <Button asChild variant="secondary" className="min-h-[52px] shrink-0 px-4 text-base">
              <a href={`tel:${phone.replace(/[^\d+]/g, '')}`}><Phone aria-hidden className="h-5 w-5" />Call</a>
            </Button>
          ) : null}
        </div>
        <FeedbackSteps steps={steps} error={error} submitting={submitting} onSubmit={() => void handleSubmit()} fix={appointmentId ? `outcome:${appointmentId}` : undefined} />
      </div>
    </div>
  )
}
