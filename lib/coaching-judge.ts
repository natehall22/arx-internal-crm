/**
 * Team Coaching: one person's own rates, the same rates over the rest of the team, and the one step that is behind. The person's card and
 * the table's "Work on" column both ask here, so they can never name two different things. Pure.
 */
import { MIN_EACH, MIN_TEAM, coachStep, creditedHistory, type CoachAnswer } from '@/lib/coaching-step'
import { learnFunnel, type Credited, type ForecastHistory, type HistorySet, type LearnedStep, type LearnedStepKey } from '@/lib/goals-forecast'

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

export function judge(p: {
  person: { id: string; setter: boolean }
  /** The other people on the viewer's own page. */
  others: readonly { id: string; setter: boolean }[]
  history: ForecastHistory
  doors: readonly { user_id: string; at: string }[]
  withDoors: boolean
  now: Date
  /** Their own recent days: 90, or since their first record. */
  recentDays: number
  averageSale: number | null
}): Judged {
  const { person, history, doors, now } = p
  const kind = person.setter ? 'setter' as const : 'closer' as const
  const self = new Set([person.id])
  const of = (setter: boolean) => new Set(p.others.filter((o) => o.id !== person.id && o.setter === setter).map((o) => o.id))
  const mates = of(person.setter)
  const funnel = learnFunnel(creditedHistory(history, self, kind, doors), now, []).steps
  const coachedOn: ForecastHistory = kind === 'closer' ? { ...history, sets: history.sets.filter(ownSet) } : history
  const keys: LearnedStepKey[] = kind === 'setter' ? [...(p.withDoors ? ['doorToSet' as const] : []), 'setToSit'] : ['setToSit', 'sitToSale']
  const learn = (people: ReadonlySet<string>, as: 'setter' | 'closer', from: ForecastHistory) => learnFunnel(creditedHistory(from, people, as, doors), now, []).steps
  const steps = learn(self, kind, coachedOn).filter((s) => keys.includes(s.key))
  /** "The team" is people with a few records each in that very step, never one person under another name. */
  const isTeam = (ids: (string | null | undefined)[], team: ReadonlySet<string>) => {
    const each = new Map<string, number>()
    for (const id of ids) if (id && team.has(id)) each.set(id, (each.get(id) ?? 0) + 1)
    return Array.from(each.values()).filter((n) => n >= MIN_EACH).length >= MIN_TEAM
  }
  const credit = (c: Credited) => (kind === 'setter' ? c.setterId : c.closerId)
  const doing: Record<string, (string | null | undefined)[]> = { doorToSet: doors.map((d) => d.user_id), setToSit: coachedOn.sets.map(credit), sitToSale: history.sits.map(credit) }
  const team = learn(mates, kind, coachedOn).filter((s) => keys.includes(s.key) && isTeam(doing[s.key], mates))
  const cut = now.getTime() - p.recentDays * DAY
  const lately = (rows: readonly { at: string }[]) => (rows.filter((r) => Date.parse(r.at) >= cut).length / p.recentDays) * 30
  const mine = (c: Credited) => credit(c) === person.id
  const answer = coachStep({ kind, steps, team, averageSale: p.averageSale, perMonth: { doorToSet: lately(doors.filter((d) => d.user_id === person.id)), setToSit: lately(coachedOn.sets.filter(mine)), sitToSale: lately(history.sits.filter(mine)) } })
  // What the team's closers sign, for working back a setter's income goal: never one closer's rate alone.
  const closers = kind === 'setter' ? of(false) : mates
  const teamClose = isTeam(history.sits.map((s) => s.closerId), closers) ? learn(closers, 'closer', history).find((s) => s.key === 'sitToSale')?.rate ?? null : null
  const teamSit = kind === 'closer' ? learn(mates, kind, history).find((s) => s.key === 'setToSit') : team.find((s) => s.key === 'setToSit')
  return {
    ...answer, funnel, steps,
    team: { ...(teamClose === null ? {} : { sitToSale: teamClose }), ...(teamSit?.rate != null && isTeam(history.sets.map(credit), mates) ? { setToSit: teamSit.rate } : {}) },
  }
}

/** Visits that are over and have no result saved, booked for this closer. `before` = the start of today: today's can still be answered. */
export const unsavedOf = (history: Pick<ForecastHistory, 'sets'>, closerId: string, before: number): number =>
  history.sets.filter((s) => s.closerId === closerId && s.noResult && Date.parse(s.at) < before).length
