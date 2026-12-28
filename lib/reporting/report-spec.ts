import { DATASETS, DATASET_KEYS, columnOf, type DatasetKey } from '@/lib/reporting/catalog'
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { zonedInstant } from '@/lib/timezone'

export type DatePreset = '7d' | '30d' | '90d' | 'ytd' | 'all' | 'custom'
export type FilterOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lte' | 'contains' | 'is_true' | 'is_false'

export type ReportFilter = { column: string; op: FilterOp; value?: string | number | null }

export type ReportMetric =
  | { kind: 'count' }
  | { kind: 'sum' | 'avg'; column: string }
  /** share of rows where `column` (a yes/no column) is true — e.g. sold %, sit % */
  | { kind: 'rate'; column: string }

export type ReportSpec = {
  dataset: DatasetKey
  mode: 'summary' | 'rows'
  /** Column key, or '@month' / '@week' to group the dataset's date column. */
  groupBy?: string | null
  metric: ReportMetric
  date: { preset: DatePreset; start?: string | null; end?: string | null }
  filters: ReportFilter[]
  /** Summary + 'sum' only: more money / number columns totalled beside the main one for the same groups (e.g. billed AND collected per month). */
  alsoSum?: string[]
  /** Summary + 'sum' only: ratio keys from the dataset's `ratios` (e.g. 'margin'), one column each; blank when the denominator is 0. */
  alsoRatio?: string[]
  sortDesc?: boolean
  /** Rows mode: column to sort by. Summary mode: '@group' sorts the groups by name. */
  sortBy?: string | null
  limit?: number
}

export const MAX_ROWS_SCANNED = 50000
export const MAX_ROWS_RETURNED = 2000

const OPS: FilterOp[] = ['eq', 'neq', 'gt', 'gte', 'lte', 'contains', 'is_true', 'is_false']

/** Normalises untrusted JSON into a ReportSpec, or returns why not. Column names are checked against the catalog. */
export function parseSpec(input: unknown): { ok: true; spec: ReportSpec } | { ok: false; error: string } {
  const b = (input ?? {}) as Record<string, any>
  if (!DATASET_KEYS.includes(b.dataset)) return { ok: false, error: 'Unknown dataset' }
  const ds = DATASETS[b.dataset as DatasetKey]
  const mode = b.mode === 'rows' ? 'rows' : 'summary'

  const groupBy = typeof b.groupBy === 'string' && b.groupBy ? b.groupBy : null
  if (groupBy && groupBy !== '@month' && groupBy !== '@week' && !columnOf(ds, groupBy)) return { ok: false, error: 'Unknown group-by column' }

  const m = b.metric ?? { kind: 'count' }
  let metric: ReportMetric
  if (m.kind === 'sum' || m.kind === 'avg') {
    const col = columnOf(ds, String(m.column))
    if (!col || (col.type !== 'money' && col.type !== 'number')) return { ok: false, error: 'That column cannot be added up' }
    metric = { kind: m.kind, column: col.key }
  } else if (m.kind === 'rate') {
    const col = columnOf(ds, String(m.column))
    if (!col || col.type !== 'bool') return { ok: false, error: 'A rate needs a yes/no column' }
    metric = { kind: 'rate', column: col.key }
  } else metric = { kind: 'count' }

  // Extra totals beside a 'sum' metric: only real money / number columns, never the main one, never twice.
  const alsoSum: string[] = []
  if (metric.kind === 'sum' && Array.isArray(b.alsoSum)) {
    for (const k of b.alsoSum.slice(0, 8)) {
      const col = columnOf(ds, String(k))
      if (!col || (col.type !== 'money' && col.type !== 'number')) return { ok: false, error: 'That column cannot be added up' }
      if (col.key !== metric.column && !alsoSum.includes(col.key)) alsoSum.push(col.key)
    }
  }

  const alsoRatio: string[] = []
  if (metric.kind === 'sum' && Array.isArray(b.alsoRatio)) {
    for (const k of b.alsoRatio.slice(0, 4)) {
      if (!(ds.ratios ?? []).some((r) => r.key === String(k))) return { ok: false, error: 'Unknown ratio' }
      if (!alsoRatio.includes(String(k))) alsoRatio.push(String(k))
    }
  }

  const filters: ReportFilter[] = []
  for (const f of Array.isArray(b.filters) ? b.filters.slice(0, 12) : []) {
    const col = columnOf(ds, String(f?.column))
    if (!col || !OPS.includes(f?.op)) return { ok: false, error: 'Bad filter' }
    // Keep Postgres from ever seeing a cast it cannot do: ops must fit the column's type.
    const numeric = col.type === 'money' || col.type === 'number'
    const ok =
      f.op === 'contains' ? col.type === 'text'
      : f.op === 'is_true' || f.op === 'is_false' ? col.type === 'bool'
      : f.op === 'gt' || f.op === 'gte' || f.op === 'lte' ? numeric || col.type === 'date'
      : true
    if (!ok) return { ok: false, error: `That filter does not work on ${col.label}` }
    if (numeric && ['eq', 'neq', 'gt', 'gte', 'lte'].includes(f.op) && !Number.isFinite(Number(f.value))) return { ok: false, error: `${col.label} needs a number` }
    filters.push({ column: col.key, op: f.op, value: typeof f.value === 'number' ? f.value : f.value == null ? null : String(f.value).slice(0, 200) })
  }

  const presets: DatePreset[] = ['7d', '30d', '90d', 'ytd', 'all', 'custom']
  const preset: DatePreset = presets.includes(b.date?.preset) ? b.date.preset : '30d'
  const iso = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null)

  const limit = Math.min(Math.max(Number(b.limit) || MAX_ROWS_RETURNED, 1), MAX_ROWS_RETURNED)
  return {
    ok: true,
    spec: {
      dataset: b.dataset, mode, groupBy, metric, filters,
      ...(alsoSum.length ? { alsoSum } : {}),
      ...(alsoRatio.length ? { alsoRatio } : {}),
      date: { preset, start: iso(b.date?.start), end: iso(b.date?.end) },
      sortDesc: b.sortDesc !== false,
      sortBy: typeof b.sortBy === 'string' && (b.sortBy === '@group' || columnOf(ds, b.sortBy)) ? b.sortBy : null,
      limit,
    },
  }
}

/** One company day as exact instants, right on both clock-change days (23 and 25 hours). */
export function instantBounds(ymd: string, timeZone: string): { start: string; end: string } {
  return { start: zonedInstant(ymd, '00:00', timeZone).toISOString(), end: new Date(zonedInstant(addDaysYmd(ymd, 1), '00:00', timeZone).getTime() - 1).toISOString() }
}

/**
 * Exact `runReport` bounds for the company's calendar days `from`..`to` (inclusive): days for a day-dated view, else instants
 * through the time-zone database (right on both clock-change days). The ONE zone-aware range rule: the dashboard's week / month
 * (`cardBounds`) and the AI connector's date ranges both use it.
 */
export function zonedDayBounds(dataset: DatasetKey, from: string, to: string, timeZone: string): { start: string; end: string } {
  if (DATASETS[dataset].dateColumnIsDay) return { start: from, end: to }
  return { start: instantBounds(from, timeZone).start, end: instantBounds(to, timeZone).end }
}

/**
 * The company's calendar days a period covers (inclusive; null = open). "Last 30 days" = today and the 30 days before it, whole days,
 * so a month or week opened from a chart holds exactly the records that were counted in it. Pure.
 */
export function periodYmd(date: ReportSpec['date'], timeZone: string, now = new Date()): { start: string | null; end: string | null } {
  const today = ymdInZone(now, timeZone)
  switch (date.preset) {
    case '7d': return { start: addDaysYmd(today, -7), end: null }
    case '30d': return { start: addDaysYmd(today, -30), end: null }
    case '90d': return { start: addDaysYmd(today, -90), end: null }
    case 'ytd': return { start: `${today.slice(0, 4)}-01-01`, end: null }
    case 'custom': return { start: date.start ?? null, end: date.end ?? null }
    default: return { start: null, end: null }
  }
}

/** What the runner filters the dataset's date column by: those days, as days for a day-dated view, else as exact company-zone instants. */
export function dateBounds(dataset: DatasetKey, date: ReportSpec['date'], timeZone: string, now = new Date()): { start: string | null; end: string | null } {
  const { start, end } = periodYmd(date, timeZone, now)
  return { start: start && zonedDayBounds(dataset, start, start, timeZone).start, end: end && zonedDayBounds(dataset, end, end, timeZone).end }
}
