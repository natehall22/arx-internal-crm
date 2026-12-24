'use client'

import { useEffect, useState, type ReactNode } from 'react'

import InspectionStatusCard from '@/components/InspectionStatusCard'
import { refreshNotifications } from '@/hooks/useRealtimeUpdates'
import type { CloseScheduleConfirm } from '@/components/appointments/CloseScheduleModal'
import { isPromptEscalated } from '@/lib/inspection-feedback-prompt'

/**
 * The inspection-outcome prompts (the pop-up and the "Status Updates Needed" reminder), moved verbatim out of the classic
 * dashboard so the role dashboards draw the SAME thing for every viewer (owners record outcomes too). Server hands in the
 * person's due prompts (`pending_status_prompts`); saving / snoozing go through the same routes as before.
 */
export function useInspectionPrompts(pendingPrompts: any[]): { modal: ReactNode; reminder: ReactNode; count: number } {
  const [promptQueue, setPromptQueue] = useState<any[]>(pendingPrompts)
  const [activePrompt, setActivePrompt] = useState<any>(
    pendingPrompts.length > 0 ? pendingPrompts[0] : null
  )

  useEffect(() => {
    setPromptQueue(pendingPrompts)
    setActivePrompt(pendingPrompts.length > 0 ? pendingPrompts[0] : null)
  }, [pendingPrompts])

  const handleStatusComplete = async (data: {
    outcome: string
    notes: string
    setterFeedback: string
    scheduleFollowUp?: boolean
    followUpDate?: string
    requiresCloseSchedule?: boolean
    closeSchedule?: CloseScheduleConfirm | null
    insuranceCallAt?: string
    handoffContext?: Record<string, string>
  }) => {
    try {
      // Use the appointment ID from the scheduled_appointments object
      const appointmentId = activePrompt.scheduled_appointments?.id || activePrompt.appointment_id
      console.log('Submitting status for appointment:', appointmentId, 'prompt:', activePrompt)
      
      const leadIdFallback =
        activePrompt.scheduled_appointments?.lead_id ?? activePrompt.scheduled_appointments?.lead?.id

      const res = await fetch('/api/inspections/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appointment_id: appointmentId,
          /** Ensures inspection_status_updates.lead_id matches the lead page query (dashboard embed can omit FK). */
          lead_id: leadIdFallback || undefined,
          outcome: data.outcome,
          notes: data.notes,
          setter_feedback: data.setterFeedback,
          schedule_follow_up: data.scheduleFollowUp,
          follow_up_date: data.followUpDate,
          /** Books the inside-sales insurance_call appointment server-side (insurance follow-up). */
          insurance_call_at: data.insuranceCallAt,
          handoff_context: data.handoffContext,
        }),
      })

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}))
        throw new Error(errorData.error || 'Failed to save status')
      }

      // Moving to Close: book the close slot (team RR or individual closer) after outcome is saved
      if (
        data.requiresCloseSchedule &&
        data.closeSchedule &&
        appointmentId
      ) {
        const body: Record<string, unknown> = {
          original_appointment_id: appointmentId,
          scheduled_for: data.closeSchedule.scheduledLocal,
          notes: data.notes || 'Close appointment scheduled from dashboard inspection feedback',
          use_round_robin: data.closeSchedule.useRoundRobin,
        }
        if (data.closeSchedule.useRoundRobin && data.closeSchedule.teamId) {
          body.team_id = data.closeSchedule.teamId
        }
        if (!data.closeSchedule.useRoundRobin && data.closeSchedule.closerUserId) {
          body.closer_user_id = data.closeSchedule.closerUserId
        }

        const scheduleRes = await fetch('/api/inspections/schedule-close', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })

        if (!scheduleRes.ok) {
          const errData = await scheduleRes.json().catch(() => ({}))
          throw new Error(
            typeof errData.error === 'string' ? errData.error : 'Failed to schedule close appointment'
          )
        }
      }

      refreshNotifications()
      const completedPromptId = activePrompt?.id
      const remainingPrompts = promptQueue.filter((p) => p.id !== completedPromptId)
      setPromptQueue(remainingPrompts)
      setTimeout(() => {
        setActivePrompt(remainingPrompts.length > 0 ? remainingPrompts[0] : null)
      }, 700)
    } catch (error) {
      console.error('Failed to submit status:', error)
      throw error // Re-throw so InspectionStatusCard can show the error
    }
  }

  const handleReschedule = (appointmentId: string) => {
    // Redirect to scheduling page with appointment context
    window.location.href = `/appointments?reschedule=${appointmentId}`
  }

  const handleFillLater = async () => {
    if (!activePrompt?.id) return

    try {
      const res = await fetch('/api/inspections/dismiss-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt_id: activePrompt.id }),
      })

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}))
        throw new Error(errorData.error || 'Failed to snooze prompt')
      }

      refreshNotifications()
      const data = await res.json().catch(() => ({}))
      const snoozeCount = typeof data.snooze_count === 'number' ? data.snooze_count : 0
      if (isPromptEscalated(snoozeCount)) {
        setActivePrompt((current: any) =>
          current?.id === activePrompt.id ? { ...current, snooze_count: snoozeCount } : current
        )
        setPromptQueue((current) =>
          current.map((prompt) =>
            prompt.id === activePrompt.id ? { ...prompt, snooze_count: snoozeCount } : prompt
          )
        )
        return
      }

      const remainingPrompts = promptQueue.filter((p) => p.id !== activePrompt.id)
      setPromptQueue(remainingPrompts)
      setActivePrompt(remainingPrompts.length > 0 ? remainingPrompts[0] : null)
    } catch (error) {
      console.error('Failed to snooze inspection prompt:', error)
      throw error
    }
  }

  return {
    count: promptQueue.length,
    modal: (activePrompt && activePrompt.scheduled_appointments && (
      <InspectionStatusCard
        key={activePrompt.id}
        promptAt={activePrompt.prompt_at}
        snoozeCount={activePrompt.snooze_count}
        appointment={{
          ...activePrompt.scheduled_appointments,
          lead: activePrompt.scheduled_appointments.leads,
        }}
        onComplete={handleStatusComplete}
        onReschedule={handleReschedule}
        onFillLater={handleFillLater}
      />
    )),
    reminder: (promptQueue.length > 0 && (
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 sm:p-4">
        <div className="flex items-center gap-2 mb-3">
          <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <h3 className="font-semibold text-amber-800">Status Updates Needed</h3>
        </div>
        <p className="text-sm text-amber-700 mb-3">
          You have {promptQueue.length} appointment{promptQueue.length > 1 ? 's' : ''} waiting for status updates.
        </p>
        <button
          onClick={() => setActivePrompt(promptQueue[0])}
          className="w-full py-2 bg-amber-600 text-white font-medium rounded-lg hover:bg-amber-700 transition-colors"
        >
          Update Now
        </button>
      </div>
    )),
  }
}
