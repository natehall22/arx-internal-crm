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
  working_days_per_week: number
  working_weeks_per_year: number
  close_rate_override: number | null
  stick_rate_override: number | null
  commission_rate_override: number | null
}

const n = (v: number) => v.toLocaleString('en-US')
const low = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const one = (v: number) => (v < 9.95 ? v.toFixed(1).replace(/\.0$/, '') : n(Math.round(v)))

/** The income goal as sales a month, at the pay plan's rate (else the typed one). null = not enough typed to say. */
export function incomeSales(g: CoachingGoals, commissionRate: number | null): { sales: number; perSale: number; income: number } | null {
  const perSale = (g.avg_deal_value ?? 0) * ((commissionRate ?? g.commission_rate_override ?? 0) / 100)
  return g.annual_income_goal && g.annual_income_goal > 0 && perSale > 0 ? { sales: Math.ceil(g.annual_income_goal / perSale / 12), perSale: Math.round(perSale), income: g.annual_income_goal } : null
}

type Rate = { value: number; typed: boolean; own: number | null }
/** A rate they typed is used as typed and said to be; left blank, their own, from records matched one by one. */
function rateOf(f: CoachForecast, key: 'setToSit' | 'sitToSale' | 'quoteToSale', typed: number | null): Rate | null {
  const own = f.rates[key]?.rate ?? null
  const value = typed && typed > 0 ? Math.min(100, typed) / 100 : own
  return value ? { value, typed: !!typed && typed > 0, own } : null
}

export type GoalPlan = {
  /** The goal as counted: a closer's sales, a setter's sets. null = the goal cannot be turned into sets without a close and sit rate. */
  count: number | null
  row: CoachRow
  state: 'met' | 'on_track' | 'enough_pace' | 'short' | 'no_rate'
  /** The box's title, when the goal names what to work on. */
  title: string | null
  lines: string[]
  /** The step the box should show in place of the plan: fixing it closes at least half of what is missing. */
  useStep: boolean
}

/** null = no goal: the card compares with the past, as it always did. */
export function goalPlan(f: CoachForecast, g: CoachingGoals, commissionRate: number | null, self: boolean): GoalPlan | null {
  const income = incomeSales(g, commissionRate)
  const setter = f.kind === 'setter'
  const byQuote = f.shape === 'quotes' && !setter
  const { counts } = f.month
  const [your, you] = self ? ['your', 'You'] : ['their', 'They']
  const w: CoachWords = f.words

  // ── The goal: Sisu's first, else what the income goal works out to. ──
  const sisuDollars = f.goal?.dollars && f.sold ? f.goal.dollars : null
  const sales = f.goal?.sales ?? (sisuDollars && g.avg_deal_value ? Math.ceil(sisuDollars / g.avg_deal_value) : null) ?? (sisuDollars ? null : income?.sales ?? null)
  if (sales === null && !sisuDollars) return null
  const close = byQuote ? rateOf(f, 'quoteToSale', null) : rateOf(f, 'sitToSale', g.close_rate_override)
  const show = byQuote ? null : rateOf(f, 'setToSit', g.stick_rate_override)
  const rates: Rates = byQuote ? { quoteToSale: close?.value } : { sitToSale: close?.value, setToSit: show?.value }
  const stage = (from: number, at: Rates, workdays: number, key: StageKey) => workBack({ shape: byQuote ? 'quotes' : 'field', dollars: from, averageSale: 1, rates: at, workdays }).find((s) => s.stage === key)?.total ?? null
  const count = setter ? (sales === null ? null : stage(sales, rates, 0, 'sets')) : sales
  const done = setter ? counts.sets : counts.sales
  const unit = (v: number) => (setter ? `${n(v)} ${low(w.sets)}` : plural(v, 'sale'))
  const from = f.goal ? 'from Sisu' : `from the ${usd(income!.income)} income goal below, at ${usd(income!.perSale)} a sale`
  const togo = sisuDollars ? sisuDollars - f.sold!.soFar : (count ?? 0) - done
  const row: CoachRow = { value: sisuDollars ? usd(sisuDollars) : count === null ? plural(sales!, 'sale') : unit(count), note: count === null && !sisuDollars ? from.replace(/^f/, 'F') : `${togo <= 0 ? 'Reached' : `${sisuDollars ? usd(togo) : n(togo)} to go`}, ${from}` }
  const plan = (state: GoalPlan['state'], lines: string[], title: string | null = null, useStep = false): GoalPlan => ({ count, row, state, title, lines, useStep })

  const noRate = (what: string, records: number, of: string) => plan('no_rate', [`Too few ${of} yet to know ${your} own ${what} (${n(records)} of the 20 it takes).${byQuote ? '' : ` Type one below to see what ${count === null ? plural(sales!, 'sale') : unit(count)} a month takes.`}`])
  if (count === null) {
    if (sales === null) return plan('no_rate', ['Type an average deal value below to see how many sales that goal takes.'])
    return close ? noRate('sit rate', f.rates.setToSit?.sample ?? 0, low(w.sets)) : noRate('close rate', f.rates.sitToSale?.sample ?? 0, low(w.sits))
  }

  // ── Where this month stands, by the Forecast's own rule, on counts. ──
  const state = togo <= 0 ? 'met' : reachOf({ soFar: done, finish: f.outlook.likely, high: f.outlook.high, bestStretch: f.outlook.bestStretch }, count)
  if (state === 'met') return plan('met', [`Goal reached: ${sisuDollars ? usd(f.sold!.soFar) : unit(done)} this month.`])
  if (state === 'likely' && !sisuDollars) return plan('on_track', [`On track for ${unit(count)} this month.`])

  // ── The rest of this month, or next month when this one is past helping. ──
  const next = planNextMonth(f.month.workdays, state)
  const days = next ? f.next.workdays : f.month.workdays
  const need = next ? count : count - done
  const name = (next ? f.next.label : f.month.label).split(' ')[0]
  const recent = (v: number) => (v / f.lately.days) * 7
  const weekly = (v: number) => (days > 0 ? (v / days) * 5 : v)
  const start = `${name}: ${next ? unit(count) : `${n(need)} more ${setter ? low(w.sets) : need === 1 ? 'sale' : 'sales'}`}`

  if (!close && !setter) return byQuote ? noRate('approval rate', f.rates.quoteToSale?.sample ?? 0, 'quotes') : noRate('close rate', f.rates.sitToSale?.sample ?? 0, low(w.sits))
  const key = setter ? 'sets' as const : byQuote ? 'quotes' as const : 'sits' as const
  const what = byQuote ? 'quotes sent' : low(w[setter ? 'sets' : 'sits'])
  const total = setter ? need : stage(need, rates, days, key)!
  const lately = byQuote ? f.lately.quotes : f.lately.counts[setter ? 'sets' : 'sits']
  const rateSaid = !close || setter ? '' : ` at ${close.typed ? `the ${pct(close.value)} close rate typed below${close.own === null ? '' : ` (${your} own is ${pct(close.own)})`}` : `${your} ${pct(close.value)} ${byQuote ? 'approval rate' : 'close rate'}`}`
  const pace = `about ${one(weekly(total))} a week. Lately: ${one(recent(lately))} a week.`
  const takes = setter ? `${start}, ${pace}` : `${start} takes about ${n(total)} ${what}${rateSaid}, ${pace}`
  if (recent(lately) >= weekly(total)) return plan('enough_pace', [takes, `${self ? 'Your' : 'Their'} pace lately is enough.`])

  // ── The one gap. A rate that is clearly behind comes first only when fixing it closes at least half of what is missing. ──
  const monthly = (v: number) => (v / f.lately.days) * 30
  const missing = { sales: count - monthly(f.lately.counts.sales), sets: count - monthly(f.lately.counts.sets), sits: setter ? (count - monthly(f.lately.counts.sets)) * (show?.value ?? 1) : (stage(count, rates, 0, 'sits') ?? count) - monthly(f.lately.counts.sits) }
  if (f.step && f.step.gain.count >= missing[f.step.gain.of] / 2) return plan('short', [`That is the biggest gap to the goal of ${unit(count)} a month.`], null, true)

  const lines = [takes]
  if (setter) {
    // workBack's last link alone: sets back to doors.
    const knock = f.rates.doorToSet?.rate ? stage(need, { sitToSale: 1, setToSit: 1, doorToSet: f.rates.doorToSet.rate }, days, 'doors') : null
    if (knock !== null) lines.push(`That is about ${n(knock < 1000 ? knock : Math.round(knock / 100) * 100)} doors, about ${n(Math.round(weekly(knock)))} a week. Lately: ${n(Math.round(recent(f.lately.doors)))} a week.`)
  } else if (byQuote) lines.push(`The gap is quotes sent${f.compared.length ? ', not approvals' : ''}.`)
  else {
    const booked = stage(need, rates, days, 'sets')
    const closingFine = f.compared.length > 0 && f.step?.key !== 'sitToSale'
    lines.push(`${booked === null ? 'The' : `That is about ${n(booked)} booked ${low(w.visits)}. The`} gap is bookings${closingFine ? ', not closing' : ''}: they come from ${your} own doors, setters and referrals.`) // roofing-ok: only for a company that knocks doors (shape 'field')
  }

  // ── Far beyond anything done before: said, so the goal or the plan can change. ──
  const whole = setter ? count : stage(count, rates, 0, key)!
  const best = f.best[key]
  const times = monthly(lately) > 0 ? whole / monthly(lately) : null
  if ((best && whole >= best.count * 1.5) || times === null || times >= 4) {
    const facts = [times === null ? null : times >= 2 ? `about ${one(Math.round(times))} times ${your} pace lately` : null, best ? `${times !== null && times >= 2 ? 'and ' : ''}${your} best month in the last year was ${n(best.count)} ${what} (${best.label})` : null].filter(Boolean).join(', ')
    lines.push(`${facts ? `${times === null ? `${you} have had none lately, and ${facts}` : `A month like that is ${facts}`}. ` : ''}If that is not realistic, change the goal or the plan.`)
  }
  return plan('short', lines, setter ? w.sets : byQuote ? 'Quotes sent' : `Booked ${low(w.visits)}`)
}

/** "2 of these sales had no inspection result saved." Only when the boxes look wrong: more sales than sits this month. */
export function salesWithoutSitLine(f: Pick<CoachForecast, 'month' | 'words' | 'shape' | 'oddSales'>): string | null {
  const { noResult, earlier } = f.oddSales
  if (f.shape === 'quotes' || f.month.counts.sales <= f.month.counts.sits || noResult + earlier === 0) return null
  const visit = low(f.words.visits).replace(/s$/, '')
  return `${[noResult ? `${plural(noResult, 'sale')} had no ${visit} result saved` : null, earlier ? `${noResult ? n(earlier) : plural(earlier, 'sale')} came from ${/^[aeiou]/.test(visit) ? 'an' : 'a'} ${visit} in an earlier month` : null].filter(Boolean).join('; ')}.`
}
