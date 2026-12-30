/**
 * Team Coaching, one person: what their goal takes, worked back with their own rates. Pure and client-safe, so it follows the goal form as
 * it is typed. The chain is `workBack` (Reports -> Forecast's own); this file picks the goal, the month and the one gap, and says it.
 */
import type { CoachForecast, CoachRow, CoachWords } from '@/lib/coaching-step'
import { planNextMonth, workBack, type Rates, type StageKey } from '@/lib/forecast-plan'
import { pct, plural, reachOf, usd } from '@/lib/forecast-words'

/** What the goal form holds. The two rates are percents, typed over the person's own. */
export type CoachingGoals = {
  annual_income_goal: number | null
  avg_deal_value: number | null
  close_rate_override: number | null
  stick_rate_override: number | null
  commission_rate_override: number | null
}

const n = (v: number) => v.toLocaleString('en-US')
const low = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
/** Rounded up, but 5.000000001 (how a computer divides $42,600 by $710 a sale) is 5, not 6. The same allowance as workBack. */
const upTo = (v: number) => Math.ceil(v - 1e-9)
const one = (v: number) => (v < 9.95 ? v.toFixed(1).replace(/\.0$/, '') : n(Math.round(v)))

/** The income goal as sales a month, at the pay plan's rate (else the typed one). null = not enough typed to say. */
export function incomeSales(g: CoachingGoals, commissionRate: number | null): { sales: number; perSale: number; income: number } | null {
  const perSale = (g.avg_deal_value ?? 0) * ((commissionRate ?? g.commission_rate_override ?? 0) / 100)
  return g.annual_income_goal && g.annual_income_goal > 0 && perSale > 0 ? { sales: upTo(g.annual_income_goal / perSale / 12), perSale: Math.round(perSale), income: g.annual_income_goal } : null
}

type Rate = { value: number; typed: boolean; own: number | null; /** Sales with no sit saved, counted in. */ noSit: number }
/** A rate they typed is used as typed and said to be; left blank, their own, from records matched one by one. */
function rateOf(f: CoachForecast, key: 'setToSit' | 'sitToSale' | 'quoteToSale', typed: number | null): Rate | null {
  const own = f.rates[key]
  // For planning only: a sale with no sit saved needed a visit too. Left out, the plan would ask for more sits than sales have really taken.
  const noSit = key === 'sitToSale' && own?.rate != null ? f.salesNoSit : 0
  const mine = own?.rate == null ? null : (own.rate * own.sample + noSit) / (own.sample + noSit)
  if (typed && typed > 0) return { value: Math.min(100, typed) / 100, typed: true, own: mine, noSit: 0 }
  return mine ? { value: mine, typed: false, own: mine, noSit } : null
}

export type GoalPlan = {
  row: CoachRow
  state: 'met' | 'on_track' | 'enough_pace' | 'short' | 'no_rate'
  /** The box's title, when the goal names what to work on. */
  title: string | null
  /** At most two short paragraphs. The person it is about reads them. */
  lines: string[]
  /** The step the box should show in place of the plan: fixing it closes at least half of what is missing. */
  useStep: boolean
}

/** "6 or 7", or "7" when it is all but whole. */
function roughly(v: number): string {
  const near = Math.round(v)
  return Math.abs(v - near) < 0.15 ? n(near) : `${n(Math.floor(v))} or ${n(Math.floor(v) + 1)}`
}

/** null = no goal: the card compares with the past, as it always did. */
export function goalPlan(f: CoachForecast, g: CoachingGoals, commissionRate: number | null, self: boolean): GoalPlan | null {
  const income = incomeSales(g, commissionRate)
  const setter = f.kind === 'setter'
  const byQuote = f.shape === 'quotes' && !setter
  const { counts } = f.month
  const your = self ? 'your' : 'their'
  const Your = self ? 'Your' : 'Their'
  const w: CoachWords = f.words

  // ── The goal: Sisu's first, else what the income goal works out to. A goal in dollars is judged in dollars. ──
  const dollars = f.goal?.dollars && f.sold ? f.goal.dollars : null
  // A dollar goal beside a sales goal: whichever takes more sales, so a plan never falls short of the dollars it is judged by.
  const forDollars = dollars && g.avg_deal_value ? upTo(dollars / g.avg_deal_value) : null
  const sales = f.goal?.sales ? Math.max(f.goal.sales, forDollars ?? 0) : dollars ? forDollars : income?.sales ?? null
  if (sales === null && !dollars) return null
  const close = rateOf(f, byQuote ? 'quoteToSale' : 'sitToSale', g.close_rate_override)
  const show = byQuote ? null : rateOf(f, 'setToSit', g.stick_rate_override)
  const rates: Rates = byQuote ? { quoteToSale: close?.value } : { sitToSale: close?.value, setToSit: show?.value }
  const stage = (from: number, at: Rates, workdays: number, key: StageKey) => workBack({ shape: byQuote ? 'quotes' : 'field', dollars: from, averageSale: 1, rates: at, workdays }).find((s) => s.stage === key)?.total ?? null
  const count = setter ? (sales === null ? null : stage(sales, rates, 0, 'sets')) : sales
  const done = setter ? counts.sets : counts.sales
  const unit = (v: number) => (setter ? `${n(v)} ${low(w.sets)}` : plural(v, 'sale'))
  const goal = dollars ? usd(dollars) : count === null ? plural(sales!, 'sale') : unit(count)
  const from = f.goal ? 'from Sisu' : `from the ${usd(income!.income)} income goal below, at ${usd(income!.perSale)} a sale`
  const togo = dollars ? dollars - f.sold!.soFar : (count ?? 0) - done
  const row: CoachRow = { value: goal, note: count === null && !dollars ? from.replace(/^f/, 'F') : `${togo <= 0 ? 'Reached' : `${dollars ? usd(togo) : n(togo)} to go`}, ${from}` }
  const plan = (state: GoalPlan['state'], lines: string[], title: string | null = null, useStep = false): GoalPlan => ({ row, state, title, lines, useStep })

  // ── Where this month stands, by the Forecast's own rule, in what the goal is in. ──
  const judged = dollars !== null || count !== null
  const at = dollars ? { soFar: f.sold!.soFar, finish: f.sold!.likely, high: f.sold!.high, bestStretch: f.sold!.bestStretch } : { soFar: done, finish: f.outlook.likely, high: f.outlook.high, bestStretch: f.outlook.bestStretch }
  // Never "On track" beside a likely finish that says "No guess".
  const state = !judged ? 'unknown' : reachOf(f.sold && f.sold.likely === null ? { ...at, finish: null, high: null } : at, dollars ?? count!)
  if (state === 'met') return plan('met', [`Goal reached: ${dollars ? usd(f.sold!.soFar) : unit(done)} this month.`])
  if (state === 'likely') return plan('on_track', [`On track for ${goal} this month.`])

  /** 20 or more on record and not one: a known 0%, never "too few". */
  const noRate = (what: string, records: number, of: string, none: string) => plan('no_rate', [records >= 20 ? `None of ${n(records)} ${of} has ${none} yet. Type a rate below to plan with.` : `Too few ${of} yet to know ${your} own ${what} (${n(records)} of the 20 it takes). Type one below to see what ${count === null ? plural(sales!, 'sale') : unit(count)} a month takes.`])
  if (sales === null) return plan('no_rate', ['Type an average deal value below to see how many sales that goal takes.'])
  if (!close) return byQuote ? noRate('approval rate', f.rates.quoteToSale?.sample ?? 0, 'quotes', 'been approved') : noRate('close rate', f.rates.sitToSale?.sample ?? 0, low(w.sits), 'signed')
  if (count === null) return noRate('sit rate', f.rates.setToSit?.sample ?? 0, low(w.sets), 'happened')

  // ── The rest of this month, or next month when this one is past helping. ──
  const next = planNextMonth(f.month.workdays, state)
  const days = next ? f.next.workdays : f.month.workdays
  const need = next ? count : dollars ? Math.max(1, upTo(togo / (g.avg_deal_value || dollars / sales))) : count - done
  const name = (next ? f.next.label : f.month.label).split(' ')[0]
  const recent = (v: number) => (v / f.lately.days) * 7
  const weekly = (v: number) => (days > 0 ? (v / days) * 5 : v)
  const monthly = (v: number) => (v / f.lately.days) * 30

  const key = setter ? 'sets' as const : byQuote ? 'quotes' as const : 'sits' as const
  const what = byQuote ? 'quotes sent' : low(w[key === 'sets' ? 'sets' : 'sits'])
  const total = setter ? need : stage(need, rates, days, key)!
  const lately = byQuote ? f.lately.quotes : f.lately.counts[key === 'sets' ? 'sets' : 'sits']
  const rateName = byQuote ? 'approval rate' : 'close rate'
  const visit = low(w.visits).replace(/s$/, '')
  const rateSaid = close.typed ? `the ${pct(close.value)} ${rateName} typed below${close.own === null ? '' : ` (${your} own is about ${pct(close.own)})`}`
    : `${your} ${pct(close.value)} ${rateName}${close.noSit ? `, counting ${plural(close.noSit, 'sale')} with no ${visit} saved` : ''}`
  const typedForSets = setter ? [close.typed ? `${pct(close.value)} close rate` : null, show?.typed ? `${pct(show.value)} sit rate` : null].filter(Boolean).join(' and ') : ''
  const start = `${name}: ${next ? unit(count) : `${n(need)} more ${setter ? low(w.sets) : need === 1 ? 'sale' : 'sales'}`}`
  const booked = key === 'sits' ? stage(need, rates, days, 'sets') : null
  const uses = `That uses ${rateSaid}${booked !== null && show?.typed ? `, and the ${pct(show.value)} sit rate typed below` : ''}.`
  const aWeek = one(weekly(total))
  const now = `Lately: ${one(recent(lately))}${setter ? ' a week' : ''}.`
  const takes = setter ? `${start}, about ${one(weekly(total))} a week${typedForSets ? `, from the ${typedForSets} typed below` : ''}.` : `${start} takes about ${n(total)} ${what} (${aWeek} a week)${booked === null ? '' : `, from about ${n(booked)} booked ${low(w.visits)}`}.`
  if (recent(lately) >= weekly(total)) return plan('enough_pace', [`${takes} ${now}${setter ? '' : ` ${uses}`} ${Your} pace is enough.`])

  // ── The one gap. A rate that is clearly behind comes first only when fixing it closes at least half of what is really missing. ──
  const missing = { sales: count - monthly(f.lately.counts.sales), sets: count - monthly(f.lately.counts.sets), sits: setter ? (count - monthly(f.lately.counts.sets)) * (show?.value ?? 1) : (stage(count, rates, 0, 'sits') ?? count) - monthly(f.lately.counts.sits) }
  const short = f.step ? missing[f.step.gain.of] : 0
  if (f.step && short > 0 && f.step.gain.count >= short / 2) return plan('short', [`That is the biggest gap to the goal of ${goal}${dollars ? '' : ' a month'}.`], null, true)

  // ── First what they have done: a goal past their best month starts from that month. ──
  const whole = setter ? count : stage(count, rates, 0, key)!
  const best = f.best[key]
  const farPast = best ? whole >= best.count * 1.5 : false
  const lead = best && (farPast || monthly(lately) === 0 || whole / monthly(lately) >= 4)
    ? `${Your} best month was ${n(best.count)} ${what} (${best.label}). ${whole <= best.count ? `${self ? 'You have' : 'They have'} done this before.` : `${setter ? '' : `At that pace ${self ? 'you' : 'they'} would sell about ${roughly(best.count * close.value)}. `}Start there, or change the goal.`}`
    : null

  // ── Then what the goal takes, and where the gap is. ──
  let gap: string
  if (setter) {
    // workBack's last link alone: sets back to doors.
    const knock = f.rates.doorToSet?.rate ? stage(need, { sitToSale: 1, setToSit: 1, doorToSet: f.rates.doorToSet.rate }, days, 'doors') : null
    gap = knock === null ? now : `That means about ${n(knock < 1000 ? knock : Math.round(knock / 100) * 100)} doors, about ${n(Math.round(weekly(knock)))} a week. Lately: ${one(recent(lately))} ${low(w.sets)} and ${n(Math.round(recent(f.lately.doors)))} doors a week.`
  } else if (byQuote) gap = `${now} ${uses} The gap is mostly quotes sent.`
  else gap = `${now} ${uses} The gap is mostly bookings: ${your} own doors, setters and referrals.` // roofing-ok: only for a company that knocks doors (shape 'field')
  return plan('short', [...(lead ? [lead] : []), `${takes} ${gap}`], setter ? w.sets : byQuote ? 'Quotes sent' : `Booked ${low(w.visits)}`)
}

/** "2 of these sales had no inspection result saved." Only when the boxes look wrong: more sales than sits this month. */
export function salesWithoutSitLine(f: Pick<CoachForecast, 'month' | 'words' | 'shape' | 'oddSales'>): string | null {
  const { noResult, earlier } = f.oddSales
  if (f.shape === 'quotes' || f.month.counts.sales <= f.month.counts.sits || noResult + earlier === 0) return null
  const visit = low(f.words.visits).replace(/s$/, '')
  return `${[noResult ? `${plural(noResult, 'sale')} had no ${visit} result saved` : null, earlier ? `${noResult ? n(earlier) : plural(earlier, 'sale')} came from ${/^[aeiou]/.test(visit) ? 'an' : 'a'} ${visit} in an earlier month` : null].filter(Boolean).join('; ')}.`
}
