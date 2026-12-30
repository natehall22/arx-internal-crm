/** Team Coaching's close rate, one answer for the ranked table, the team tiles, the exports and a person's own card. Pure. */
import { isSetterLike, type CoachingPerson } from '@/lib/coaching-trend'
import { learnFunnel, type ForecastHistory } from '@/lib/goals-forecast'

/** `rate` null = under 20 sits old enough to judge. `days` = how far back it reaches (null = everything read). */
export type CloseRate = { rate: number | null; sample: number; days: number | null }

/**
 * Of the sits these people are credited with, how many signed: each sit matched to its own deal's sale (`learnFunnel`), never one period's
 * sales over the same period's sits. It does not follow the page's period picker.
 */
export function matchedCloseRate(people: readonly CoachingPerson[], h: Pick<ForecastHistory, 'sits' | 'sales'>, now: Date): CloseRate {
  const setters = new Set(people.filter((p) => isSetterLike(p.role)).map((p) => p.id))
  const closers = new Set(people.filter((p) => !isSetterLike(p.role)).map((p) => p.id))
  const sits = h.sits.filter((s) => (!!s.setterId && setters.has(s.setterId)) || (!!s.closerId && closers.has(s.closerId)))
  const { rate, sample, days } = learnFunnel({ doors: [], sets: [], payments: [], sits, sales: h.sales }, now, []).steps.find((s) => s.key === 'sitToSale')!
  return { rate, sample, days }
}
/** Said above the ranked table and in the export: the counts follow the period picker, this rate does not. */
export const CLOSE_RATE_NOTE = 'Close rate looks back up to a year, not just the dates above.'
export const closeRateText = (c: CloseRate | null | undefined): string => (c?.rate == null ? '—' : `${Math.round(c.rate * 100)}%`)
