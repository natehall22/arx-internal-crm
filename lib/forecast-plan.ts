/**
 * Reports -> Forecast: "what would it take". Pure and client-safe, so the page can work it out again as someone types a goal or a
 * rate. It only turns the company's own rates around: dollars -> sales -> inspections -> bookings -> doors (or sales -> quotes for a
 * company that sells by quote), over the working days left.
 */
import type { LearnedStepKey } from '@/lib/goals-forecast'
import type { Reach } from '@/lib/forecast-words'
import { addDaysYmd, weekdayOfYmd } from '@/lib/payroll-week-schedule'

export type PlanShape = 'field' | 'quotes'
export type StageKey = 'sales' | 'sits' | 'sets' | 'doors' | 'quotes'
export type Rates = Partial<Record<LearnedStepKey, number | null>>

/** Monday to Friday, both ends included. */
export function workdays(from: string, to: string): number {
  let n = 0
  for (let d = from; d <= to; d = addDaysYmd(d, 1)) if (![0, 6].includes(weekdayOfYmd(d))) n++
  return n
}

/** A few working days left, or a gap that stretches this long have hardly ever closed: the useful plan is next month's. The Forecast's and Team Coaching's one rule. */
export const planNextMonth = (workdaysLeft: number, state: Reach | null): boolean => workdaysLeft < 5 || state === 'out_of_reach' || state === 'long_shot'

/** From the sale back to the first knock or quote. */
export const CHAIN: Record<PlanShape, { stage: StageKey; by: LearnedStepKey }[]> = {
  field: [{ stage: 'sits', by: 'sitToSale' }, { stage: 'sets', by: 'setToSit' }, { stage: 'doors', by: 'doorToSet' }],
  quotes: [{ stage: 'quotes', by: 'quoteToSale' }],
}

export type PlanStage = { stage: StageKey; /** null = the rate behind it is not known. */ total: number | null; perDay: number | null }

/** `dollars` = still to sell. */
export function workBack(p: { shape: PlanShape; dollars: number; averageSale: number | null; rates: Rates; workdays: number }): PlanStage[] {
  const stage = (key: StageKey, exact: number | null): PlanStage => ({ stage: key, total: exact === null ? null : Math.ceil(exact - 1e-9), perDay: exact === null || p.workdays < 1 ? null : exact / p.workdays })
  let exact: number | null = p.averageSale && p.averageSale > 0 ? Math.max(0, p.dollars) / p.averageSale : null
  const out = [stage('sales', exact)]
  for (const { stage: key, by } of CHAIN[p.shape]) {
    const rate = p.rates[by]
    exact = exact !== null && rate && rate > 0 ? exact / rate : null
    out.push(stage(key, exact))
  }
  return out
}

/** Dollars a working day's top-of-the-line effort brings over `days` working days (doors, or quotes sent). */
export function workForward(p: { shape: PlanShape; perDay: number; averageSale: number | null; rates: Rates; workdays: number }): number | null {
  let v = p.perDay * p.workdays
  for (const { by } of CHAIN[p.shape]) {
    const r = p.rates[by]
    if (!r) return null
    v *= r
  }
  return p.averageSale ? v * p.averageSale : null
}

export type Pace = { /** A working day over the last 90 days. */ now: number; best: { perDay: number; label: string } | null }
export type LeverKey = LearnedStepKey | 'doors' | 'quotes' | 'averageSale'
export type Lever = { key: LeverKey; from: number; to: number; label: string; /** More sales a month, everything else as it is now. */ sales: number; dollars: number }

/** A working month, for "a month" figures. */
export const MONTH_WORKDAYS = 21

/**
 * What a month would gain if ONE thing went back to the company's own best quarter and the rest stayed as they are now, biggest
 * first. Something already at its best is left out.
 */
export function levers(p: {
  shape: PlanShape
  averageSale: { now: number | null; best: { value: number; label: string } | null }
  rates: Rates
  best: Partial<Record<LearnedStepKey, { rate: number; label: string } | null>>
  pace: Partial<Record<StageKey, Pace>>
}): Lever[] {
  const sale = p.averageSale.now ?? 0
  const out: Lever[] = []
  const add = (key: LeverKey, from: number, to: number, label: string, sales: number, dollars = sales * sale) => {
    // Under a twentieth of a sale a month is not a lever.
    if (to > from * 1.05 && dollars > sale * 0.05) out.push({ key, from, to, label, sales, dollars })
  }
  const rate = (k: LearnedStepKey) => p.rates[k] ?? null
  const m = (s: StageKey) => (p.pace[s]?.now ?? 0) * MONTH_WORKDAYS
  if (p.shape === 'field') {
    const [door, show, close] = [rate('doorToSet'), rate('setToSit'), rate('sitToSale')]
    if (show !== null && close !== null) {
      const doors = p.pace.doors
      if (door !== null && doors?.best) add('doors', doors.now, doors.best.perDay, doors.best.label, (doors.best.perDay - doors.now) * MONTH_WORKDAYS * door * show * close)
      if (door !== null && p.best.doorToSet) add('doorToSet', door, p.best.doorToSet.rate, p.best.doorToSet.label, m('doors') * (p.best.doorToSet.rate - door) * show * close)
      if (p.best.setToSit) add('setToSit', show, p.best.setToSit.rate, p.best.setToSit.label, m('sets') * (p.best.setToSit.rate - show) * close)
      if (p.best.sitToSale) add('sitToSale', close, p.best.sitToSale.rate, p.best.sitToSale.label, m('sits') * (p.best.sitToSale.rate - close))
    }
  } else {
    const close = rate('quoteToSale')
    const quotes = p.pace.quotes
    if (close !== null && quotes?.best) add('quotes', quotes.now, quotes.best.perDay, quotes.best.label, (quotes.best.perDay - quotes.now) * MONTH_WORKDAYS * close)
    if (close !== null && p.best.quoteToSale) add('quoteToSale', close, p.best.quoteToSale.rate, p.best.quoteToSale.label, m('quotes') * (p.best.quoteToSale.rate - close))
  }
  if (p.averageSale.now && p.averageSale.best) add('averageSale', p.averageSale.now, p.averageSale.best.value, p.averageSale.best.label, 0, m('sales') * (p.averageSale.best.value - p.averageSale.now))
  return out.sort((a, b) => b.dollars - a.dollars)
}
