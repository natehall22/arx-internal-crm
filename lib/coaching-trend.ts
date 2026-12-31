/**
 * Team Coaching's counts, pure. A rep's row is that person's own credit (a setter by who set it, anyone else by who closes it).
 * A team or region counts every inspection, sit and sale ONCE, however many of its people are credited on it: never add rows up. Its
 * inspections are those its people set AND those booked for them, so work set by someone who has left still counts.
 */
import { countsAsInspectionSet } from '@/lib/inspection-set-metrics'

export type CoachingBucket = { label: string; start: Date; end: Date }
/** `setter` = the boards' own rule (`laneForPerson`, custom roles included), worked out on the server (`withLanes`). */
export type CoachingPerson = { id: string; setter: boolean }
export type CoachingAppt = { id: string; canvasser_user_id: string | null; closer_user_id: string | null; created_at: string; appointment_type: string | null; status: string | null }
/** `at` = when the sit was recorded, or the sale signed. */
export type CoachingCredit = { setter_user_id: string | null; owner_user_id: string | null; at: string | null }
export type CoachingData = { appts: CoachingAppt[]; sits: CoachingCredit[]; sales: CoachingCredit[] }

/** `sets` = what they set; `booked` = what a person's sits come from (a setter's sets; for someone who closes, inspections booked for them). */
export type CoachingCounts = { sets: number; booked: number; sits: number; sales: number }
export type CoachingSeries = { buckets: Array<CoachingCounts & { label: string; /** This month: not over yet. */ soFar?: boolean }>; totals: CoachingCounts }

/** The counts for a group of people (one person = their own row). `whole` = the company: every record, whoever is credited and whether they are still here. */
export function coachingSeries(people: CoachingPerson[], data: CoachingData, buckets: CoachingBucket[], group: 'person' | 'team' | 'whole' = 'person'): CoachingSeries {
  const setters = new Set(people.filter((p) => p.setter).map((p) => p.id))
  const closers = new Set(people.filter((p) => !p.setter).map((p) => p.id))
  const all = new Set(people.map((p) => p.id))
  const has = (ids: Set<string>, id: string | null) => !!id && ids.has(id)
  const credited = (r: CoachingCredit) => group === 'whole' || has(setters, r.setter_user_id) || has(closers, r.owner_user_id)
  const appts = data.appts.filter(countsAsInspectionSet)
  const sets = appts.filter((a) => has(all, a.canvasser_user_id))
  const booked = appts.filter((a) => group === 'whole' || (group === 'team' && (has(all, a.canvasser_user_id) || has(all, a.closer_user_id))) || has(setters, a.canvasser_user_id) || has(closers, a.closer_user_id))
  const sits = data.sits.filter(credited)
  const sales = data.sales.filter(credited)

  // Each time is read once, however many periods ask.
  const times = (rows: readonly { at: string | null }[]) => rows.flatMap((r) => { const t = r.at ? Date.parse(r.at) : NaN; return Number.isNaN(t) ? [] : [t] })
  const at = { sets: times(sets.map((a) => ({ at: a.created_at }))), booked: times(booked.map((a) => ({ at: a.created_at }))), sits: times(sits), sales: times(sales) }
  const series = buckets.map((b) => {
    const [from, to] = [b.start.getTime(), b.end.getTime()]
    const inside = (list: number[]) => list.filter((t) => t >= from && t <= to).length
    return { label: b.label, sets: inside(at.sets), booked: inside(at.booked), sits: inside(at.sits), sales: inside(at.sales) }
  })
  const totals = series.reduce((t, b) => ({ sets: t.sets + b.sets, booked: t.booked + b.booked, sits: t.sits + b.sits, sales: t.sales + b.sales }), { sets: 0, booked: 0, sits: 0, sales: 0 })
  return { buckets: series, totals }
}

/** The chart's rows. The line ends at the last full month; this month is its own dot, "so far": a part month beside full ones is no drop. */
export const chartRows = (buckets: readonly (CoachingSeries['buckets'][number] & { quotes?: number })[]): Record<string, string | number>[] =>
  buckets.map(({ soFar, label, ...b }) => (soFar ? { label: `${label} so far`, ...Object.fromEntries(Object.entries(b).map(([k, v]) => [`${k}SoFar`, v])) } : { label, ...b }))
