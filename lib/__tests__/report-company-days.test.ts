/** @jest-environment node */
/** Reports count by the company's own days, weeks and months, on both sides of a clock change. */
import { currentPeriodKey, periodDays } from '@/components/reports/format'
import { DATASETS, isDayColumn } from '@/lib/reporting/catalog'
import { dateBounds, instantBounds, parseSpec, periodYmd, type ReportSpec } from '@/lib/reporting/report-spec'
import { resultToCsv, runReport, type ReportContext } from '@/lib/reporting/run'
import { buildSupplierOrdersView, defaultDeliveryDate } from '@/lib/supplier-orders'

type Row = Record<string, unknown>
const NY = 'America/New_York'
/** Timestamps compared as instants and days as days, like the database. */
function db(view: string, rows: Row[]) {
  const n = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : Date.parse(String(v)))
  const from = (t: string) => {
    const preds: Array<(r: Row) => boolean> = []
    const q: any = { select: () => q, order: () => q, is: () => q, or: () => q, in: () => q, neq: () => q }
    q.eq = (k: string, v: unknown) => (preds.push((r) => r[k] === v), q)
    q.gte = (k: string, v: string) => (preds.push((r) => n(r[k]) >= n(v)), q)
    q.gt = (k: string, v: string) => (preds.push((r) => n(r[k]) > n(v)), q)
    q.lte = (k: string, v: string) => (preds.push((r) => n(r[k]) <= n(v)), q)
    q.range = async (a: number, b: number) => ({ data: (t === view ? rows : []).filter((r) => preds.every((p) => p(r))).slice(a, b + 1).map((r) => ({ ...r })), error: null })
    return q
  }
  return { from } as any
}
const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({ orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null, timeZone: NY, weekStartDay: 1, ...over })
const door = (id: string, knocked_at: string) => ({ org_id: 'o1', knock_id: id, knocked_at, rep: 'Ann', disposition: 'x', source: 'app', user_id: 'u1' })
const run = (rows: Row[], over: Partial<ReportSpec>, c = ctx()) => {
  const p = parseSpec({ dataset: 'canvass_doors', date: { preset: 'all' }, ...over })
  if (!p.ok) throw new Error(p.error)
  return runReport(db('rpt_canvass_doors', rows), c, p.spec)
}
const groups = async (rows: Row[], over: Partial<ReportSpec>, c = ctx()) => Object.fromEntries((await run(rows, over, c)).rows.map((r) => [r.group, r.value]))

const EVENINGS = [
  door('a', '2026-11-01T00:30:00Z'), // Oct 31, 8:30 PM (EDT)
  door('b', '2026-11-01T04:30:00Z'), // Nov 1, 12:30 AM (EDT), hours before the clocks go back
  door('c', '2026-12-01T04:59:00Z'), // Nov 30, 11:59 PM (EST)
  door('d', '2027-03-01T04:30:00Z'), // Feb 28, 11:30 PM (EST)
  door('e', '2027-04-01T03:30:00Z'), // Mar 31, 11:30 PM (EDT)
]

it('an evening record belongs to that evening\u2019s month, in November and in March', async () => {
  expect(await groups(EVENINGS, { groupBy: '@month' })).toEqual({ '2026-10': 1, '2026-11': 2, '2027-02': 1, '2027-03': 1 })
  expect(await groups(EVENINGS.slice(0, 1), { groupBy: '@month' }, ctx({ timeZone: 'America/Los_Angeles' }))).toEqual({ '2026-10': 1 })
})

it('weeks start on the company\u2019s day, across both clock changes', async () => {
  // Sun Nov 1 2026 and Sun Mar 14 2027 are the clock changes.
  const rows = [door('a', '2026-11-02T04:30:00Z'), door('b', '2026-11-02T05:30:00Z'), door('c', '2027-03-14T04:30:00Z'), door('d', '2027-03-15T03:30:00Z'), door('e', '2027-03-15T04:30:00Z')]
  expect(await groups(rows, { groupBy: '@week' })).toEqual({ '2026-10-26': 1, '2026-11-02': 1, '2027-03-08': 2, '2027-03-15': 1 })
  expect(await groups(rows, { groupBy: '@week' }, ctx({ weekStartDay: 0 }))).toEqual({ '2026-11-01': 2, '2027-03-07': 1, '2027-03-14': 2 })
})

it('a day has 25 hours in November and 23 in March', () => {
  const hours = (d: string) => (Date.parse(instantBounds(d, NY).end) + 1 - Date.parse(instantBounds(d, NY).start)) / 3600000
  expect([hours('2026-11-01'), hours('2027-03-14'), hours('2026-12-01')]).toEqual([25, 23, 24])
})

it('date filters: this year, the last days and typed dates are company days', () => {
  const eve = new Date('2027-01-01T02:00:00Z') // still Dec 31 in New York
  expect(periodYmd({ preset: 'ytd' }, NY, eve)).toEqual({ start: '2026-01-01', end: null })
  expect(dateBounds('canvass_doors', { preset: 'ytd' }, NY, eve).start).toBe('2026-01-01T05:00:00.000Z')
  expect(dateBounds('payments', { preset: '30d' }, NY, eve).start).toBe('2026-12-01')
  expect(dateBounds('canvass_doors', { preset: 'custom', start: '2026-10-01', end: '2026-11-01' }, NY)).toEqual({ start: '2026-10-01T04:00:00.000Z', end: '2026-11-02T04:59:59.999Z' })
})

it('a month or week opened from the chart holds exactly what it counted', async () => {
  const now = new Date()
  const rows = Array.from({ length: 24 * 45 }, (_, i) => door(`r${i}`, new Date(now.getTime() - i * 3600000).toISOString()))
  for (const groupBy of ['@month', '@week'] as const) for (const weekStartDay of [0, 1]) {
    const c = ctx({ weekStartDay })
    const counted = await run(rows, { groupBy, date: { preset: '30d' } }, c)
    for (const g of counted.rows) {
      const opened = await run(rows, { mode: 'rows', date: { preset: 'custom', ...periodDays(String(g.group), groupBy, periodYmd({ preset: '30d' }, NY)) } }, c)
      expect([g.group, opened.matched]).toEqual([g.group, g.value])
    }
  }
})

it('a list and its file show the company\u2019s day and time', async () => {
  const r = await run(EVENINGS.slice(0, 1), { mode: 'rows' })
  expect(r.rows[0].knocked_at).toBe('2026-10-31 20:30')
  expect(resultToCsv(r)).toContain('2026-10-31 20:30')
})

it('a day typed as a filter means that whole company day', async () => {
  const count = async (op: 'eq' | 'gt' | 'gte' | 'lte') => (await run(EVENINGS.slice(0, 3), { mode: 'rows', filters: [{ column: 'knocked_at', op, value: '2026-11-01' }] })).matched
  expect([await count('eq'), await count('gt'), await count('gte'), await count('lte')]).toEqual([1, 1, 2, 2])
})

it('the month still running is the company\u2019s', () => {
  const eve = new Date('2026-12-01T03:00:00Z')
  expect(currentPeriodKey('@month', { timeZone: NY, weekStartDay: 1 }, eve)).toBe('2026-11')
  expect(currentPeriodKey('@week', { timeZone: NY, weekStartDay: 0 }, new Date('2027-03-15T03:00:00Z'))).toBe('2027-03-14')
})

it('every date a report groups by is known to be a day or an instant', () => {
  for (const d of Object.values(DATASETS)) expect([d.key, !!d.dateColumnIsDay]).toEqual([d.key, isDayColumn(d.dateColumn)])
})

it('supplier orders: the default delivery day is judged by the company\u2019s today', () => {
  expect(defaultDeliveryDate('2026-11-02', '2026-11-01')).toBe('2026-11-01')
  expect(defaultDeliveryDate('2026-11-02', '2026-11-02')).toBeNull()
  expect(defaultDeliveryDate('2027-03-15', '2027-03-14')).toBe('2027-03-14')
  // 9 PM on Nov 1 in New York is already Nov 2 for the server.
  const view = (now: string) => buildSupplierOrdersView({ scheduledDate: '2026-11-02', suppliers: [], orders: [], sends: [], lines: [], trades: [], tradeOverrides: [], overrides: [], jobStatus: 'scheduled' } as never, new Date(now), NY).defaultDeliveryDate
  expect(view('2026-11-02T02:00:00Z')).toBe('2026-11-01')
  expect(view('2026-11-02T06:00:00Z')).toBeNull()
})
