/** Reports -> Forecast: every sentence the page says, from the numbers it was given. Pure, so the words are tested with the maths. */
import type { ForecastPage, Goal, PeriodView } from '@/lib/forecast-page'
import type { ForecastRow, ForecastShape } from '@/lib/forecast-rows'
import type { Lever, PlanStage, StageKey } from '@/lib/forecast-plan'
import type { LearnedStep, LearnedStepKey } from '@/lib/goals-forecast'
import type { ExportSheet } from '@/lib/xlsx-export'

/** What the route sends: the page with each deal row's list as a count. */
export type DealRow = Omit<ForecastRow, 'ids'> & { count: number }
export type ForecastData = Omit<ForecastPage, 'deals'> & { deals: { live: DealRow[]; quiet: DealRow[] } }

export const usd = (v: number) => Math.round(v).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
/** A guess is never shown to the dollar: hundreds under $20,000, else thousands. An exact figure stays exact. */
const roundGuess = (v: number) => (Math.abs(v) < 20_000 ? Math.round(v / 100) * 100 : Math.round(v / 1000) * 1000)
export const about = (v: number) => usd(roundGuess(v))
export const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const perDay = (v: number) => (v >= 10 ? Math.round(v).toLocaleString('en-US') : v.toFixed(1))

/** The likely finish as every part of the page shows it (sentence, tile, gap): rounded, and never below what is already sold. */
export function shownFinish(p: Pick<PeriodView, 'likely' | 'soFar'>): number | null {
  if (p.likely === null) return null
  if (Math.abs(p.likely - p.soFar) < 100) return p.soFar
  const rounded = roundGuess(p.likely)
  return p.likely > p.soFar ? Math.max(p.soFar, rounded) : rounded
}
/** "$45,645 to $72,000": an end that is just what is sold is exact. */
export const rangeText = (p: { low: number; high: number; soFar: number }) => `${Math.abs(p.low - p.soFar) < 100 ? usd(p.soFar) : about(p.low)} to ${about(p.high)}`

const daysLeftWords = (n: number) => (n === 0 ? 'on the last day' : `with ${plural(n, 'day')} left`)

/** "You're at $45,645 with 3 days left. Likely finish: about $46,000. $14,000 short of $60,000." */
export function headline(p: PeriodView, goal: number | null): string {
  const out = [`You're at ${usd(p.soFar)} ${daysLeftWords(p.daysLeft)}.`]
  const finish = shownFinish(p)
  if (finish !== null) out.push(finish === p.soFar ? `Likely finish: about the same, ${usd(p.soFar)}.` : `Likely finish: about ${usd(finish)}.`)
  if (goal !== null) {
    const gap = goal - (finish ?? p.soFar)
    if (finish === null) out.push(gap > 0 ? `${usd(gap)} to go to reach ${usd(goal)}.` : `That is past the ${usd(goal)} goal.`)
    else out.push(gap === 0 ? `Right at the ${usd(goal)} goal.` : gap > 0 ? `${usd(gap)} short of ${usd(goal)}.` : `${usd(-gap)} over ${usd(goal)}.`)
  }
  return out.join(' ')
}

export function whyNoGuess(p: PeriodView): string | null {
  if (p.why === 'few_sales') return 'Not enough sales yet to say where this will finish. It needs at least 5 signed sales to go by.'
  if (p.why === 'short_history') return 'Not enough history yet to say where this will finish. It needs about two months of sales to go by.'
  if (p.why === 'too_far') return `${p.label} has more days left than your sales history can speak for, so there is no guess here. Look at the month or the quarter.`
  return null
}

export function goalSource(goal: Goal, period: 'month' | 'quarter' | 'year'): string {
  if (!goal) return 'None set'
  if (goal.from === 'added_up') return `Its months' goals added up`
  return goal.from === 'month' ? 'Set for this month' : period === 'month' ? 'Your standing monthly goal' : `Your saved ${period} goal`
}

/** The last three full months against the three before. */
export function trendLine(months: ForecastPage['months']): string | null {
  const full = months.slice(0, -1)
  if (full.length < 6) return null
  const avg = (r: typeof full) => r.reduce((t, m) => t + m.sold, 0) / r.length
  const now = avg(full.slice(-3))
  const before = avg(full.slice(-6, -3))
  if (before <= 0) return null
  const change = (now - before) / before
  const head = `The last three full months averaged ${about(now)}`
  return Math.abs(change) < 0.1 ? `${head}, about the same as the three before (${about(before)}).` : `${head}, ${change > 0 ? 'up' : 'down'} from ${about(before)} the three before.`
}

export const STEP_LABEL: Record<LearnedStepKey, string> = {
  doorToSet: 'Doors that set an inspection',
  setToSit: 'Set inspections that happen',
  sitToSale: 'Inspections that sign',
  quoteToSale: 'Quotes that get approved',
}
const STEP_OF: Record<LearnedStepKey, [string, string]> = { doorToSet: ['door', 'doors'], setToSit: ['inspection set', 'inspections set'], sitToSale: ['inspection', 'inspections'], quoteToSale: ['quote', 'quotes'] }
export const STAGE_LABEL: Record<StageKey, string> = { sales: 'Sales', sits: 'Inspections done', sets: 'Inspections set', doors: 'Doors knocked', quotes: 'Quotes sent' } // roofing-ok: doors show only for a company that knocks them (shape 'field')
export const MOVE_WORD = { up: 'Rising', down: 'Falling', same: 'About the same' } as const

/** "12 of 63 inspections, last 180 days". */
export function stepBasis(s: LearnedStep): string {
  const [one, many] = STEP_OF[s.key]
  if (s.rate === null) return s.sample === 0 ? 'Nothing to go by yet' : `Only ${plural(s.sample, one, many)} so far, too few to say`
  return `${plural(s.sample, one, many)}, ${s.days ? `last ${s.days} days` : 'all so far'}`
}

const tense = (days: number) => (days === 0 ? 'same day' : plural(days, 'day'))
export const signDaysText = tense

/** What a stage of the plan asks for, beside what is really being done. */
export function stageLine(s: PlanStage, now: number | undefined): { need: string; each: string; pace: string | null } {
  return {
    need: s.total === null ? '–' : s.total.toLocaleString('en-US'),
    each: s.perDay === null ? '–' : perDay(s.perDay),
    pace: now === undefined ? null : perDay(now),
  }
}

/** The reach of a goal inside the days left, from what stretches this long have brought before. */
export type Reach = 'met' | 'likely' | 'possible' | 'long_shot' | 'out_of_reach' | 'unknown'
export function reach(p: PeriodView, goal: number): Reach {
  if (p.soFar >= goal) return 'met'
  if (p.likely === null || p.high === null) return p.bestStretch !== null && goal - p.soFar > p.bestStretch ? 'out_of_reach' : 'unknown'
  if (p.likely >= goal) return 'likely'
  if (p.high >= goal) return 'possible'
  return p.bestStretch !== null && goal - p.soFar <= p.bestStretch ? 'long_shot' : 'out_of_reach'
}

export function reachLine(p: PeriodView, goal: number, averageSale: number | null, signDays: number | null): string {
  const need = goal - p.soFar
  const r = reach(p, goal)
  if (r === 'met') return `${p.label} has already reached ${usd(goal)}.`
  if (r === 'likely') return `${p.label} is on track for ${usd(goal)} at the pace of the last ${p.paceDays} days.`
  const time = p.daysLeft === 0 ? 'today' : `in ${plural(p.daysLeft, 'day')}`
  const size = averageSale ? ` That is about ${plural(Math.max(1, Math.ceil(need / averageSale - 1e-9)), 'average sale')}.` : ''
  const head = r === 'out_of_reach' ? `${p.label} is out of reach: ${usd(need)} ${time} is more than you have ever sold in that many days.`
    : r === 'long_shot' ? `${p.label} is a long shot: it needs ${usd(need)} ${time}, and fewer than 1 in 10 stretches that long brought that much.`
    : `${p.label} needs ${usd(need)} more ${time}.${size}`
  const late = signDays !== null && signDays > p.daysLeft ? ` An inspection takes about ${plural(signDays, 'day')} to sign, so it has to come from deals already open.` : ''
  return head + late
}

/** One change, said as a sentence. */
export function leverLine(l: Lever): string {
  const gain = l.key === 'averageSale' ? `about ${about(l.dollars)} more a month` : `about ${l.sales < 0.95 ? l.sales.toFixed(1) : l.sales.toFixed(1).replace(/\.0$/, '')} more ${l.sales >= 0.95 && l.sales < 1.05 ? 'sale' : 'sales'} a month (${about(l.dollars)})`
  const was = l.label
  if (l.key === 'doors') return `Knock ${perDay(l.to)} doors a working day, like ${was}, instead of ${perDay(l.from)}: ${gain}.`
  if (l.key === 'quotes') return `Send ${perDay(l.to)} quotes a working day, like ${was}, instead of ${perDay(l.from)}: ${gain}.`
  if (l.key === 'averageSale') return `Bring the average sale back to ${usd(l.to)}, like ${was}, from ${usd(l.from)}: ${gain}.`
  const what = { doorToSet: 'Set an inspection at', setToSit: 'Get to', sitToSale: 'Sign', quoteToSale: 'Win' }[l.key]
  const of = { doorToSet: 'of doors', setToSit: 'of the inspections set', sitToSale: 'of inspections', quoteToSale: 'of quotes' }[l.key]
  return `${what} ${pct(l.to)} ${of}, like ${was}, instead of ${pct(l.from)}: ${gain}.`
}

/** Where the top change alone would leave a month, by the same line the plan works back along. `brings` = that month's dollars. */
export function leverVerdict(l: Lever, brings: number | null, goal: number | null): string {
  if (brings === null || goal === null) return ''
  const start = l.key === 'quotes' || l.key === 'quoteToSale' ? 'quotes' : 'doors'
  return brings >= goal ? ` From ${start} alone that makes about ${about(brings)} a month, enough for ${usd(goal)}.` : ` From ${start} alone that makes about ${about(brings)} a month, still short of ${usd(goal)}.`
}

export function lookBackLine(list: ForecastPage['lookBack']): string | null {
  if (list.length === 0) return null
  const parts = list.map((l) => `from the ${l.day}th it missed by ${about(l.averageMiss)} on average, and the finish landed inside the range ${l.insideRange} of ${l.months} times`)
  return `Tested on your own past months: ${parts.join('; ')}.`
}

export function dealWorth(r: DealRow): string {
  if (r.worth === null || r.chance === null) return 'Too few past deals like these to put a number on'
  if (r.chance === 0) return `None of the ${plural(r.like, 'deal')} open this long signed later`
  return `Deals open this long have signed ${pct(r.chance)} of the time (${plural(r.like, 'deal')} to go by)`
}

export const shapeStart = (shape: ForecastShape): StageKey => (shape === 'field' ? 'doors' : 'quotes')

/** The Export file: the months as the table, and the rest of what is on screen as lines under it. */
export function forecastSheet(d: ForecastData, p: PeriodView, goal: number | null, plan: { title: string; stages: PlanStage[] } | null, company: string): ExportSheet {
  const field = d.shape === 'field'
  return {
    file: `forecast-${p.label}`, title: `${p.label} forecast`, company, dates: p.label,
    columns: [{ label: 'Month' }, { label: 'Sold', type: 'money' }, { label: 'Sales', type: 'number' }, ...(field ? [{ label: STAGE_LABEL.doors, type: 'number' }, { label: STAGE_LABEL.sets, type: 'number' }, { label: STAGE_LABEL.sits, type: 'number' }] : [{ label: STAGE_LABEL.quotes, type: 'number' }])],
    rows: d.months.map((m) => [m.month, m.sold, m.sales, ...(field ? [m.doors, m.sets, m.sits] : [m.quotes])]),
    notes: [
      headline(p, goal),
      p.low !== null && p.high !== null && p.low !== p.high ? `Likely range: ${rangeText({ low: p.low, high: p.high, soFar: p.soFar })}.` : whyNoGuess(p),
      ...d.steps.map((s) => `${STEP_LABEL[s.key]}: ${s.rate === null ? 'not enough yet' : pct(s.rate)} (${stepBasis(s)}).${s.before ? ` Before that: ${pct(s.before.rate)} (${s.before.sample.toLocaleString('en-US')}).` : ''}`),
      d.averageSale.value === null ? null : `Average sale: ${usd(d.averageSale.value)} (${plural(d.averageSale.sales, 'sale')}).`,
      plan ? `${plan.title}: ${plan.stages.map((s) => `${STAGE_LABEL[s.stage]} ${stageLine(s, undefined).need} (${stageLine(s, undefined).each} a working day)`).join(', ')}.` : null,
      ...d.deals.live.map((r) => `Open deals, ${r.key}: ${r.count}${r.worth === null ? '' : `, worth about ${about(r.worth)}`}.`),
      d.deals.quiet.length ? `Gone quiet and not counted: ${plural(d.deals.quiet.reduce((t, r) => t + r.count, 0), 'deal')}.` : null,
    ],
  }
}
