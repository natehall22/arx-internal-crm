/**
 * Team Coaching, one person: the ONE next step, and the working behind it. Pure and client-safe, so it follows the goal form as it is
 * typed. A rate clearly behind comes first, goal or not; else the first 20 (someone new); else one number they control, this week, from their own pace. The
 * chain back from the goal is `workBack` (Reports -> Forecast's own) and is shown only under "How this is worked out".
 */
import { actionLine, aVisit, count, fewerLine, gainLine, lookLine, noStepLine, ratePct, stepLine, stepTitle, watchLine, type CoachForecast, type CoachRow, type CoachWords } from '@/lib/coaching-step'
import { workBack, type Rates, type StageKey } from '@/lib/forecast-plan'
import { plural, reachOf, usd } from '@/lib/forecast-words'

/** What the goal form holds. The two rates are percents, typed over the person's own. */
export type CoachingGoals = {
  annual_income_goal: number | null
  avg_deal_value: number | null
  close_rate_override: number | null
  stick_rate_override: number | null
  commission_rate_override: number | null
}

export const NO_GOALS: CoachingGoals = { annual_income_goal: null, avg_deal_value: null, close_rate_override: null, stick_rate_override: null, commission_rate_override: null }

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

type Rate = { value: number; from: 'typed' | 'own' | 'team'; own: number | null; /** Sales with no sit saved, counted in. */ noSit: number }
/** A rate they typed is used as typed and said to be; left blank, their own, from records matched one by one; without one, the team's, for a viewer who sees the team. */
function rateOf(f: CoachForecast, key: 'setToSit' | 'sitToSale' | 'quoteToSale', typed: number | null): Rate | null {
  // A setter does not close: their income goal is worked back with what the team's closers sign, never one closer's rate.
  const own = f.kind === 'setter' && key === 'sitToSale' ? undefined : f.rates[key]
  // For planning only: a sale with no sit saved needed a visit too. Left out, the plan would ask for more sits than sales have really taken.
  const noSit = key === 'sitToSale' && own?.rate != null ? f.salesNoSit : 0
  const mine = own?.rate == null ? null : (own.rate * own.sample + noSit) / (own.sample + noSit)
  // 0.3 typed for 30%: asked about on the card (`askRate`), never used as a third of one percent.
  if (typed && typed >= 1) return { value: Math.min(100, typed) / 100, from: 'typed', own: mine, noSit: 0 }
  if (mine !== null) return mine > 0 ? { value: mine, from: 'own', own: mine, noSit } : null
  const team = f.teamRates[key]
  return team ? { value: team, from: 'team', own: null, noSit: 0 } : null
}

/** "0.3" typed as a rate: a percent was meant. */
export const askRate = (g: CoachingGoals): string | null => {
  const odd = ([['Close rate', g.close_rate_override], ['Sit rate', g.stick_rate_override]] as const).find(([, v]) => v !== null && v > 0 && v < 1)
  return odd ? `${odd[0]} is typed as ${odd[1]}. Did you mean ${Math.round(odd[1]! * 100)}%?` : null
}

/** What a closer's plan counts back to. Sits, except for someone who sells without them: quotes when enough are on record (or a rate is typed for the ones there are), else sales. */
export function plansIn(f: Pick<CoachForecast, 'kind' | 'shape' | 'noSits' | 'rates'>, typedClose: number | null): 'quotes' | 'sits' | 'sales' {
  if (f.kind === 'setter') return 'sits'
  if (f.shape === 'quotes') return 'quotes'
  if (!f.noSits) return 'sits'
  const { rate, sample } = f.rates.quoteToSale ?? { rate: null, sample: 0 }
  const typed = typedClose !== null && typedClose >= 1
  if (rate !== null || (typed && sample > 0)) return 'quotes'
  // A close rate typed for them, with no quote to put it on, is a rate for sits: someone asked for that plan.
  return typed ? 'sits' : 'sales'
}

type Goal = {
  row: CoachRow | null
  state: 'none' | 'met' | 'on_track' | 'open'
  /** Said when met or on track. */
  said: string | null
  /** What the goal takes a week, in what they are coached on; `high` when their records give a range. null = not known. */
  need: { low: number; high: number } | null
  /** The same in the number they control, when that is another one (booked inspections for sits). */
  control: number | null
  work: string[]
}

/** The goal, where it stands, and what it takes: Sisu's first, else what the income goal works out to. A goal in dollars is judged in dollars. */
function goalOf(f: CoachForecast, g: CoachingGoals, commissionRate: number | null, self: boolean): Goal {
  const none: Goal = { row: null, state: 'none', said: null, need: null, control: null, work: [] }
  const setter = f.kind === 'setter'
  const w: CoachWords = f.words
  const your = self ? 'your' : 'their'
  // A setter's own weekly goal needs no working back.
  if (setter && f.setsPerWeek) {
    const each = `${plural(f.setsPerWeek, visitOf(w), low(w.visits))} a week`
    return { ...none, state: 'open', row: { value: each, note: 'From Sisu' }, need: { low: f.setsPerWeek, high: f.setsPerWeek }, work: [`${self ? 'Your' : 'Their'} goal in Sisu is ${each}.`] }
  }
  const income = incomeSales(g, commissionRate)
  const inUnits = plansIn(f, g.close_rate_override)
  const byQuote = inUnits === 'quotes'
  const { counts } = f.month
  const dollars = f.goal?.dollars && f.sold ? f.goal.dollars : null
  // A dollar goal beside a sales goal: whichever takes more sales, so a plan never falls short of the dollars it is judged by.
  const forDollars = dollars && g.avg_deal_value ? upTo(dollars / g.avg_deal_value) : null
  const sales = f.goal?.sales ? Math.max(f.goal.sales, forDollars ?? 0) : dollars ? forDollars : income?.sales ?? null
  if (sales === null && !dollars) return { ...none, work: f.sisuGoal || !f.sells ? [] : ['Add an income goal, deal value and commission rate below to see what the goal takes.'] }

  // Sold without sits: no rate at all, not even the team's, which is a rate for sits.
  const close = inUnits === 'sales' ? null : rateOf(f, byQuote ? 'quoteToSale' : 'sitToSale', g.close_rate_override)
  const show = byQuote ? null : rateOf(f, 'setToSit', g.stick_rate_override)
  const rates: Rates = byQuote ? { quoteToSale: close?.value } : { sitToSale: close?.value, setToSit: show?.value }
  const stage = (from: number, at: Rates, key: StageKey) => workBack({ shape: byQuote ? 'quotes' : 'field', dollars: from, averageSale: 1, rates: at, workdays: 0 }).find((x) => x.stage === key)?.total ?? null
  const target = setter ? (sales === null ? null : stage(sales, rates, 'sets')) : sales
  const done = setter ? counts.sets : counts.sales
  const unit = (v: number) => (setter ? plural(v, `${visitOf(w)} set`, `${low(w.visits)} set`) : plural(v, 'sale'))
  const value = dollars ? usd(dollars) : target === null ? plural(sales!, 'sale') : unit(target)
  const from = f.goal ? 'from Sisu' : `from the ${usd(income!.income)} income goal below, at ${usd(income!.perSale)} a sale`
  const togo = dollars ? dollars - f.sold!.soFar : (target ?? 0) - done
  const row: CoachRow = { value, note: target === null && !dollars ? from.replace(/^f/, 'F') : `${togo <= 0 ? 'Reached' : `${dollars ? usd(togo) : n(togo)} to go`}, ${from}` }

  // ── Where this month stands, by the Forecast's own rule, in what the goal is in. ──
  const judged = dollars !== null || target !== null
  const at = dollars ? { soFar: f.sold!.soFar, finish: f.sold!.likely, high: f.sold!.high, bestStretch: f.sold!.bestStretch } : { soFar: done, finish: f.outlook.likely, high: f.outlook.high, bestStretch: f.outlook.bestStretch }
  // Never "On track" where the likely finish was not earned.
  const reach = !judged ? 'unknown' : reachOf(f.sold && f.sold.likely === null ? { ...at, finish: null, high: null } : at, dollars ?? target!)
  if (reach === 'met') return { ...none, row, state: 'met', said: `Goal reached: ${dollars ? usd(f.sold!.soFar) : unit(done)} this month.` }
  if (reach === 'likely') return { ...none, row, state: 'on_track', said: `On track for ${value} this month.` }

  const open = (work: string[], need: Goal['need'] = null, control: number | null = null): Goal => ({ row, state: 'open', said: null, need, control, work })
  if (sales === null) return open(['Type an average deal value below to see how many sales that goal takes.'])
  const what = setter ? `${low(w.visits)} set` : byQuote ? 'quotes sent' : low(w.sits)
  /** 20 or more on record and not one: a known 0%, never "too few". */
  const noRate = (rate: string, records: number, of: string, never: string) => open([records >= 20 ? `None of ${n(records)} ${of} has ${never} yet. Type a rate below to plan with.` : `Too few ${of} yet to know ${your} own ${rate} (${n(records)} old enough to judge; it takes 20). Type one below to see what ${target === null ? plural(sales, 'sale') : unit(target)} a month takes.`])
  // A setter does not set close rates: on their own page nothing asks them to.
  if (setter && target === null && self) return open([`There is no close rate yet to work out how many ${low(w.visits)} ${plural(sales, 'sale')} takes.`])
  if (setter && target === null) return open([`Type a close rate${show ? '' : ' and a sit rate'} below to see how many ${low(w.visits)} ${plural(sales, 'sale')} takes.`])
  if (!close && inUnits !== 'sales') return byQuote ? noRate('approval rate', f.rates.quoteToSale?.sample ?? 0, 'quotes', 'been approved') : noRate('close rate', f.rates.sitToSale?.sample ?? 0, low(w.sits), 'signed')

  // ── The rest of this month until its last week, then next month. ──
  const next = f.month.workdays < 5
  const days = next ? f.next.workdays : f.month.workdays
  const need = next ? target! : dollars ? Math.max(1, upTo(togo / (g.avg_deal_value || dollars / sales))) : target! - done
  const name = (next ? f.next.label : f.month.label).split(' ')[0]
  const weekly = (v: number) => (days > 0 ? (v / days) * 5 : v)
  const start = `${name}: ${next ? unit(need) : `${n(need)} more ${unit(need).replace(/^\S+ /, '')}`}`
  if (setter) return open([`${start}, about ${one(weekly(need))} a week.`, `That uses ${[...(close ? [rateSaid(close, 'close rate', your)] : []), ...(show ? [rateSaid(show, 'sit rate', your)] : [])].join(' and ')}.`], { low: weekly(need), high: weekly(need) })
  if (!close) {
    // Sold without sits or a known quote rate: their own sales and doors, as counted. No rate is made up between the two.
    return open([`${start}, about ${one(weekly(need))} a week.`])
  }

  const key = byQuote ? 'quotes' as const : 'sits' as const
  const total = stage(need, rates, key)!
  const visit = visitOf(w)
  // Many of their sales have no sit saved: how many sits a sale takes depends on whether those count, so both answers are given.
  const matched = f.rates.sitToSale?.rate ?? null
  const wide = !byQuote && close.from === 'own' && close.noSit > 0 && f.salesNoSit * 3 > f.salesCounted && matched !== null
  const most = wide && matched > 0 ? { sits: stage(need, { ...rates, sitToSale: matched }, 'sits')!, booked: stage(need, { ...rates, sitToSale: matched }, 'sets') } : null
  const span = (lo: string, hi: string | null) => (hi === null || hi === lo ? lo : `${lo} to ${hi}`)
  const booked = byQuote ? null : stage(need, rates, 'sets')
  const uses = wide ? (most ? `The low number counts ${plural(close.noSit, 'sale')} with no ${visit} saved; the high one leaves them out.` : `That counts ${plural(close.noSit, 'sale')} with no ${visit} saved; none of the ${what} on record has signed.`)
    : `That uses ${rateSaid(close, byQuote ? 'approval rate' : 'close rate', your)}${close.noSit ? `, counting ${plural(close.noSit, 'sale')} with no ${visit} saved` : ''}${booked !== null && show && show.from !== 'own' ? `, and ${rateSaid(show, 'sit rate', your)}` : ''}.`
  return open([
    `${start} takes about ${count(span(n(total), most && n(most.sits)), what)}${wide && !most ? ' or more' : ''} (${span(one(weekly(total)), most && one(weekly(most.sits)))} a week)${booked === null ? '' : `, from about ${count(span(n(booked), most?.booked ? n(most.booked) : null), `booked ${low(w.visits)}`)}`}.`,
    uses,
  ], { low: weekly(total), high: weekly(most?.sits ?? total) }, booked === null ? null : weekly(booked))
}

const visitOf = (w: CoachWords) => low(w.visits).replace(/s$/, '')
const rateSaid = (r: Rate, name: string, your: string) => (r.from === 'typed' ? `the ${ratePct(r.value)} ${name} typed below${r.own === null ? '' : ` (${your} own is about ${ratePct(r.own)})`}` : r.from === 'team' ? `the team's ${ratePct(r.value)} ${name}` : `${your} ${ratePct(r.value)} ${name}`)

/** The first milestone: the records a rate takes. */
export const FIRST = 20
/** The pace asked of someone new, a week. */
const FIRST_PACE = 4

export type CoachCard = {
  /** What to work on, or how it stands. The table's "Work on" cell shows this very title. */
  title: string
  /** A thing to do ("Coach this: …"); false = how it stands ("On track"). */
  task: boolean
  /** Who needs help first: 0 a rate behind, 1 results to save, 2 someone new or worth one look, 3 a number for this week, 4 nothing to fix, 5 nothing on record. */
  rank: number
  /** The one next step, in a sentence or two. */
  say: string
  /** The goal's own row on the card. */
  goal: CoachRow | null
  /** Something typed below that cannot be right. */
  ask: string | null
  /** Why someone should look once ("2 of 34 signed…"): already in the box, and the table's small line. */
  watch: string | null
  /** One true thing they do well, when there is one. */
  good: string | null
  /** How someone sells who does it without inspections, so nobody wonders why no sits are asked for. */
  how: string | null
  /** Visits with no result saved, named. */
  save: string | null
  /** "How this is worked out": closed until asked for. */
  work: string[]
}

/** The table's "Work on" cell: the card's own title, and the number to watch when there is one. */
export type WorkOn = { label: string; task: boolean; rank: number; note: string | null }
export const workOn = (c: CoachCard): WorkOn => ({ label: c.title, task: c.task, rank: c.rank, note: c.watch })
/** Results of the last 60 days left unsaved before saving them is the step itself, for someone with no close rate yet: they may be all that is missing. */
const SAVE_FIRST = 10

/** The unit the first milestone is counted in: a setter's inspections, a quotes rep's quotes, else sits. */
const firstUnit = (f: Pick<CoachForecast, 'kind' | 'shape' | 'words'>) => (f.kind === 'setter' ? `${low(f.words.visits)} set` : f.shape === 'quotes' ? 'quotes sent' : low(f.words.sits))
/** 20 or more judged and not one signed (or approved). */
const noneYet = (f: Pick<CoachForecast, 'kind' | 'rates' | 'shape' | 'words'>): { count: number; of: string; key: 'sitToSale' | 'quoteToSale' } | null => {
  const key = f.shape === 'quotes' ? 'quoteToSale' as const : 'sitToSale' as const
  const r = f.rates[key]
  return f.kind === 'closer' && r?.rate === 0 ? { count: r.sample, of: key === 'quoteToSale' ? 'quotes' : low(f.words.sits), key } : null
}

/** The rate that says how someone stands: a closer's closing before their visits, a setter's visits before their doors. Only one that was compared. */
const steadyKey = (f: Pick<CoachForecast, 'kind' | 'shape' | 'rates' | 'same'>) =>
  (f.kind === 'setter' ? ['setToSit', 'doorToSet'] as const : f.shape === 'quotes' ? ['quoteToSale'] as const : ['sitToSale', 'setToSit'] as const).find((k) => f.rates[k]?.rate != null && !!f.same[k]?.length)

/** One person's whole card, and (through `workOn`) their line in the table: one answer, so the two can never say different things. */
export function coachCard(f: CoachForecast, g: CoachingGoals | null, commissionRate: number | null, self: boolean): CoachCard {
  const w = f.words
  const [your, They, have] = self ? ['your', 'You', 'have'] : ['their', 'They', 'have']
  const setter = f.kind === 'setter'
  const inUnits = plansIn(f, g?.close_rate_override ?? null)
  const goal: Goal = g ? goalOf(f, g, commissionRate, self) : { row: null, state: 'none', said: null, need: null, control: null, work: [] }
  const perWeek = (v: number) => (v / f.lately.days) * 7
  const lately = f.lately.counts
  const none = noneYet(f)

  // ── The working, for whoever opens it. ──
  const topKey = setter ? 'sets' as const : inUnits
  const top = f.best[topKey]
  const topUnit = count(top?.count ?? 0, topKey === 'sales' ? 'sales' : topKey === 'quotes' ? 'quotes sent' : topKey === 'sets' ? `${low(w.visits)} set` : low(w.sits))
  const each = (v: number, what: string) => count(one(perWeek(v)), what)
  const salesPace = `${count(one((lately.sales / f.lately.days) * 30), 'sales')} a month`
  const unitLately = setter ? each(lately.sets, `${low(w.visits)} set`) : inUnits === 'quotes' ? each(f.lately.quotes, 'quotes sent') : inUnits === 'sales' ? null : `${each(lately.sits, low(w.sits))} and ${each(lately.booked, `booked ${low(w.visits)}`)}`
  const odd = salesWithoutSitLine(f)
  const how = f.noSits && inUnits !== 'sits' ? `Most of ${your} sales come without ${aVisit(w)}, so this plan counts ${inUnits === 'quotes' ? 'quotes' : f.lately.doors > 0 ? 'doors and sales' : 'sales'}.` : null // roofing-ok: as above
  const plain = { gain: { count: 0, of: 'sales' as const, dollars: null } }
  /** No goal and nothing behind: the box itself says how the rates stand, so the working does not say it again. */
  const standing = goal.state === 'none' && !f.noSits && !f.watch && f.compared.length > 0 && !!steadyKey(f)
  const compare = f.step ? [stepLine(f.step, w, self ? 'your' : ''), ...(f.step.against === 'own' ? [] : [gainLine(f.step, w)])]
    : none || how || standing ? []
    : f.watch ? [stepLine({ ...f.watch, ...plain }, w, self ? 'your' : '')]
    : goal.state === 'none' && !f.compared.length && !f.thin.length && !f.empty ? [] // the title says it
    : [noStepLine(f, self)]
  const work = [
    ...goal.work,
    ...(f.empty ? [] : [unitLately ? `Lately: ${unitLately} a week.` : `Lately: ${salesPace}${f.lately.doors > 0 ? ` and ${each(f.lately.doors, 'doors')} a week` : ''}.`]), // roofing-ok: doors only where the company tracks them
    ...(top ? [`${self ? 'Your' : 'Their'} best month was ${topUnit} (${top.label}${topKey === 'sales' && top.doors ? `, with ${n(top.doors)} doors` : ''}).`] : []), // roofing-ok: as above
...compare,
    fewerLine(f, self), odd,
  ].filter((x): x is string => !!x)

  // ── One true thing they do well, by the same test that names a step. ──
  const a = f.ahead
  const rateSays = (s: Pick<NonNullable<typeof a>, 'key' | 'against' | 'now' | 'then'>) => stepLine({ ...s, ...plain }, w, self ? 'your' : '').split(' (')[0]
  const best = !setter && f.best.sales && f.month.counts.sales >= 2 && f.month.counts.sales > f.best.sales.count ? `${n(f.month.counts.sales)} sales is ${your} best month in a year.` : null
  const well = a ? `${rateSays(a)}${a.against === 'own' ? '' : `, against ${ratePct(a.then.value, a.key)} ${a.against === 'team' ? 'for the rest of the team' : 'before'}`}.` : null
  const watch = f.watch && !none ? watchLine(f.watch, w) : null
  const card = (title: string, rank: number, say: string, more: Partial<CoachCard> = {}): CoachCard => ({
    title, rank, task: rank <= 3, say, goal: goal.row, ask: g && askRate(g), how, watch, good: well || best ? `Going well: ${well ?? best}` : null,
    save: f.unsaved >= 3 ? `Save the result for ${count(f.unsaved, low(w.visits))}.` : null, work, ...more,
  })

  // 1. A rate that is clearly behind, or nothing signed at all. Always first, goal or not.
  if (none) {
    const team = f.teamRates[none.key]
    return card(none.key === 'quoteToSale' ? 'Quotes approved' : 'Close rate', 0, `None of ${self ? 'your ' : ''}${n(none.count)} ${none.of} has ${none.key === 'quoteToSale' ? 'been approved' : 'signed'} yet.${team ? ` The rest of the team: ${ratePct(team)}.` : ''} ${actionLine(none.key, w, self)}`)
  }
  if (f.step) return card(stepTitle(f.step, w), 0, `${rateSays(f.step)}.${f.step.against === 'own' ? '' : ` ${f.step.against === 'team' ? 'The rest of the team' : 'Before that'}: ${ratePct(f.step.then.value, f.step.key)}.`} ${actionLine(f.step.key, w, self)}`)
  // Looks well behind, too few to be sure: look once. Only whoever coaches them is told why (`withoutTeam` takes it out for the rep).
  if (f.watch) { const look = lookLine(f.watch.key, w, self); return card(look.title, 2, `${look.say} ${watchLine(f.watch, w)}`) }
  // 2. No close rate yet, and results that would give one were never saved.
  if (f.unsaved >= SAVE_FIRST && f.rates.sitToSale?.rate == null) return card(`Save ${n(f.unsaved)} results`, 1, `${n(f.unsaved)} ${low(w.visits)} of the last 60 days have no result saved. ${self ? 'Your' : 'Their'} close rate starts with them.`, { save: null })
  if (goal.state === 'met') return card('Goal reached', 4, goal.said!)

  // 3. Someone new: their first 20, counted from their first day, the newest included.
  if (f.newHere && !f.noSits && f.doneSoFar < FIRST) {
    const unit = firstUnit(f)
    return card(`First ${FIRST} ${unit}`, 2, f.doneSoFar === 0
      ? `First goal: ${FIRST} ${unit}. About ${FIRST_PACE} a week gets ${self ? 'you' : 'them'} there in ${FIRST / FIRST_PACE} weeks.`
      : `${n(f.doneSoFar)} of ${your} first ${FIRST} ${unit}${/ (done|set|sent)$/.test(unit) ? '' : ' done'}. ${n(FIRST - f.doneSoFar)} to go.`)
  }
  if (f.empty) return card('Nothing on record', 5, `Nothing recorded in the last year${f.sells ? '' : ', so there is nothing to coach here'}.`)
  if (goal.state === 'on_track') return card('On track', 4, goal.said!)

  // 4. No goal, and nothing behind: say how it stands, not a number nobody asked for.
  if (goal.state === 'none' && !f.noSits && f.compared.length) {
    // "Going well" is said only of a rate clearly ahead; anything else is steady, with what it was compared to.
    if (well) return card('Going well', 4, well, { good: best && `Going well: ${best}` })
    const key = steadyKey(f)
    if (key) {
      const now = { value: f.rates[key]!.rate!, sample: f.rates[key]!.sample, days: null }
      const same = f.same[key]!
      const said = [same.includes('past') ? 'about the same as before' : null, same.includes('team') ? 'not clearly behind the rest of the team' : null].filter(Boolean).join(' and ')
      return card('Steady', 4, `${rateSays({ key, against: 'own', now, then: now })}${said ? `, ${said}` : ''}.${f.seesTeam && !same.includes('team') ? ' No team to compare with yet.' : ''}`)
    }
  }

  // 5. One number they control, this week, a step up from their own pace.
  const goalKnown = goal.need !== null && inUnits !== 'sales'
  const first = goalKnown ? ' This is a first step toward the goal.' : ''
  if (inUnits === 'sales' && f.lately.doors === 0) return card('Sales', 3, `This week: ask 2 past customers for a referral. Lately: ${salesPace}.`)
  const [verb, thing, things, pace] = setter ? ['set', visitOf(w), low(w.visits), perWeek(lately.sets)]
    : inUnits === 'quotes' ? ['send', 'quote', 'quotes', perWeek(f.lately.quotes)]
    : inUnits === 'sales' ? ['knock', 'door', 'doors', perWeek(f.lately.doors)] // roofing-ok: used only when their doors are on record
    : ['book', visitOf(w), low(w.visits), perWeek(lately.booked)]
  // Judged in the number they control where the goal is known in it, else in what it is known in.
  const needed = goalKnown ? goal.control ?? goal.need!.low : null
  const paceOfNeed = goal.control === null && inUnits === 'sits' && !setter ? perWeek(lately.sits) : pace
  if (needed !== null && paceOfNeed >= needed) return card('On pace', 4, `${They} average ${count(one(pace), things)} a week. That is enough for the goal. Keep it up.`)
  const unsure = goal.state === 'none' && !f.noSits && !f.compared.length
  const title = unsure ? 'Not enough to compare' : setter ? `${w.visits} set` : inUnits === 'quotes' ? 'Quotes sent' : inUnits === 'sales' ? 'Doors' : `Booked ${low(w.visits)}` // roofing-ok: as above
  // What setters book for a closer is not theirs to raise; their own is.
  if (inUnits === 'sits' && f.fedBySetters) return card(unsure ? title : `Own ${low(w.visits)}`, unsure ? 4 : 3, `Book ${Math.round(perWeek(f.ownBooked)) + 1} of ${self ? 'your' : 'their'} own this week: a referral or a past customer.${first}`)
  const up = Math.max(1, Math.round(pace) + 1, Math.ceil(pace * 1.2))
  const aim = needed === null ? up : Math.max(1, Math.min(up, Math.ceil(needed)))
  const was = pace === 0 ? `${They} ${have} ${verb === 'book' ? 'booked' : verb === 'send' ? 'sent' : verb === 'knock' ? 'knocked' : 'set'} none lately.` : `${They} ${have} been averaging ${one(pace)} a week.`
  // A goal more than twice their pace is no number for this week: it stays in the working.
  const goalSays = !goalKnown ? '' : aim >= needed! ? ' That is what the goal needs.' : needed! > paceOfNeed * 2 ? first
    : ` ${self ? 'Your' : 'Their'} goal needs about ${goal.need!.high > goal.need!.low * 1.05 ? `${one(goal.need!.low)} to ${one(goal.need!.high)}` : one(goal.need!.low)} ${setter || inUnits === 'quotes' ? '' : `${low(w.sits)} `}a week, so build up to it.`
  return card(title, unsure ? 4 : 3, `This week: ${verb} ${plural(aim, thing, things)}. ${was}${goalSays}`)
}

/** "2 of these sales had no inspection result saved." Only when the boxes look wrong: more sales than sits this month. */
export function salesWithoutSitLine(f: Pick<CoachForecast, 'month' | 'words' | 'shape' | 'oddSales' | 'noSits'>): string | null {
  const { noResult, earlier } = f.oddSales
  // Someone who sells without inspections is not missing any.
  if (f.noSits || f.shape === 'quotes' || f.month.counts.sales <= f.month.counts.sits || noResult + earlier === 0) return null
  const visit = low(f.words.visits).replace(/s$/, '')
  return `${[noResult ? `${plural(noResult, 'sale')} had no ${visit} result saved` : null, earlier ? `${noResult ? n(earlier) : plural(earlier, 'sale')} came from ${/^[aeiou]/.test(visit) ? 'an' : 'a'} ${visit} in an earlier month` : null].filter(Boolean).join('; ')}.`
}
