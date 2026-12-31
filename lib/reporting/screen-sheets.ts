/** The Team Coaching Export files, made from the figures already on screen. Pure, so their words and numbers are tested. */
import { CLOSE_RATE_NOTE } from '@/lib/coaching-rate'
import type { ExportSheet } from '@/lib/xlsx-export'

type Totals = { sets: number; booked: number; sits: number; sales: number }
/** The matched close rate (lib/coaching-rate.ts) belongs to a person or group, not to one period, so a period's row has none. */
type Close = { rate: number | null } | null | undefined
type Row = { name: string; totals: Totals; close?: Close; setter?: boolean; /** Quotes sent, at a company that sells by quote. */ quotes?: number; workOn?: { label: string } }

const close = (c: Close) => (c?.rate == null ? null : Math.round(c.rate * 100))
const number = (label: string) => ({ label, type: 'number' as const })
const RATE = { label: 'Close rate, sits that sign', type: 'percent' as const }

const period = (b: { label: string; soFar?: boolean }) => (b.soFar ? `${b.label} so far` : b.label)

/** One person or group, period by period. A setter is counted by what they set and has no close rate; a closer by what was booked for them. */
export function coachingPersonSheet(one: Row & { buckets: (Totals & { label: string; quotes?: number; soFar?: boolean })[] }, head: { company: string; dates?: string }): ExportSheet {
  const base = { file: `coaching-${one.name}`, title: `Team Coaching: ${one.name}`, ...head }
  if (one.setter) return { ...base, columns: [{ label: 'Period' }, number('Set'), number('Sits'), number('Sales')], rows: one.buckets.map((b) => [period(b), b.sets, b.sits, b.sales]), totals: ['Total', one.totals.sets, one.totals.sits, one.totals.sales] }
  if (one.quotes !== undefined) return { ...base, columns: [{ label: 'Period' }, number('Quotes sent'), number('Sales'), { label: 'Approved', type: 'percent' }], rows: one.buckets.map((b) => [period(b), b.quotes ?? 0, b.sales, null]), totals: ['Total', one.quotes, one.totals.sales, close(one.close)] }
  return { ...base, columns: [{ label: 'Period' }, number('Booked'), number('Sits'), number('Sales'), RATE], rows: one.buckets.map((b) => [period(b), b.booked, b.sits, b.sales, null]), totals: ['Total', one.totals.booked, one.totals.sits, one.totals.sales, close(one.close)], notes: [CLOSE_RATE_NOTE] }
}

/** The people on screen, closers then setters. `all` = the route's own group totals, each record once: never the rows added up. */
export function coachingTeamSheet(people: Row[], all: Omit<Row, 'name'> | null, head: { title: string; company: string; dates?: string }): ExportSheet {
  const byQuotes = people.some((p) => p.quotes !== undefined) || all?.quotes !== undefined
  const line = (p: Omit<Row, 'name'>, rate: number | null) => [byQuotes ? p.quotes ?? null : p.totals.booked, ...(byQuotes ? [] : [p.totals.sits]), p.totals.sales, rate]
  return {
    file: 'team-coaching', ...head,
    columns: [{ label: 'Name' }, { label: 'Work' }, number(byQuotes ? 'Quotes sent' : 'Booked or set'), ...(byQuotes ? [] : [number('Sits')]), number('Sales'), byQuotes ? { label: 'Approved', type: 'percent' } : RATE, { label: 'Work on' }],
    // A setter only where someone sets for others; at a company that quotes, everyone else is Sales.
    rows: [...people.filter((p) => !p.setter), ...people.filter((p) => p.setter)].map((p) => [p.name, p.setter ? 'Setter' : byQuotes ? 'Sales' : 'Closer', ...line(p, p.setter ? null : close(p.close)), p.workOn?.label ?? '']), // roofing-ok: see above
    totals: all ? ['Team', '', ...line(all, close(all.close)), ''] : null,
    notes: byQuotes ? [] : [CLOSE_RATE_NOTE],
  }
}
