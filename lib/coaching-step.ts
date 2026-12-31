/**
 * Team Coaching, one person: the ONE step to work on. Pure and client-safe. The rates are `learnFunnel` / `learnQuotes` over that
 * person's own records (never a second counting rule); this file only compares them and says the result in words.
 *
 * A step is named when the person is behind by more than chance makes (`realGap` at PERSON_BAR): behind the rest of the team they are coached with, or
 * behind their own earlier rate. Of those, the one whose fix would bring the most. Too few records = no rate and no step. How MUCH they do is
 * never a step: a closer does not book their own visits, and a season moves everyone (`fewerThanTeam` says it as a fact).
 */
import type { CoachingCounts } from '@/lib/coaching-trend'
import { MIN_DOOR_SAMPLE, MIN_RATE_SAMPLE, realGap, type Credited, type ForecastHistory, type LearnedStep, type LearnedStepKey } from '@/lib/goals-forecast'
import { about, plural, usd } from '@/lib/forecast-words'

export type CoachKind = 'setter' | 'closer'
/** What a step ends in. A setter's work ends at a sit; a closer's at a sale. */
export type CoachUnit = 'sets' | 'sits' | 'sales'

/** `own` = found against the team, for a reader who may not see the team: only their own number is there, and nothing says how it was judged. */
export type Against = 'team' | 'past' | 'own'

export type CoachStep = {
  key: LearnedStepKey
  against: Against
  /** value 0-1, `sample` = how many it rests on. */
  now: { value: number; sample: number; days: number | null }
  then: { value: number; sample: number; days: number | null }
  gain: { count: number; of: CoachUnit; dollars: number | null }
}

export type CoachWords = { sets: string; sits: string; /** "inspections", "estimate visits". */ visits: string }

/**
 * The people's own records: a setter's by who set it, a closer's by who closes it, as the boards credit them. Each record once. Only what
 * ENTERS a step is cut to them; what it is matched with stays whole, since a visit, its deal and its sale can credit different people.
 */
export function creditedHistory(history: ForecastHistory, people: ReadonlySet<string>, kind: CoachKind, doors: readonly { user_id: string; at: string }[]): ForecastHistory {
  const theirs = (r: Credited) => { const id = kind === 'setter' ? r.setterId : r.closerId; return !!id && people.has(id) }
  return {
    doors: kind === 'setter' ? doors.filter((d) => people.has(d.user_id)).map((d) => d.at) : [],
    sets: history.sets.filter(theirs), sits: history.sits.filter(theirs), everySit: history.sits, sales: history.sales, changeOrders: [], payments: [],
  }
}

const UNIT_AFTER: Record<LearnedStepKey, CoachUnit> = { doorToSet: 'sets', setToSit: 'sits', sitToSale: 'sales', quoteToSale: 'sales' }
const STEPS_OF: Record<CoachKind, LearnedStepKey[]> = { setter: ['doorToSet', 'setToSit'], closer: ['setToSit', 'sitToSale', 'quoteToSale'] }

/**
 * How far behind counts as behind, for ONE person's card. A card makes up to four comparisons (two rates, each with the team and with
 * their past), so each needs a higher bar than the Forecast's: with this one, about 1 card in 20 names a step for someone who is not
 * behind at all (coaching-forecast.test.ts plays it out).
 */
export const PERSON_BAR = 2.3
/** "Looks well behind" the team: at most half its rate, and past the Forecast's usual bar (`realGap`). Between that and PERSON_BAR it is only said, as too few to be sure. */
const WELL_BEHIND = 1 / 2
/** The past must hold this many days for a count to be compared with it (half a quarter, as the Forecast's quarters). */
export const MIN_PAST_DAYS = 45
/** A "team" is at least this many other people, each with at least MIN_EACH records in the step. */
export const MIN_TEAM = 2
export const MIN_EACH = 5

export type CoachAnswer = { step: CoachStep | null; /** The one they are clearly ahead in, by the same test. */ ahead: Pick<CoachStep, 'key' | 'against' | 'now' | 'then'> | null; /** A rate that looks well behind the team's, with too few records to be sure. A fact to say, never a step. Only when there is no step. */ watch: Pick<CoachStep, 'key' | 'against' | 'now' | 'then'> | null; /** What was really compared. Empty = nothing could be, so nothing may be called fine. */ compared: Against[]; /** What each rate was compared with and not found clearly behind. */ same: Partial<Record<LearnedStepKey, Against[]>> }

export function coachStep(p: {
  kind: CoachKind
  steps: readonly LearnedStep[]
  /** The same rates over the rest of the team; a step fewer than MIN_TEAM of them do is left out by the caller. */
  team: readonly LearnedStep[]
  /** What enters each step in 30 days, by their own recent time: doors, sets (booked for a closer), sits or quotes. */
  perMonth: Partial<Record<LearnedStepKey, number>>
  /** null = dollars are not shown to this viewer, or too few sales to know the average. */
  averageSale: number | null
}): CoachAnswer {
  const mine = STEPS_OF[p.kind]
  const rateOf = (k: LearnedStepKey) => p.steps.find((s) => s.key === k)?.rate ?? null
  /** Carried on through this person's own later rates, as far as they are known. */
  const gainFrom = (count: number, at: CoachUnit): CoachStep['gain'] => {
    let n = count
    let of = at
    for (const k of ['setToSit', 'sitToSale'] as const) {
      const rate = rateOf(k)
      if (!mine.includes(k) || of !== (k === 'setToSit' ? 'sets' : 'sits') || rate === null) continue
      n *= rate
      of = UNIT_AFTER[k]
    }
    return { count: n, of, dollars: of === 'sales' && p.averageSale !== null ? n * p.averageSale : null }
  }
  const found: CoachStep[] = []
  const ahead: NonNullable<CoachAnswer['ahead']>[] = []
  const watch: NonNullable<CoachAnswer['watch']>[] = []
  const compared = new Set<Against>()
  const same: CoachAnswer['same'] = {}
  for (const s of p.steps) {
    if (!mine.includes(s.key) || s.rate === null) continue
    const rate = s.rate
    const now = { value: rate, sample: s.sample, days: s.days }
    const look = (against: 'team' | 'past', then: { rate: number; sample: number; days: number | null }) => {
      compared.add(against)
      if (then.rate <= rate || !realGap({ rate, sample: s.sample }, then, PERSON_BAR)) same[s.key] = [...(same[s.key] ?? []), against]
      if (then.rate < rate && realGap({ rate, sample: s.sample }, then, PERSON_BAR)) ahead.push({ key: s.key, against, now, then: { value: then.rate, sample: then.sample, days: then.days } })
      if (then.rate <= rate) return
      if (!realGap({ rate, sample: s.sample }, then, PERSON_BAR)) {
        if (against === 'team' && rate <= then.rate * WELL_BEHIND && realGap({ rate, sample: s.sample }, then)) watch.push({ key: s.key, against, now, then: { value: then.rate, sample: then.sample, days: then.days } })
        return
      }
      found.push({ key: s.key, against, now, then: { value: then.rate, sample: then.sample, days: then.days }, gain: gainFrom((p.perMonth[s.key] ?? 0) * (then.rate - rate), UNIT_AFTER[s.key]) })
    }
    const t = p.team.find((x) => x.key === s.key)
    if (t && t.rate !== null) look('team', { rate: t.rate, sample: t.sample, days: t.days })
    if (s.before) look('past', { ...s.before, days: null })
  }
  // Under a tenth of one a month is not worth naming.
  const step = found.filter((f) => f.gain.count >= 0.1).sort((a, b) => b.gain.count - a.gain.count)[0] ?? null
  return { step, watch: step ? null : watch.sort((a, b) => a.now.value / a.then.value - b.now.value / b.then.value)[0] ?? null, ahead: ahead.sort((a, b) => b.now.value / b.then.value - a.now.value / a.then.value)[0] ?? null, compared: Array.from(compared), same }
}

/** Said as a fact, never as a step: a closer does not control what is booked for them. */
export type FewerFact = { recent: number; before: number; recentDays: number; beforeDays: number }
/**
 * Did their own pace drop, AND by more than the rest of the team's over the same days? Both, each by more than chance: a slow season is
 * never held against anyone, and nobody steady looks slow because someone else grew. Only teammates who were already working half a quarter
 * before the last 90 days count: a new hire's work is all recent. `cut` = when those 90 days began. null = no, or too little to say.
 */
export function fewerThanTeam(own: FewerFact, mates: readonly { id: string; t: number }[], cut: number): FewerFact | null {
  const first = new Map<string, number>()
  for (const m of mates) first.set(m.id, Math.min(m.t, first.get(m.id) ?? Infinity))
  const steady = mates.filter((m) => first.get(m.id)! <= cut - MIN_PAST_DAYS * 86_400_000)
  const mine = own.recent + own.before
  if (own.beforeDays < MIN_PAST_DAYS || own.recentDays < 1 || mine < MIN_RATE_SAMPLE || steady.length < MIN_RATE_SAMPLE || new Set(steady.map((m) => m.id)).size < MIN_TEAM) return null
  // Counts over days: the same test as a rate's, on how many a day.
  const drop = own.before / own.beforeDays - own.recent / own.recentDays
  if (drop <= Math.sqrt((mine / (own.recentDays + own.beforeDays)) * (1 / own.recentDays + 1 / own.beforeDays)) * PERSON_BAR) return null
  const [a, b] = [{ rate: own.recent / mine, sample: mine }, { rate: steady.filter((m) => m.t >= cut).length / steady.length, sample: steady.length }]
  return a.rate < b.rate && realGap(a, b, PERSON_BAR) ? own : null
}

// ── The words ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type CoachForecast = {
  kind: CoachKind
  /** A company that sells by quote is coached on its quotes. */
  shape: 'field' | 'quotes'
  /** The company's own words ("Sets", "Sits"; "Estimate visits set", "Visits done"). */
  words: CoachWords
  month: { label: string; daysLeft: number; /** Mon-Fri after today. */ workdays: number; counts: CoachingCounts; quotes: number; /** A setter's, or a closer's who sells without inspections. */ doors: number }
  next: { label: string; workdays: number }
  /** The last 90 days (or since their first record), as counted. */
  lately: { days: number; counts: CoachingCounts; quotes: number; doors: number }
  /** Their own rates, for working a goal back. `rate` null = too few records. */
  rates: Partial<Record<LearnedStepKey, { rate: number | null; sample: number }>>
  /** Sales in the days the close rate rests on that have no sit saved anywhere: they needed a visit too, so planning counts them. */
  salesNoSit: number
  /** Every sale in those same days. */
  salesCounted: number
  /** A closer with no close rate of their own, most of whose recent sales have no sit saved: that is how they sell, so nothing here asks for sits. */
  noSits: boolean
  /** `soldOutlook` on the count their goal is in: a closer's sales, a setter's sets. No likely or high unless it was earned, as for dollars (`personFinishRefusal`). */
  outlook: { likely: number | null; high: number | null; bestStretch: number | null }
  /** Their best full month of the last year. */
  best: Partial<Record<'sets' | 'sits' | 'quotes' | 'sales', { count: number; label: string; /** Their own doors that month. */ doors?: number }>>
  /** This month's sales that no sit of this month explains. */
  oddSales: { noResult: number; earlier: number }
  /** null = this viewer sees no dollars here. `likely` null = `why` says it. */
  sold: { soFar: number; likely: number | null; low: number | null; high: number | null; bestStretch: number | null; why: 'few_sales' | 'short_history' | 'too_far' | 'untested' | 'no_better' | null; tested: { months: number; averageMiss: number } | null } | null
  step: CoachStep | null
  ahead: CoachAnswer['ahead']
  watch: CoachAnswer['watch']
  compared: CoachAnswer['compared']
  same: CoachAnswer['same']
  /** The rest of the team's own rates, only for a viewer who sees the team: what a plan uses while a person has none of their own. */
  teamRates: Partial<Record<LearnedStepKey, number>>
  /** What they have done since their first record (a year at most), the newest included: sits (a setter's sets, a quotes rep's quotes). */
  doneSoFar: number
  /** Visits of theirs that are over with no result saved. */
  unsaved: number
  fewer: FewerFact | null
  /** Rates this person has too few records for: what there is, and what it takes. */
  thin: { key: LearnedStepKey; sample: number }[]
  /** How long this answer may be shown again without asking: ten minutes, less when the company's day ends sooner. */
  freshForMs: number
  /** Nothing at all in the last year. */
  empty: boolean
  /** false = made for someone who sees only themselves: nothing here says anything about a team. */
  seesTeam: boolean
  /** Selling or setting is their job. */
  sells: boolean
  /** Their first record (else their login) is under about six months old. */
  newHere: boolean
  /** Of the visits booked for a closer lately: how many they booked themselves, and whether setters booked most. */
  ownBooked: number
  fedBySetters: boolean
  /** Their own goal for the month from Sisu. null = none set (the page then uses the one from their income goal). */
  goal: { sales: number | null; dollars: number | null } | null
  /** They have a goal in Sisu, also when this viewer may not see it (a goal in dollars). */
  sisuGoal: boolean
  /** A setter's Sisu goal in effect today, a week. */
  setsPerWeek: number | null
}

const low = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const STAGE_BEFORE: Record<LearnedStepKey, (w: CoachWords) => string> = { doorToSet: () => 'doors', setToSit: (w) => low(w.sets), sitToSale: (w) => low(w.sits), quoteToSale: () => 'quotes sent' }
const BECOMES: Record<LearnedStepKey, (w: CoachWords) => string> = { doorToSet: (w) => `end in ${low(w.sets)}`, setToSit: () => 'happen', sitToSale: () => 'end in a sale', quoteToSale: () => 'get approved' }
const TITLE: Record<CoachStep['key'], (w: CoachWords) => string> = {
  doorToSet: (w) => `Doors to ${low(w.sets)}`, setToSit: (w) => `${w.sets} that happen`, sitToSale: () => 'Close rate', quoteToSale: () => 'Quotes approved',
}
export const stepTitle = (s: CoachStep, w: CoachWords): string => TITLE[s.key](w)
const one = (v: number) => (v < 9.95 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v).toString())
/** "4%", never "3.8%": a rate over a few dozen records is not known to a tenth. Doors keep one, since 2.4% and 1.6% are far apart there. */
export const ratePct = (v: number, key?: LearnedStepKey): string => (key === 'doorToSet' && v < 0.1 ? `${(v * 100).toFixed(1).replace(/\.0$/, '')}%` : v > 0 && v < 0.005 ? 'under 1%' : `${Math.round(v * 100)}%`)
const through = (r: { value: number; sample: number }) => `${Math.round(r.value * r.sample).toLocaleString('en-US')} of ${r.sample.toLocaleString('en-US')}`
const window = (days: number | null) => (days ? `, last ${days} days` : '')

/** "18% of sits end in a sale (9 of 50, last 180 days). The rest of the team: 31% (40 of 129). The newest are left out: they are still being decided." */
export function stepLine(s: CoachStep, w: CoachWords, your = ''): string {
  const what = `${ratePct(s.now.value, s.key)} of ${your ? `${your} ` : ''}${STAGE_BEFORE[s.key](w)} ${BECOMES[s.key](w)} (${through(s.now)}${window(s.now.days)}).`
  const newest = s.key === 'doorToSet' ? '' : ' The newest are left out: they are still being decided.'
  if (s.against === 'own') return `${what}${newest}`
  return `${what} ${s.against === 'team' ? 'The rest of the team' : 'Before that'}: ${ratePct(s.then.value, s.key)} (${through(s.then)}${s.against === 'team' ? window(s.then.days) : ''}).${newest}`
}

/**
 * What someone who may not see the team is sent: the same step their manager's card names, with their own number only. No team rate, sample,
 * gain or comparison is left in it, so nothing about the others can be worked back.
 */
export function withoutTeam(f: CoachForecast): CoachForecast {
  const bare = <T extends { against: Against; now: CoachStep['now']; then: CoachStep['then'] }>(x: T): T => (x.against === 'team' ? { ...x, against: 'own', then: x.now } : x)
  const step = f.step?.against === 'team' ? { ...bare(f.step), gain: { ...f.step.gain, count: 0, dollars: null } } : f.step
  return {
    ...f, step, ahead: f.ahead && bare(f.ahead), watch: null, seesTeam: false,
    same: Object.fromEntries(Object.entries(f.same).map(([k, v]) => [k, v!.map((c) => (c === 'team' ? 'own' as const : c))])),
    compared: f.compared.length ? Array.from(new Set(f.compared.map((c) => (c === 'team' ? 'own' as const : c)))) : [], teamRates: {}, fewer: null,
  }
}

const DONE: Record<LearnedStepKey, (w: CoachWords) => string> = { doorToSet: (w) => `doors ended in ${low(w.sets)}`, setToSit: () => 'happened', sitToSale: () => 'signed', quoteToSale: () => 'approved' }
/** "2 of 34 signed. Could be chance. Look again at 50." For whoever coaches them, never for them. */
export const watchLine = (s: NonNullable<CoachAnswer['watch']>, w: CoachWords): string => `${through(s.now)} ${DONE[s.key](w)}. Could be chance. Look again at ${(Math.ceil((s.now.sample + 10) / 25) * 25).toLocaleString('en-US')}.`
/** The first thing to do about it: look once, before anyone is told anything. */
export function lookLine(key: LearnedStepKey, w: CoachWords, self: boolean): { title: string; say: string } {
  if (key === 'sitToSale') return { title: 'Sit in on one', say: self ? `Ask to have someone sit in on one of your next ${low(w.visits)}.` : `Sit in on one of their next ${low(w.visits)}.` }
  if (key === 'quoteToSale') return { title: 'Go through one quote', say: self ? 'Go through one of your last quotes with someone.' : 'Go through one of their last quotes together.' }
  if (key === 'doorToSet') return { title: 'Knock together once', say: self ? 'Ask someone to knock with you for an hour.' : 'Knock with them for an hour.' }
  return { title: 'Check one booking', say: `Make sure ${self ? 'your' : 'their'} next one is confirmed the day before.` }
}

/** "Matching the team is about 3 more sales a month (about $30,000), if the rest stays the same." Under one a month: "1 more sale every 3 months". */
export function gainLine(s: CoachStep, w: CoachWords): string {
  const count = Math.round(s.gain.count)
  const every = Math.round(1 / s.gain.count)
  const what = (n: number) => (s.gain.of === 'sales' ? plural(n, 'more sale', 'more sales') : `${n} more ${low(s.gain.of === 'sets' ? w.sets : w.sits)}`)
  const many = count >= 1 && every <= 1 ? `${what(count)} a month` : `${what(1)} every ${plural(every, 'month')}`
  return `${s.against === 'team' ? 'Matching the team' : 'Getting back to that'} is about ${many}${s.gain.dollars === null ? '' : ` (${about(s.gain.dollars)}${count >= 1 && every <= 1 ? '' : ' a month'})`}, if the rest stays the same.`
}

/** The one thing to do about a rate that is behind. For whoever coaches them; on their own page, for them. */
export function actionLine(key: LearnedStepKey, w: CoachWords, self: boolean): string {
  if (key === 'sitToSale') return self ? 'Ask to have someone sit in on your next two.' : `Sit in on their next two ${low(w.visits)} and see where the sale stops.`
  if (key === 'quoteToSale') return self ? 'Go through your last few with your manager.' : 'Go through their last two unanswered quotes together.'
  if (key === 'doorToSet') return self ? 'Ask someone to knock with you for an hour.' : 'Knock with them for an hour and see where it stops.'
  return self ? 'Confirm each one the day before.' : 'Make sure each one is confirmed the day before.'
}

/** "an inspection", "an estimate visit". */
export const aVisit = (w: CoachWords): string => { const v = low(w.visits).replace(/s$/, ''); return `${/^[aeiou]/.test(v) ? 'an' : 'a'} ${v}` }

/** What a rate is short of. The boxes above count everything made lately; a rate counts only what has had time to be decided. */
function thinLine(t: { key: LearnedStepKey; sample: number }, w: CoachWords): string {
  const n = t.sample.toLocaleString('en-US')
  if (t.sample === 0 && t.key !== 'doorToSet') return `None is old enough to judge yet; a rate takes ${MIN_RATE_SAMPLE}.`
  if (t.key === 'doorToSet') return `Only ${n} doors in the last year; a rate takes ${MIN_DOOR_SAMPLE}.`
  if (t.key === 'setToSit') return `Only ${n} ${low(w.sets)} in the last year ${t.sample === 1 ? 'has' : 'have'} a result saved; a rate takes ${MIN_RATE_SAMPLE}.`
  return `Only ${n} ${t.key === 'sitToSale' ? `${low(w.sits)} in the last year` : 'quotes'} ${t.sample === 1 ? 'is' : 'are'} old enough to judge; a rate takes ${MIN_RATE_SAMPLE}.`
}

/** Said in place of a step. Nothing is called fine unless it was really compared. */
export function noStepLine(f: Pick<CoachForecast, 'step' | 'compared' | 'thin' | 'words' | 'empty'> & Partial<Pick<CoachForecast, 'noSits'>>, self = false): string | null {
  if (f.step) return null
  if (f.empty) return 'Nothing recorded in the last year, so there is nothing to coach from yet.'
  if (f.noSits && !f.compared.length) return `Most of ${self ? 'your' : 'their'} sales come without ${aVisit(f.words)}, so there is no close rate to compare.`
  const short = f.thin.length ? ` ${thinLine(f.thin[f.thin.length - 1], f.words)}` : ''
  if (!f.compared.length) return f.thin.length ? `Too early to tell.${short}` : 'There is no earlier rate and no team to compare with yet.'
  if (f.compared.includes('own')) return `Nothing is clearly behind.${short}`
  return `Not clearly behind ${f.compared.map((c) => (c === 'team' ? 'the team' : self ? 'your own past' : 'their own past')).join(' or ')}.${short}`
}

/** "1 sit", "2 sits"; "1 inspection set"; "1 quote sent"; "1 visit done". */
export const count = (n: number | string, many: string): string => `${typeof n === 'number' ? n.toLocaleString('en-US') : n} ${String(n) === '1' ? many.replace(/s( set| sent| done)?$/, '$1') : many}`

/** "Fewer inspections were booked for them: 5 in the last 90 days, 150 in the 190 days before. The rest of the team did not drop as much." */
export function fewerLine(f: Pick<CoachForecast, 'fewer' | 'kind' | 'shape' | 'words'>, self: boolean): string | null {
  if (!f.fewer) return null
  const { recent, recentDays, before, beforeDays } = f.fewer
  const what = f.kind === 'setter' ? `Fewer ${low(f.words.visits)} set` : f.shape === 'quotes' ? 'Fewer quotes sent' : `Fewer ${low(f.words.visits)} were booked for ${self ? 'you' : 'them'}`
  return `${what}: ${recent.toLocaleString('en-US')} in the last ${plural(recentDays, 'day')}, ${before.toLocaleString('en-US')} in the ${plural(beforeDays, 'day')} before. The rest of the team did not drop as much.`
}

export type CoachRow = { value: string; note: string }

export const paceHint = (n: number, days: number): string => (n >= 5 && days >= MIN_PAST_DAYS ? `About ${one((n / days) * 30)} a month lately` : `${n} in ${plural(days, 'day')}`)

/** "Sold $14,200 so far this month, with 11 days left." */
export function monthLine(f: Pick<CoachForecast, 'sold' | 'month' | 'kind'>): string {
  const { daysLeft, counts } = f.month
  if (f.kind === 'setter') return daysLeft === 0 ? 'The last day.' : `${plural(daysLeft, 'day')} left.`
  return `${f.sold ? `Sold ${usd(f.sold.soFar)}` : plural(counts.sales, 'sale')} so far this month, ${daysLeft === 0 ? 'on the last day' : `with ${plural(daysLeft, 'day')} left`}.`
}

/** The likely finish. Only when it was earned: no row says there is no guess. */
export function finishRow(sold: NonNullable<CoachForecast['sold']>): CoachRow | null {
  return sold.likely === null ? null : { value: about(sold.likely), note: `${about(Math.max(sold.soFar, sold.low ?? sold.soFar))} to ${about(sold.high ?? sold.likely)}${sold.tested ? `. Off by about ${about(sold.tested.averageMiss)} on the last ${sold.tested.months} full months` : ''}` }
}
