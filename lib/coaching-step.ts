/**
 * Team Coaching, one person: the ONE step to work on. Pure and client-safe. The rates are `learnFunnel` / `learnQuotes` over that
 * person's own records (never a second counting rule); this file only compares them and says the result in words.
 *
 * A step is named when the person is behind by more than chance makes (`realGap`): behind the rest of the team they are coached with, or
 * behind their own earlier rate or pace. Of those, the one whose fix would bring the most. Too few records = no rate and no step.
 */
import type { CoachingCounts } from '@/lib/coaching-trend'
import { MIN_RATE_SAMPLE, realGap, type Credited, type ForecastHistory, type LearnedStep, type LearnedStepKey } from '@/lib/goals-forecast'
import { about, pct, plural, usd } from '@/lib/forecast-words'

export type CoachKind = 'setter' | 'closer'
/** What a step ends in. A setter's work ends at a sit; a closer's at a sale. */
export type CoachUnit = 'sets' | 'sits' | 'sales'
export type CoachVolume = 'sets' | 'sits' | 'quotes'

export type CoachStep = {
  key: LearnedStepKey | CoachVolume
  against: 'team' | 'past'
  /** A rate: value 0-1, `sample` = how many it rests on. A pace: value = how many a 30-day month, `sample` = how many were counted. */
  now: { value: number; sample: number; days: number | null }
  then: { value: number; sample: number; days: number | null }
  gain: { count: number; of: CoachUnit; dollars: number | null }
}

export type CoachWords = { sets: string; sits: string }

/** The people's own records: a setter's by who set it, a closer's by who closes it, as the boards credit them. Each record once. */
export function creditedHistory(history: ForecastHistory, people: ReadonlySet<string>, kind: CoachKind, doors: readonly { user_id: string; at: string }[]): ForecastHistory {
  const theirs = (r: Credited) => { const id = kind === 'setter' ? r.setterId : r.closerId; return !!id && people.has(id) }
  return {
    doors: kind === 'setter' ? doors.filter((d) => people.has(d.user_id)).map((d) => d.at) : [],
    sets: history.sets.filter(theirs), sits: history.sits.filter(theirs), sales: history.sales.filter(theirs), changeOrders: [], payments: [],
  }
}

/** How many in the last 90 days and in the time before it (null days = too short a past to compare with). */
export type CoachPace = { recent: number; recentDays: number; before: number; beforeDays: number }
/** The past must hold this many days for a pace to be compared with it (half a quarter, as the Forecast's quarters). */
export const MIN_PAST_DAYS = 45

const UNIT_AFTER: Record<LearnedStepKey, CoachUnit> = { doorToSet: 'sets', setToSit: 'sits', sitToSale: 'sales', quoteToSale: 'sales' }
const STEPS_OF: Record<CoachKind, LearnedStepKey[]> = { setter: ['doorToSet', 'setToSit'], closer: ['setToSit', 'sitToSale', 'quoteToSale'] }

export function coachStep(p: {
  kind: CoachKind
  steps: readonly LearnedStep[]
  /** The same rates over the rest of the people this viewer coaches; none = the viewer sees only this person. */
  team: readonly LearnedStep[] | null
  /** What entered each step in the last 90 days: doors, sets (booked for a closer), sits or quotes. */
  entered: Partial<Record<LearnedStepKey, number>>
  pace: { key: CoachVolume } & CoachPace
  /** null = dollars are not shown to this viewer, or too few sales to know the average. */
  averageSale: number | null
}): CoachStep | null {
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
  for (const s of p.steps) {
    if (!mine.includes(s.key) || s.rate === null) continue
    const now = { value: s.rate, sample: s.sample, days: s.days }
    const perMonth = (p.entered[s.key] ?? 0) / 3
    const add = (against: 'team' | 'past', then: CoachStep['then']) => found.push({ key: s.key, against, now, then, gain: gainFrom(perMonth * (then.value - s.rate!), UNIT_AFTER[s.key]) })
    const t = p.team?.find((x) => x.key === s.key)
    if (t && t.rate !== null && t.rate > s.rate && realGap({ rate: s.rate, sample: s.sample }, { rate: t.rate, sample: t.sample })) add('team', { value: t.rate, sample: t.sample, days: t.days })
    if (s.move === 'down' && s.before) add('past', { value: s.before.rate, sample: s.before.sample, days: null })
  }
  const v = p.pace
  if (v.before >= MIN_RATE_SAMPLE && v.beforeDays >= MIN_PAST_DAYS && v.recentDays > 0) {
    const [now, then] = [v.recent / v.recentDays, v.before / v.beforeDays]
    // The same "more than chance" test as a rate's, for a count over days.
    const noise = Math.sqrt(((v.recent + v.before) / (v.recentDays + v.beforeDays)) * (1 / v.recentDays + 1 / v.beforeDays)) * 1.28
    if (then - now > noise) {
      const more = (then - now) * 30
      const quoteRate = rateOf('quoteToSale')
      const gain = v.key !== 'quotes' ? gainFrom(more, v.key) : { count: more * (quoteRate ?? 0), of: 'sales' as const, dollars: p.averageSale !== null && quoteRate !== null ? more * quoteRate * p.averageSale : null }
      found.push({ key: v.key, against: 'past', now: { value: now * 30, sample: v.recent, days: v.recentDays }, then: { value: then * 30, sample: v.before, days: v.beforeDays }, gain })
    }
  }
  // Under a tenth of one a month is not worth naming. (A quote pace whose approval rate is not known has no gain to say, and stays.)
  return found.filter((f) => f.gain.count >= 0.1 || f.key === 'quotes').sort((a, b) => b.gain.count - a.gain.count)[0] ?? null
}

// ── The words ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type CoachForecast = {
  kind: CoachKind
  /** A company that sells by quote is coached on its quotes. */
  shape: 'field' | 'quotes'
  /** The company's own words ("Sets", "Sits"; "Estimate visits set", "Visits done"). */
  words: CoachWords
  month: { label: string; daysLeft: number; counts: CoachingCounts; quotes: number }
  /** The last 90 days (or since their first record), as counted. */
  lately: { days: number; counts: CoachingCounts; quotes: number }
  /** null = this viewer sees no dollars here. `likely` null = `why` says it. */
  sold: { soFar: number; likely: number | null; low: number | null; high: number | null; why: 'few_sales' | 'short_history' | 'too_far' | 'untested' | 'no_better' | null; tested: { months: number; averageMiss: number } | null } | null
  step: CoachStep | null
  /** Rates this person has too few records for: what there is, and what it takes. */
  thin: { key: LearnedStepKey; sample: number }[]
  /** Nothing at all in the last year. */
  empty: boolean
  /** Their own goal for the month from Sisu. null = none set (the page then uses the one from their income goal). */
  goal: { sales: number | null; dollars: number | null } | null
}

const low = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const STAGE_BEFORE: Record<LearnedStepKey, (w: CoachWords) => string> = { doorToSet: () => 'doors', setToSit: (w) => low(w.sets), sitToSale: (w) => low(w.sits), quoteToSale: () => 'quotes sent' }
const BECOMES: Record<LearnedStepKey, (w: CoachWords) => string> = { doorToSet: (w) => `end in ${low(w.sets)}`, setToSit: () => 'happen', sitToSale: () => 'end in a sale', quoteToSale: () => 'get approved' }
const TITLE: Record<CoachStep['key'], (w: CoachWords) => string> = {
  doorToSet: (w) => `Doors to ${low(w.sets)}`, setToSit: (w) => `${w.sets} that happen`, sitToSale: () => 'Close rate', quoteToSale: () => 'Quotes approved',
  sets: (w) => w.sets, sits: (w) => w.sits, quotes: () => 'Quotes sent',
}
export const stepTitle = (s: CoachStep, w: CoachWords): string => TITLE[s.key](w)
const isPace = (s: CoachStep) => s.key === 'sets' || s.key === 'sits' || s.key === 'quotes'
const one = (v: number) => (v < 9.95 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v).toString())
const through = (r: { value: number; sample: number }) => `${Math.round(r.value * r.sample).toLocaleString('en-US')} of ${r.sample.toLocaleString('en-US')}`
const window = (days: number | null) => (days ? `, last ${days} days` : '')

/** "18% of sits end in a sale (9 of 50, last 180 days). The rest of the team: 31% (40 of 129)." */
export function stepLine(s: CoachStep, w: CoachWords): string {
  if (isPace(s)) return `About ${one(s.now.value)} a month lately (${s.now.sample} in ${plural(s.now.days ?? 0, 'day')}), down from about ${one(s.then.value)} a month before that (${s.then.sample} in ${plural(s.then.days ?? 0, 'day')}).`
  const k = s.key as LearnedStepKey
  return `${pct(s.now.value)} of ${STAGE_BEFORE[k](w)} ${BECOMES[k](w)} (${through(s.now)}${window(s.now.days)}). ${s.against === 'team' ? 'The rest of the team' : 'Before that'}: ${pct(s.then.value)} (${through(s.then)}${s.against === 'team' ? window(s.then.days) : ''}).`
}

/** "Matching the team is about 1.3 more sales a month (about $21,000), if the rest stays the same." */
export function gainLine(s: CoachStep, w: CoachWords): string | null {
  if (s.gain.count < 0.1) return null
  const what = s.gain.of === 'sales' ? (one(s.gain.count) === '1' ? 'more sale' : 'more sales') : `more ${low(s.gain.of === 'sets' ? w.sets : w.sits)}`
  return `${s.against === 'team' ? 'Matching the team' : 'Getting back to that'} is about ${one(s.gain.count)} ${what} a month${s.gain.dollars === null ? '' : ` (${about(s.gain.dollars)})`}, if the rest stays the same.`
}

/** Said in place of a step. */
export function noStepLine(f: Pick<CoachForecast, 'step' | 'thin' | 'words' | 'empty' | 'kind'>): string | null {
  if (f.step) return null
  if (f.empty) return 'Nothing recorded in the last year, so there is nothing to coach from yet.'
  if (f.thin.length) {
    const t = f.thin[f.thin.length - 1]
    return `Too early to pick a step: ${t.sample.toLocaleString('en-US')} ${STAGE_BEFORE[t.key](f.words)} so far, and a rate takes ${t.key === 'doorToSet' ? 100 : MIN_RATE_SAMPLE}. Coach the amount of work first.`
  }
  return 'No step is clearly behind. Keep the pace up.'
}

/** "Goal: $40,000 this month. $12,500 to go." Their Sisu goal first; without one, what their income goal works out to. */
export function goalLine(f: Pick<CoachForecast, 'goal' | 'kind' | 'words' | 'sold' | 'month'>, income: { sales: number; sets: number | null } | null): string | null {
  const line = (goal: string, short: number, togo: string, from: string) => `Goal: ${goal} this month, ${from}. ${short <= 0 ? 'Reached.' : `${togo} to go.`}`
  const n = (v: number) => v.toLocaleString('en-US')
  if (f.goal?.dollars && f.sold) { const short = f.goal.dollars - f.sold.soFar; return line(usd(f.goal.dollars), short, usd(short), 'from Sisu') }
  const { counts } = f.month
  if (f.goal?.sales) return line(plural(f.goal.sales, 'sale'), f.goal.sales - counts.sales, n(f.goal.sales - counts.sales), 'from Sisu')
  if (!income) return null
  const [goal, done, what] = f.kind === 'closer' ? [income.sales, counts.sales, income.sales === 1 ? 'sale' : 'sales'] : [income.sets, counts.sets, low(f.words.sets)]
  return goal ? line(`${n(goal)} ${what}`, goal - done, n(goal - done), 'from the income goal below') : null
}

export const paceHint = (n: number, days: number): string => (n >= 5 && days >= MIN_PAST_DAYS ? `About ${one((n / days) * 30)} a month lately` : `${n} in ${plural(days, 'day')}`)

/** Sold so far, the likely finish when it is earned, else why there is none. */
export function soldLine(sold: NonNullable<CoachForecast['sold']>, month: { daysLeft: number }): string {
  const left = month.daysLeft === 0 ? 'on the last day' : `with ${plural(month.daysLeft, 'day')} left`
  const at = `Sold ${usd(sold.soFar)} so far this month, ${left}.`
  if (sold.likely !== null) return `${at} Likely finish: about ${about(sold.likely)}.`
  const why = {
    few_sales: 'No likely finish yet: it takes at least 5 signed sales to go by.',
    short_history: 'No likely finish yet: it takes about two months of sales to go by.',
    too_far: 'No likely finish yet: the sales history is too short for the days left.',
    untested: 'No likely finish yet: too few past months to test it on.',
    no_better: 'No likely finish: with this many days left, a guess has been no better than what is already sold.',
  }
  return `${at} ${sold.why ? why[sold.why] : ''}`.trim()
}
export const soldTested = (sold: NonNullable<CoachForecast['sold']>): string | null => (sold.likely === null || !sold.tested ? null : `Range ${about(Math.max(sold.soFar, sold.low ?? sold.soFar))} to ${about(sold.high ?? sold.likely)}. On the last ${sold.tested.months} full months it was off by about ${about(sold.tested.averageMiss)}.`)
