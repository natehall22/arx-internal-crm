/**
 * Where a past appointment's outcome is logged. Its own file because the Needs you list is also drawn in the browser, and
 * lib/data-health.ts (which re-exports these) is server only.
 */
type OutcomeAppointment = { id: string; appointment_type?: string | null; lead_id?: string | null; opportunity_id?: string | null }

/** Where the outcome for this appointment is logged today (one tap from the list). */
export function appointmentOutcomeHref(appt: OutcomeAppointment): string {
  const type = appt.appointment_type || 'inspection'
  if (type === 'inspection') {
    const params = new URLSearchParams({ id: appt.id })
    if (appt.lead_id) params.set('lead_id', appt.lead_id)
    return `/appointments/feedback?${params.toString()}`
  }
  if (appt.opportunity_id) return `/opportunities/${appt.opportunity_id}`
  if (appt.lead_id) return `/leads/${appt.lead_id}`
  return `/appointments/feedback?id=${encodeURIComponent(appt.id)}`
}

/**
 * Where Today sends a past appointment. `log` = a form for exactly this appointment's outcome (the visit form, or the close form).
 * Anything else with a deal opens the deal: a close form can mark a deal won or lost, so an insurance call never lands there.
 * No deal and no form = null: it is not listed.
 */
export function outcomeSpot(appt: OutcomeAppointment): { log: boolean; href: string } | null {
  const type = appt.appointment_type || 'inspection'
  if (type === 'inspection') return { log: true, href: appointmentOutcomeHref(appt) }
  if (!appt.opportunity_id) return null
  if (type === 'close') return { log: true, href: `/appointments/close-feedback?scheduled_appointment_id=${appt.id}&opportunity_id=${appt.opportunity_id}` }
  return { log: false, href: `/opportunities/${appt.opportunity_id}` }
}

/**
 * THE link of every "give feedback" button (the pop-up, the dashboard, the appointments list, the lead page): the close cards for a
 * close visit, the visit cards for everything else. Unlike `outcomeSpot` it always has an answer form, because the overdue pop-up blocks
 * the app until one is sent: a close visit with no deal has nothing to keep a close answer on, so it takes the visit cards (they make the
 * deal), and insurance calls keep the form they always had.
 */
export function feedbackHref(appt: OutcomeAppointment): string {
  const spot = outcomeSpot(appt)
  return spot?.log ? spot.href : appointmentOutcomeHref({ ...appt, appointment_type: 'inspection' })
}

/** Where a deal's next close visit is booked: the close page opened straight on the scheduler. `visitId` = the visit just answered. */
export function bookVisitHref(opportunityId: string, visitId?: string | null): string {
  return `/appointments/close-feedback?${new URLSearchParams({ opportunity_id: opportunityId, ...(visitId ? { scheduled_appointment_id: visitId } : {}), book: '1' })}`
}
