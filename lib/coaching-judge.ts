/**
 * Team Coaching: one person's own rates, the same rates over the rest of the team, and the one step that is behind. The person's card and
 * the table's "Work on" column both ask here, so they can never name two different things. Pure.
 */
import { MIN_EACH, MIN_TEAM, coachStep, creditedHistory, type CoachAnswer } from '@/lib/coaching-step'
import { funnelParts, learnParts, type Credited, type FunnelParts, type ForecastHistory, type HistorySet, type LearnedStep, type LearnedStepKey } from '@/lib/goals-forecast'

const DAY = 86_400_000
/** A closer answers for the visits they booked themselves; one a setter booked is that setter's. */
const ownSet = (s: HistorySet) => !s.setterId || s.setterId === s.closerId

export type Judged = CoachAnswer & {
  /** Every rate over what is theirs (a closer's booked visits include those set for them): for working a goal back. */
  funnel: LearnedStep[]
  /** The steps they are coached on. */
  steps: LearnedStep[]
  /** The rest of the team's rates, each made of enough people. Empty for someone who sees only themselves. */
  team: Partial<Record<LearnedStepKey, number>>
}

type Kind = 'setter' | 'closer'
type Door = { user_id: string; at: string }
/** Everyone's parts, counted once for a set of records and kept with it: a team's rate is then only its people's parts added up. */
export type CoachIndex = {
  /** `own` = only the visits a closer booked themselves (what they are coached on). */
  parts: (id: string, kind: Kind, own: boolean) => FunnelParts
  /** How many records of a step are theirs. */
  records: (id: string, kind: Kind, key: LearnedStepKey) => number
  /** Every visit booked for this closer; every door this person knocked. */
  booked: (id: string) => readonly HistorySet[]
  doors: (id: string) => readonly Door[]
}
export function coachIndex(history: ForecastHistory, doors: readonly Door[]): CoachIndex {
  const by = <T>(rows: readonly T[], id: (r: T) => string | null | undefined) => {
    const out = new Map<string, T[]>()
    for (const r of rows) { const k = id(r); if (k) { const have = out.get(k); if (have) have.push(r); else out.set(k, [r]) } }
    return out
  }
  const own = history.sets.filter(ownSet)
  const rows = {
    setter: { sets: by(history.sets, (s) => s.setterId), sits: by(history.sits, (s) => s.setterId) },
    closer: { sets: by(history.sets, (s) => s.closerId), sits: by(history.sits, (s) => s.closerId) },
    own: by(own, (s) => s.closerId), doors: by(doors, (d) => d.user_id),
  }
  // What a person's records can match: the sits of their visits' deals and leads, the sales of their sits' deals. Never the whole company again for each.
  const matching = { deal: by(history.sits, (s) => s.opportunityId), lead: by(history.sits, (s) => s.leadId), sales: by(history.sales, (s) => s.opportunityId) }
  const found = <T>(ids: (string | null | undefined)[], ...maps: Map<string, T[]>[]) => Array.from(new Set(ids.flatMap((id) => (id ? maps.flatMap((m) => m.get(id) ?? []) : []))))
  const made = new Map<string, FunnelParts>()
  return {
    parts: (id, kind, ownOnly) => {
      const key = `${kind}:${kind === 'closer' && ownOnly}:${id}`
      let p = made.get(key)
      if (!p) {
        const sets = (kind === 'closer' && ownOnly ? rows.own : rows[kind].sets).get(id) ?? []
        const sits = rows[kind].sits.get(id) ?? []
        // What enters a step is theirs; what it is matched with is anyone's (creditedHistory's rule).
        p = funnelParts({
          ...creditedHistory({ ...history, sets, sits }, new Set([id]), kind, rows.doors.get(id) ?? []),
          everySit: found(sets.flatMap((s) => [s.opportunityId, s.leadId]), matching.deal, matching.lead), sales: found(sits.map((s) => s.opportunityId), matching.sales),
        })
        made.set(key, p)
      }
      return p
    },
    records: (id, kind, key) => (key === 'doorToSet' ? rows.doors.get(id) : key === 'setToSit' ? (kind === 'closer' ? rows.own : rows.setter.sets).get(id) : rows[kind].sits.get(id))?.length ?? 0,
    booked: (id) => rows.closer.sets.get(id) ?? [],
    doors: (id) => rows.doors.get(id) ?? [],
  }
}

export function judge(p: {
  person: { id: string; setter: boolean }
  /** The other people on the viewer's own page. */
  others: readonly { id: string; setter: boolean }[]
  history: ForecastHistory
  index: CoachIndex
  withDoors: boolean
  now: Date
  /** Their own recent days: 90, or since their first record. */
  recentDays: number
  averageSale: number | null
}): Judged {
  const { person, history, now, index } = p
  const kind: Kind = person.setter ? 'setter' : 'closer'
  const of = (setter: boolean) => p.others.filter((o) => o.id !== person.id && o.setter === setter).map((o) => o.id)
  const mates = of(person.setter)
  const learn = (people: readonly string[], as: Kind, own: boolean) => learnParts(people.map((id) => index.parts(id, as, own)), now)
  const funnel = learn([person.id], kind, false)
  const keys: LearnedStepKey[] = kind === 'setter' ? [...(p.withDoors ? ['doorToSet' as const] : []), 'setToSit'] : ['setToSit', 'sitToSale']
  const steps = learn([person.id], kind, true).filter((s) => keys.includes(s.key))
  /** "The team" is people with a few records each in that very step, never one person under another name. */
  const isTeam = (n: (id: string) => number, team: readonly string[]) => team.filter((id) => n(id) >= MIN_EACH).length >= MIN_TEAM
  const team = learn(mates, kind, true).filter((s) => keys.includes(s.key) && isTeam((id) => index.records(id, kind, s.key), mates))
  const cut = now.getTime() - p.recentDays * DAY
  const lately = (rows: readonly { at: string }[]) => (rows.filter((r) => Date.parse(r.at) >= cut).length / p.recentDays) * 30
  const mine = (c: Credited) => (kind === 'setter' ? c.setterId : c.closerId) === person.id
  const answer = coachStep({ kind, steps, team, averageSale: p.averageSale, perMonth: { doorToSet: lately(index.doors(person.id)), setToSit: lately(history.sets.filter((s) => mine(s) && (kind === 'setter' || ownSet(s)))), sitToSale: lately(history.sits.filter(mine)) } })
  // What the team's closers sign, for working back a setter's income goal: never one closer's rate alone.
  const closers = kind === 'setter' ? of(false) : mates
  const teamClose = isTeam((id) => index.records(id, 'closer', 'sitToSale'), closers) ? learn(closers, 'closer', false).find((s) => s.key === 'sitToSale')?.rate ?? null : null
  const teamSit = kind === 'closer' ? learn(mates, kind, false).find((s) => s.key === 'setToSit') : team.find((s) => s.key === 'setToSit')
  return {
    ...answer, funnel, steps,
    team: { ...(teamClose === null ? {} : { sitToSale: teamClose }), ...(teamSit?.rate != null && isTeam(kind === 'setter' ? (id) => index.records(id, 'setter', 'setToSit') : (id) => index.booked(id).length, mates) ? { setToSit: teamSit.rate } : {}) },
  }
}

/** Results still worth asking for: older ones are nobody's memory any more. */
export const UNSAVED_DAYS = 60
/** Visits of the last 60 days that are over, have no result saved and were not closed out as "not recorded". `before` = the start of today: today's can still be answered. */
export const unsavedOf = (index: Pick<CoachIndex, 'booked'>, closerId: string, before: number): number =>
  index.booked(closerId).filter((s) => { const t = Date.parse(s.at); return s.noResult && !s.closedOut && t < before && t >= before - UNSAVED_DAYS * DAY }).length
