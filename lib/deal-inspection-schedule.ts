/**
 * Inspection booking state of a deal (opportunity). Pure and client-safe: the opportunity page and its tests share it.
 * Booking itself is the ONE scheduler (components/leads/LeadInspectionScheduleModal -> /api/leads/[id]/schedule-inspection
 * -> /api/canvass/lead); a deal only adds its own entry route (app/api/opportunities/[id]/schedule-inspection).
 */

export type InspectionSlot = { id: string; scheduled_for: string; status: string | null; appointment_type?: string | null }

export type DealInspectionState =
  | { kind: 'none' }
  | { kind: 'booked'; slot: InspectionSlot; overdue: boolean }

const ACTIVE_STATUSES = new Set(['scheduled', 'confirmed'])

/** The inspection that is still on the books: the next upcoming one, else the most recent one already past its time (no result yet). */
export function dealInspectionState(rows: ReadonlyArray<InspectionSlot> | null | undefined, now: Date = new Date()): DealInspectionState {
  const active = (rows ?? [])
    .filter((r) => r && ACTIVE_STATUSES.has(String(r.status)) && (!r.appointment_type || r.appointment_type === 'inspection') && !Number.isNaN(new Date(r.scheduled_for).getTime()))
    .sort((a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime())
  if (active.length === 0) return { kind: 'none' }
  const upcoming = active.find((r) => new Date(r.scheduled_for).getTime() >= now.getTime())
  if (upcoming) return { kind: 'booked', slot: upcoming, overdue: false }
  return { kind: 'booked', slot: active[active.length - 1], overdue: true }
}

/** What a deal still needs before an inspection can be booked for it (same three the lead page asks for). */
export function missingInspectionBasics(v: { name?: string | null; phone?: string | null; address?: string | null }): string[] {
  return [
    !String(v.name ?? '').trim() ? 'name' : null,
    !String(v.phone ?? '').trim() ? 'phone' : null,
    !String(v.address ?? '').trim() ? 'address' : null,
  ].filter((x): x is string => Boolean(x))
}
