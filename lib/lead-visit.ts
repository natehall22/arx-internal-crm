/** Where a lead's visit stands, for the lead page's next step. A cancelled visit is not a visit: nothing to log on it, its time is not "booked". */
export function leadVisitState<A extends { id: string; status: string; appointment_type?: string | null; scheduled_for?: string | null }>(
  appointments: A[] | null | undefined,
  lead: { status: string; inspection_scheduled_for?: string | null },
  hasUpdates: boolean,
) {
  const live = (appointments ?? []).filter((a) => a.status !== 'cancelled')
  const onlyCancelled = Boolean(appointments?.length) && live.length === 0
  const active = (appointments ?? []).find((a) => (a.status === 'scheduled' || a.status === 'confirmed') && (!a.appointment_type || a.appointment_type === 'inspection'))
  return {
    active,
    bookedFor: active?.scheduled_for ?? (onlyCancelled ? null : lead.inspection_scheduled_for) ?? null,
    waitingOnOutcome: !hasUpdates && (live.length > 0 || (lead.status === 'inspection' && !onlyCancelled)),
    /** The visit whose answer is logged from here (its type decides which cards open). */
    logVisit: live[0] ?? null,
  }
}
