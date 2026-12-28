/** The Forecast and Team Coaching Export files, made from the figures already on screen. Pure, so their words and numbers are tested. */
import type { ExportSheet } from '@/lib/xlsx-export'

const usd = (v: number) => v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

/** How much of a forecast row the total counts, in words. Signed work is added whole (lib/forecast-rows.ts dealStepMoney). */
export function shareWords(probability: number, received: boolean, signed?: boolean): string {
  if (signed || probability >= 100) return 'Counts in full'
  return received ? `Money received counts in full, the rest ${probability}% likely` : `Counts as ${probability}% likely`
}

type ForecastRow = { stage: string; count: number; expectedRevenue: number; probability: number; locked?: boolean; lockedRevenue?: number }

/** `pipelines` = the lists on screen; every one of them is part of `totalForecast` (app/api/reports/forecast adds all three). */
export function forecastSheet(
  data: { periodLabel: string; totalForecast: number; totalLocked: number; periodGoal: number | null },
  pipelines: [name: string, rows: ForecastRow[]][],
  company: string
): ExportSheet {
  return {
    file: `forecast-${data.periodLabel}`, title: `${data.periodLabel} Forecast`, company, dates: data.periodLabel,
    columns: [{ label: 'Pipeline' }, { label: 'Stage' }, { label: 'Count', type: 'number' }, { label: 'In the forecast', type: 'money' }, { label: 'How it counts' }],
    rows: pipelines.flatMap(([name, rows]) => rows.map((r) => [name, r.stage, r.count, r.expectedRevenue,
      r.lockedRevenue === undefined ? shareWords(r.probability, false, r.locked) : shareWords(r.probability, r.lockedRevenue > 0)])),
    notes: [`Total forecast: ${usd(data.totalForecast)}. Locked (confirmed): ${usd(data.totalLocked)}.${data.periodGoal ? ` Goal: ${usd(data.periodGoal)}.` : ''}`],
  }
}

type Totals = { sets: number; booked: number; sits: number; sales: number }
type Trend = 'up' | 'down' | 'flat'

const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null)
const MEASURES: ExportSheet['columns'] = [{ label: 'Sets', type: 'number' }, { label: 'Sits', type: 'number' }, { label: 'Sales', type: 'number' }, { label: 'Sit rate', type: 'percent' }, { label: 'Close rate of sits', type: 'percent' }]
export const TREND_WORD = { up: 'Up', down: 'Down', flat: 'Steady' } as const

/** Sit rate is the screen's own (lib/coaching-trend `sitRate`), passed in. */
const counts = (t: Totals, sitRate: (sits: number, booked: number) => number | null) => [t.sets, t.sits, t.sales, sitRate(t.sits, t.booked), rate(t.sales, t.sits)]

/** One person or group, period by period. */
export function coachingPersonSheet(one: { name: string; totals: Totals; buckets: (Totals & { label: string })[] }, head: { company: string; dates?: string }, sitRate: (sits: number, booked: number) => number | null): ExportSheet {
  return { file: `coaching-${one.name}`, title: `Team Coaching: ${one.name}`, ...head, columns: [{ label: 'Period' }, ...MEASURES], rows: one.buckets.map((b) => [b.label, ...counts(b, sitRate)]), totals: ['Total', ...counts(one.totals, sitRate)] }
}

/** The ranked reps on screen. `all` = the route's own group totals, each record once: never the rows added up. */
export function coachingTeamSheet(reps: { name: string; totals: Totals; trend: Trend }[], all: { totals: Totals; trend: Trend } | null, head: { title: string; company: string; dates?: string }, sitRate: (sits: number, booked: number) => number | null): ExportSheet {
  return {
    file: 'team-coaching', ...head,
    columns: [{ label: 'Rep' }, ...MEASURES, { label: 'Trend' }],
    rows: reps.map((m) => [m.name, ...counts(m.totals, sitRate), TREND_WORD[m.trend]]),
    totals: all ? ['Team', ...counts(all.totals, sitRate), TREND_WORD[all.trend]] : null,
  }
}
