/**
 * Team Coaching's counts, pure. A rep's row is that person's own credit (a setter by who set it, anyone else by who closes it).
 * A team or region counts every inspection, sit and sale ONCE, however many of its people are credited on it: never add rows up.
 */
import { countsAsInspectionSet } from '@/lib/inspection-set-metrics'

export type CoachingBucket = { label: string; start: Date; end: Date }
export type CoachingPerson = { id: string; role: string }
export type CoachingAppt = { id: string; canvasser_user_id: string | null; closer_user_id: string | null; created_at: string; appointment_type: string | null; status: string | null }
/** `at` = when the sit was recorded, or the sale signed. */
export type CoachingCredit = { setter_user_id: string | null; owner_user_id: string | null; at: string | null }
export type CoachingData = { appts: CoachingAppt[]; sits: CoachingCredit[]; sales: CoachingCredit[] }

/** `sets` = what they set; `booked` = the sit rate's denominator (a setter's sets; for someone who closes, inspections booked for them). */
export type CoachingCounts = { sets: number; booked: number; sits: number; sales: number }
export type CoachingSeries = { trend: 'up' | 'down' | 'flat'; buckets: Array<CoachingCounts & { label: string }>; totals: CoachingCounts }

export const isSetterLike = (role: string) => role === 'canvasser' || role === 'setter'

/** Never over 100% (a sit can come from an inspection booked before the period); null = nothing to divide by. */
export function sitRate(sits: number, booked: number): number | null {
  return booked > 0 ? Math.min(100, Math.round((sits / booked) * 100)) : null
}

/** The counts for a group of people (one person = their own row). */
export function coachingSeries(people: CoachingPerson[], data: CoachingData, buckets: CoachingBucket[]): CoachingSeries {
  const setters = new Set(people.filter((p) => isSetterLike(p.role)).map((p) => p.id))
  const closers = new Set(people.filter((p) => !isSetterLike(p.role)).map((p) => p.id))
  const all = new Set(people.map((p) => p.id))
  const has = (ids: Set<string>, id: string | null) => !!id && ids.has(id)
  const credited = (r: CoachingCredit) => has(setters, r.setter_user_id) || has(closers, r.owner_user_id)
  const appts = data.appts.filter(countsAsInspectionSet)
  const sets = appts.filter((a) => has(all, a.canvasser_user_id))
  const booked = appts.filter((a) => has(setters, a.canvasser_user_id) || has(closers, a.closer_user_id))
  const sits = data.sits.filter(credited)
  const sales = data.sales.filter(credited)

  const series = buckets.map((b) => {
    const inside = (at: string | null) => {
      if (!at) return false
      const d = new Date(at)
      return d >= b.start && d <= b.end
    }
    return {
      label: b.label,
      sets: sets.filter((a) => inside(a.created_at)).length,
      booked: booked.filter((a) => inside(a.created_at)).length,
      sits: sits.filter((r) => inside(r.at)).length,
      sales: sales.filter((r) => inside(r.at)).length,
    }
  })
  const totals = series.reduce((t, b) => ({ sets: t.sets + b.sets, booked: t.booked + b.booked, sits: t.sits + b.sits, sales: t.sales + b.sales }), { sets: 0, booked: 0, sits: 0, sales: 0 })
  // Trend: the last period's sits against the average of the ones before.
  const prior = series.slice(0, -1)
  const avg = prior.length ? prior.reduce((s, b) => s + b.sits, 0) / prior.length : null
  const last = series[series.length - 1]?.sits ?? 0
  return { trend: avg === null || last === avg ? 'flat' : last > avg ? 'up' : 'down', buckets: series, totals }
}
