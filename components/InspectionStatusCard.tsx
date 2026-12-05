'use client'

import { useEffect, useState } from 'react'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { createPortal } from 'react-dom'
import type { ScheduledAppointment } from '@/lib/types/database'
import {
  DEFAULT_INSPECTION_OUTCOMES,
  visibleOutcomeRows,
  inspectionOutcomeRequiresCloseSchedule,
  sortActiveOutcomes,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { easternDatetimeLocalToUtcIso, getEasternTodayIso } from '@/lib/eastern-datetime'
import {
  buildInsuranceHandoffContext,
  defaultInsuranceCallDate,
  isInsuranceFollowUpOutcomeId,
  isRescheduledOutcomeId,
} from '@/lib/insurance-call-booking'
import CloseScheduleModal, { type CloseScheduleConfirm } from '@/components/appointments/CloseScheduleModal'
import { isPromptEscalated } from '@/lib/inspection-feedback-prompt'

type AppointmentWithDetails = ScheduledAppointment & {
  lead?: { homeowner_name: string | null; address_text: string | null } | null
  opportunity?: { id: string } | null
  setter?: { full_name: string | null } | null
}

type OutcomeOption = {
  id: string
  label: string
  description: string
  color: string
  icon: string
  inside_sales_handoff_enabled?: boolean
}

function toUiOptions(rows: InspectionOutcomeConfigRow[]): OutcomeOption[] {
  return sortActiveOutcomes(rows).map((o) => ({
    id: o.id,
    label: o.label,
    description: o.description,
    color: o.color,
    icon: o.icon,
    inside_sales_handoff_enabled: o.inside_sales_handoff_enabled,
  }))
}

/** Built-in id that keeps special UI (didn't-sit inside-sales handoff note). */
const DIDNT_SIT_OUTCOME_ID = 'not_home'

interface InspectionStatusCardProps {
  appointment: AppointmentWithDetails
  /** When feedback is due (from `pending_status_prompts.prompt_at`). */
  promptAt?: string | null
  snoozeCount?: number
  onComplete: (data: {
    outcome: string
    notes: string
    setterFeedback: string
    scheduleFollowUp?: boolean
    followUpDate?: string
    /** True when outcome is “Moving to Close” (any id/label variant orgs use). */
    requiresCloseSchedule?: boolean
    /** Present when requiresCloseSchedule — triggers /api/inspections/schedule-close after status. */
    closeSchedule?: CloseScheduleConfirm | null
    /** UTC ISO time of the booked inside-sales insurance call (required for insurance follow-up). */
    insuranceCallAt?: string
    /** Structured rep→inside-sales handoff fields for /api/inspections/status. */
    handoffContext?: Record<string, string>
  }) => Promise<void>
  onReschedule: (appointmentId: string) => void
  onFillLater?: () => Promise<void> | void
}

export default function InspectionStatusCard({
  appointment,
  promptAt,
  snoozeCount = 0,
  onComplete,
  onReschedule,
  onFillLater,
}: InspectionStatusCardProps) {
  const displayTz = 'America/New_York'
  const insuranceOn = useOrgFeatures().insurance
  const [outcomeOptions, setOutcomeOptions] = useState<OutcomeOption[]>(() =>
    toUiOptions(DEFAULT_INSPECTION_OUTCOMES)
  )
  const [selectedOutcome, setSelectedOutcome] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [setterFeedback, setSetterFeedback] = useState('')
  const [saving, setSaving] = useState(false)
  const [snoozing, setSnoozing] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showCloseModal, setShowCloseModal] = useState(false)
  const [closeSchedulePayload, setCloseSchedulePayload] = useState<CloseScheduleConfirm | null>(null)
  const [schedulingUsers, setSchedulingUsers] = useState<
    Array<{ id: string; full_name: string; has_calendar?: boolean }>
  >([])
  const [schedulingTeams, setSchedulingTeams] = useState<Array<{ id: string; name: string }>>([])
  const [closeDurationMinutes, setCloseDurationMinutes] = useState(60)
  const [schedulePortalReady, setSchedulePortalReady] = useState(false)

  // Inside-sales handoff state (insurance call booking + structured context for the call center)
  // — mirrors /appointments/feedback so both feedback surfaces submit the same payload.
  const [insuranceCallDate, setInsuranceCallDate] = useState(() => defaultInsuranceCallDate())
  const [insuranceCallTime, setInsuranceCallTime] = useState('10:00')
  const [claimFiled, setClaimFiled] = useState('')
  const [insuranceCarrier, setInsuranceCarrier] = useState('')
  const [claimNumber, setClaimNumber] = useState('')
  const [adjusterMeeting, setAdjusterMeeting] = useState('')
  const [decisionMaker, setDecisionMaker] = useState('')
  const [bestCallWindow, setBestCallWindow] = useState('')
  const [contextLine, setContextLine] = useState('')

  useEffect(() => {
    setSchedulePortalReady(true)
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
        setOutcomeOptions(toUiOptions(rows))
      } catch {
        // Keep DEFAULT_INSPECTION_OUTCOMES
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
      } catch {
        /* non-fatal */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const selectedOutcomeOption = selectedOutcome
    ? outcomeOptions.find((o) => o.id === selectedOutcome)
    : undefined
  const requiresCloseScheduleForSelected = selectedOutcomeOption
    ? inspectionOutcomeRequiresCloseSchedule(selectedOutcomeOption)
    : false

  useEffect(() => {
    if (!requiresCloseScheduleForSelected) {
      setCloseSchedulePayload(null)
      setShowCloseModal(false)
    }
  }, [requiresCloseScheduleForSelected])

  const isRescheduleSelected = isRescheduledOutcomeId(selectedOutcome)
  // Close scheduling wins if an org outcome somehow matches both (same precedence as /appointments/feedback).
  const showInsuranceCallBooking =
    isInsuranceFollowUpOutcomeId(selectedOutcome) && !requiresCloseScheduleForSelected
  const showMovingToCloseSchedule = requiresCloseScheduleForSelected
  const showDidntSitHandoff = selectedOutcome === DIDNT_SIT_OUTCOME_ID
  const showCallCenterContext =
    selectedOutcome != null &&
    !showInsuranceCallBooking &&
    !isRescheduleSelected &&
    selectedOutcomeOption?.inside_sales_handoff_enabled === true
  const isEscalated = isPromptEscalated(snoozeCount)

  const handleSubmit = async () => {
    if (completed) return

    if (!selectedOutcome) {
      setError('Please select an outcome')
      return
    }

    if (isRescheduleSelected) {
      onReschedule(appointment.id)
      return
    }

    if (requiresCloseScheduleForSelected) {
      if (!closeSchedulePayload) {
        setError('Open “Schedule close” and pick a team or closer and time slot.')
        return
      }
    }

    if (showInsuranceCallBooking && (!insuranceCallDate || !insuranceCallTime)) {
      setError('Pick the insurance call date and time')
      return
    }

    if (showInsuranceCallBooking && !claimFiled) {
      setError('Select whether the claim was filed')
      return
    }

    let insuranceCallAt: string | undefined
    if (showInsuranceCallBooking) {
      const insuranceCallIso = easternDatetimeLocalToUtcIso(`${insuranceCallDate}T${insuranceCallTime}`)
      if (!insuranceCallIso) {
        setError('Could not parse the insurance call date and time. Check the fields and try again.')
        return
      }
      insuranceCallAt = insuranceCallIso
    }

    const handoffContext = requiresCloseScheduleForSelected
      ? undefined
      : buildInsuranceHandoffContext({
          claimFiled,
          insuranceCarrier,
          claimNumber,
          adjusterMeeting,
          decisionMaker,
          bestCallWindow,
          contextLine,
        })

    setSaving(true)
    setError(null)

    try {
      await onComplete({
        outcome: selectedOutcome!,
        notes,
        setterFeedback,
        requiresCloseSchedule: requiresCloseScheduleForSelected,
        closeSchedule: requiresCloseScheduleForSelected ? closeSchedulePayload : undefined,
        insuranceCallAt,
        handoffContext,
      })

      setCompleted(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save status update')
    } finally {
      setSaving(false)
    }
  }

  const handleFillLater = async () => {
    if (!onFillLater || completed || isEscalated) return

    setSnoozing(true)
    setError(null)
    try {
      await onFillLater()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to snooze this reminder')
    } finally {
      setSnoozing(false)
    }
  }

  const scheduledTime = new Date(appointment.scheduled_for)
  const promptMs = promptAt ? new Date(promptAt).getTime() : null
  /** Amber header: feedback has been due for a while (not tied to UTC calendar quirks). */
  const isUrgentFollowUp =
    promptMs != null
      ? Date.now() > promptMs + 45 * 60 * 1000
      : (() => {
          const startMs = new Date(appointment.scheduled_for).getTime()
          const durMin = appointment.duration_minutes ?? 60
          const slotEndMs = startMs + durMin * 60 * 1000
          return Date.now() > slotEndMs + 30 * 60 * 1000
        })()

  return (
    <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 sm:p-4">
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header - Fixed */}
        <div className={`px-6 py-4 ${isUrgentFollowUp ? 'bg-amber-500' : 'bg-brand-700'} text-white flex-shrink-0`}>
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-white/20 flex items-center justify-center">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
            </div>
            <div>
              <h2 className="text-xl font-bold">Inspection Status Update</h2>
              <p className="text-white/80 text-sm">
                {isUrgentFollowUp ? 'Status update required' : 'How did the appointment go?'}
              </p>
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto">
          {/* Appointment Info */}
          <div className="px-6 py-4 bg-gray-50 border-b">
            <div className="flex items-start justify-between">
              <div>
                <p className="font-semibold text-gray-900">
                  {appointment.lead?.homeowner_name || 'Unknown Customer'}
                </p>
                <p className="text-sm text-gray-600">
                  {appointment.lead?.address_text || appointment.address_text || 'No address'}
                </p>
              </div>
              <div className="text-right">
                <p className="text-sm font-medium text-gray-900">
                  {scheduledTime.toLocaleDateString('en-US', { timeZone: displayTz })}
                </p>
                <p className="text-sm text-gray-700">
                  {scheduledTime.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: displayTz })}
                </p>
              </div>
            </div>
            {appointment.setter && (
              <p className="mt-2 text-xs text-gray-700">
                Set by: {appointment.setter.full_name || 'Unknown'}
              </p>
            )}
          </div>

          {/* Outcome Selection */}
          <div className="px-6 py-4">
            <p className="text-sm font-medium text-gray-700 mb-3">Select Outcome *</p>
            <div className="grid grid-cols-1 gap-2">
              {visibleOutcomeRows(outcomeOptions, insuranceOn).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    setSelectedOutcome(option.id)
                    if (inspectionOutcomeRequiresCloseSchedule(option)) {
                      setCloseSchedulePayload(null)
                      setShowCloseModal(true)
                    }
                  }}
                  className={`flex items-center gap-4 p-4 rounded-xl border-2 transition-all text-left ${
                    selectedOutcome === option.id
                      ? 'border-brand-600 bg-brand-50'
                      : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <div
                    className={`w-10 h-10 rounded-full text-white flex items-center justify-center text-lg font-bold shrink-0 ${
                      option.color?.startsWith('#') ? '' : option.color || 'bg-gray-500'
                    }`}
                    style={option.color?.startsWith('#') ? { backgroundColor: option.color } : undefined}
                  >
                    {option.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-gray-900">{option.label}</p>
                    <p className="text-sm text-gray-700">{option.description}</p>
                  </div>
                  {selectedOutcome === option.id && (
                    <svg className="w-6 h-6 text-brand-700 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                    </svg>
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* Moving to Close — same scheduling as /appointments/feedback */}
          {showMovingToCloseSchedule && (
            <div className="px-6 py-4 border-t bg-green-50/80">
              <h3 className="text-sm font-semibold text-green-900 mb-1">Schedule close appointment</h3>
              <p className="text-xs text-green-800 mb-3">
                Choose a team (round-robin) or a specific closer, then pick a time—same as canvass scheduling.
              </p>
              {closeSchedulePayload ? (
                <div className="flex flex-wrap items-center gap-2 text-sm text-green-900">
                  <span className="font-medium">Ready:</span>
                  <span>
                    {closeSchedulePayload.useRoundRobin
                      ? `Team round-robin · ${closeSchedulePayload.scheduledLocal.replace('T', ' ')}`
                      : `Closer assigned · ${closeSchedulePayload.scheduledLocal.replace('T', ' ')}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCloseModal(true)}
                    className="text-brand-700 font-medium hover:underline"
                  >
                    Change
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowCloseModal(true)}
                  className="w-full py-3 px-4 bg-green-600 text-white rounded-xl font-medium hover:bg-green-700"
                >
                  Schedule close (team or closer)
                </button>
              )}
            </div>
          )}

          {/* Insurance follow-up — same booking fields as /appointments/feedback */}
          {showInsuranceCallBooking && (
            <div className="px-6 py-4 border-t bg-violet-50/80 space-y-4">
              <h3 className="text-sm font-semibold text-violet-900">
                Insurance call (book it with the customer now)
              </h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Call date</label>
                  <input
                    type="date"
                    value={insuranceCallDate}
                    onChange={(e) => setInsuranceCallDate(e.target.value)}
                    min={getEasternTodayIso()}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Call time (ET)</label>
                  <input
                    type="time"
                    value={insuranceCallTime}
                    onChange={(e) => setInsuranceCallTime(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Claim filed?</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: 'yes', label: 'Yes' },
                    { value: 'no', label: 'No' },
                    { value: 'customer_filing', label: 'Customer filing' },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setClaimFiled(opt.value)}
                      className={`px-3 py-2 rounded-lg border text-sm font-medium ${
                        claimFiled === opt.value
                          ? 'border-violet-500 bg-violet-100 text-violet-900'
                          : 'border-gray-300 bg-white text-gray-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Insurance company</label>
                  <input
                    type="text"
                    value={insuranceCarrier}
                    onChange={(e) => setInsuranceCarrier(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Claim #</label>
                  <input
                    type="text"
                    value={claimNumber}
                    onChange={(e) => setClaimNumber(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Adjuster meeting (if known, ET)
                </label>
                <input
                  type="datetime-local"
                  value={adjusterMeeting}
                  onChange={(e) => setAdjusterMeeting(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Best time to call</label>
                  <select
                    value={bestCallWindow}
                    onChange={(e) => setBestCallWindow(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base bg-white"
                  >
                    <option value="">—</option>
                    <option value="morning">Morning</option>
                    <option value="afternoon">Afternoon</option>
                    <option value="evening">Evening</option>
                    <option value="anytime">Anytime</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Decision maker</label>
                  <input
                    type="text"
                    value={decisionMaker}
                    onChange={(e) => setDecisionMaker(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  What you told the customer
                </label>
                <input
                  type="text"
                  value={contextLine}
                  onChange={(e) => setContextLine(e.target.value)}
                  maxLength={200}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                />
              </div>
            </div>
          )}

          {/* Call-center context for other inside-sales handoff outcomes — matches /appointments/feedback */}
          {showCallCenterContext && (
            <div className="px-6 py-4 border-t bg-cyan-50/80 space-y-4">
              <h3 className="text-sm font-semibold text-cyan-900">For the call center</h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Best time to call</label>
                  <select
                    value={bestCallWindow}
                    onChange={(e) => setBestCallWindow(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base bg-white"
                  >
                    <option value="">—</option>
                    <option value="morning">Morning</option>
                    <option value="afternoon">Afternoon</option>
                    <option value="evening">Evening</option>
                    <option value="anytime">Anytime</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Ask for</label>
                  <input
                    type="text"
                    value={decisionMaker}
                    onChange={(e) => setDecisionMaker(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">What you told the customer</label>
                <input
                  type="text"
                  value={contextLine}
                  onChange={(e) => setContextLine(e.target.value)}
                  maxLength={200}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
                />
              </div>
            </div>
          )}

          {/* Notes Section */}
          {selectedOutcome && !isRescheduleSelected && (
            <div className="px-6 py-4 border-t">
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Notes (Internal)
                  </label>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Add any notes about this appointment..."
                    rows={2}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 resize-none"
                  />
                </div>
                
                {appointment.setter && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Feedback for Setter
                      <span className="text-gray-600 font-normal ml-1">
                        ({appointment.setter.full_name} will see this)
                      </span>
                    </label>
                    <textarea
                      value={setterFeedback}
                      onChange={(e) => setSetterFeedback(e.target.value)}
                      placeholder="Quality of lead, any issues with the appointment..."
                      rows={2}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 resize-none"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {showDidntSitHandoff && (
            <div className="px-6 py-4 border-t bg-amber-50/80">
              <h3 className="text-sm font-semibold text-amber-900 mb-1">Inside sales handoff</h3>
              <p className="text-xs text-amber-800">
                Submitting this result will automatically push the customer to the inside sales follow-up queue.
              </p>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="px-6 pb-4">
              <div className="p-3 bg-red-50 text-red-700 rounded-lg text-sm">
                {error}
              </div>
            </div>
          )}
        </div>

        {/* Actions - Fixed at bottom */}
        <div className="px-6 py-4 bg-gray-50 border-t flex-shrink-0 pb-safe">
          {isEscalated && (
            <p className="mb-3 text-sm font-semibold text-[#2c2c2a] text-center">
              This reminder can’t be snoozed again. Submit the inspection outcome to continue.
            </p>
          )}
          <button
            type="button"
            onClick={handleFillLater}
            disabled={saving || snoozing || completed || !onFillLater || isEscalated}
            className="w-full mb-2 py-3 border border-gray-300 text-gray-700 font-medium rounded-xl hover:bg-gray-100 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300 disabled:cursor-not-allowed"
          >
            {isEscalated ? 'Feedback required' : snoozing ? 'Snoozing...' : 'Fill Later'}
          </button>
          <button
            onClick={handleSubmit}
            disabled={!selectedOutcome || saving || snoozing || completed}
            className="w-full py-4 bg-brand-700 text-white font-semibold rounded-xl hover:bg-brand-800 disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300 disabled:cursor-not-allowed text-lg"
          >
            {saving
              ? 'Saving...'
              : completed
              ? 'Status Updated ✓'
              : isRescheduleSelected
              ? 'Continue to Reschedule'
              : 'Submit Status Update'}
          </button>
          <p className="mt-2 text-center text-xs text-gray-700">
            This information will be saved to the customer&apos;s file
          </p>
        </div>
      </div>

      {schedulePortalReady &&
        createPortal(
          <CloseScheduleModal
            open={showCloseModal}
            onClose={() => setShowCloseModal(false)}
            onConfirm={(params) => {
              setCloseSchedulePayload(params)
              setShowCloseModal(false)
            }}
            closeDurationMinutes={closeDurationMinutes}
            slotKind="close"
            users={schedulingUsers}
            teams={schedulingTeams}
          />,
          document.body
        )}
    </div>
  )
}
