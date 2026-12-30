/** The Team Coaching Export files, made from the figures already on screen. Pure, so their words and numbers are tested. */
import { CLOSE_RATE_NOTE } from '@/lib/coaching-rate'
import type { ExportSheet } from '@/lib/xlsx-export'

type Totals = { sets: number; booked: number; sits: number; sales: number }
type Trend = 'up' | 'down' | 'flat'

/** The matched close rate (lib/coaching-rate.ts) belongs to a person or group, not to one period, so a period's row has none. */
type Close = { rate: number | null } | null | undefined
const close = (c: Close) => (c?.rate == null ? null : Math.round(c.rate * 100))
const MEASURES: ExportSheet['columns'] = [{ label: 'Sets', type: 'number' }, { label: 'Sits', type: 'number' }, { label: 'Sales', type: 'number' }, { label: 'Sit rate', type: 'percent' }, { label: 'Close rate, sits that sign', type: 'percent' }]
export const TREND_WORD = { up: 'Up', down: 'Down', flat: 'Steady' } as const

/** Sit rate is the screen's own (lib/coaching-trend `sitRate`), passed in. */
const counts = (t: Totals, sitRate: (sits: number, booked: number) => number | null, c?: Close) => [t.sets, t.sits, t.sales, sitRate(t.sits, t.booked), close(c)]

/** One person or group, period by period. */
export function coachingPersonSheet(one: { name: string; totals: Totals; close?: Close; buckets: (Totals & { label: string })[] }, head: { company: string; dates?: string }, sitRate: (sits: number, booked: number) => number | null): ExportSheet {
  return { file: `coaching-${one.name}`, title: `Team Coaching: ${one.name}`, ...head, columns: [{ label: 'Period' }, ...MEASURES], rows: one.buckets.map((b) => [b.label, ...counts(b, sitRate)]), totals: ['Total', ...counts(one.totals, sitRate, one.close)], notes: [CLOSE_RATE_NOTE] }
}

/** The ranked reps on screen. `all` = the route's own group totals, each record once: never the rows added up. */
export function coachingTeamSheet(reps: { name: string; totals: Totals; trend: Trend; close?: Close }[], all: { totals: Totals; trend: Trend; close?: Close } | null, head: { title: string; company: string; dates?: string }, sitRate: (sits: number, booked: number) => number | null): ExportSheet {
  return {
    file: 'team-coaching', ...head,
    columns: [{ label: 'Rep' }, ...MEASURES, { label: 'Trend' }],
    rows: reps.map((m) => [m.name, ...counts(m.totals, sitRate, m.close), TREND_WORD[m.trend]]),
    totals: all ? ['Team', ...counts(all.totals, sitRate, all.close), TREND_WORD[all.trend]] : null,
    notes: [CLOSE_RATE_NOTE],
  }
}
