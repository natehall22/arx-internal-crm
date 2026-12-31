/** The Team Coaching Export files, made from the figures already on screen. Pure, so their words and numbers are tested. */
import { CLOSE_RATE_NOTE } from '@/lib/coaching-rate'
import type { ExportSheet } from '@/lib/xlsx-export'

type Totals = { sets: number; booked: number; sits: number; sales: number }

/** The matched close rate (lib/coaching-rate.ts) belongs to a person or group, not to one period, so a period's row has none. */
type Close = { rate: number | null } | null | undefined
const close = (c: Close) => (c?.rate == null ? null : Math.round(c.rate * 100))
const MEASURES: ExportSheet['columns'] = [{ label: 'Sets', type: 'number' }, { label: 'Sits', type: 'number' }, { label: 'Sales', type: 'number' }, { label: 'Close rate, sits that sign', type: 'percent' }]
const counts = (t: Totals, c?: Close) => [t.sets, t.sits, t.sales, close(c)]

/** One person or group, period by period. */
export function coachingPersonSheet(one: { name: string; totals: Totals; close?: Close; buckets: (Totals & { label: string })[] }, head: { company: string; dates?: string }): ExportSheet {
  return { file: `coaching-${one.name}`, title: `Team Coaching: ${one.name}`, ...head, columns: [{ label: 'Period' }, ...MEASURES], rows: one.buckets.map((b) => [b.label, ...counts(b)]), totals: ['Total', ...counts(one.totals, one.close)], notes: [CLOSE_RATE_NOTE] }
}

/** The ranked reps on screen. `all` = the route's own group totals, each record once: never the rows added up. */
export function coachingTeamSheet(reps: { name: string; totals: Totals; close?: Close }[], all: { totals: Totals; close?: Close } | null, head: { title: string; company: string; dates?: string }): ExportSheet {
  return {
    file: 'team-coaching', ...head,
    columns: [{ label: 'Rep' }, ...MEASURES],
    rows: reps.map((m) => [m.name, ...counts(m.totals, m.close)]),
    totals: all ? ['Team', ...counts(all.totals, all.close)] : null,
    notes: [CLOSE_RATE_NOTE],
  }
}
