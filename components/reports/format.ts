/** How reports write their values on screen. Display only: the numbers, the CSV and the saved specs are untouched. */
import type { DatasetColumn } from '@/lib/reporting/catalog'
import type { DatePreset, ReportFilter, ReportSpec } from '@/lib/reporting/report-spec'

export const PERIODS: ReadonlyArray<{ value: DatePreset; label: string; phrase: string }> = [
  { value: '7d', label: 'Last 7 days', phrase: 'in the last 7 days' },
  { value: '30d', label: 'Last 30 days', phrase: 'in the last 30 days' },
  { value: '90d', label: 'Last 90 days', phrase: 'in the last 90 days' },
  { value: 'ytd', label: 'This year', phrase: 'this year' },
  { value: 'all', label: 'All time', phrase: 'yet' },
]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-09-21…" → "Sep 21, 2026". The same calendar day the value holds (no time-zone math); anything else is left as it is. */
export function dayText(v: unknown): string {
  const s = String(v)
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  return m && MONTHS[Number(m[2]) - 1] ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : s
}

/** A column label in sentence case ("Total Sale amount" → "Total sale amount"); short all-capital words (ACV) stay. */
export function sentence(label: string): string {
  return label.split(' ').map((w, i) => (i === 0 || (w.length > 1 && w === w.toUpperCase()) ? w : w.toLowerCase())).join(' ')
}

export function periodText(date: ReportSpec['date']): { label: string; phrase: string } {
  if (date.preset === 'custom') {
    const label = date.start && date.end ? `${dayText(date.start)} to ${dayText(date.end)}` : date.start ? `Since ${dayText(date.start)}` : date.end ? `Up to ${dayText(date.end)}` : 'All time'
    return { label, phrase: 'in these dates' }
  }
  return PERIODS.find((p) => p.value === date.preset) ?? PERIODS[PERIODS.length - 1]
}

export function fmt(v: unknown, type: string): string {
  if (v === null || v === undefined) return ''
  if (type === 'money') return Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  if (type === 'date') return dayText(v)
  if (type === 'bool') return v ? 'Yes' : 'No'
  if (type === 'percent') return `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`
  if (typeof v === 'number') return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return String(v)
}

/** Short money / number for a chart's axis: $1.2M, $40K, 250. */
export function compact(n: number, money: boolean): string {
  const t = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.abs(n))
  return `${n < 0 ? '−' : ''}${money ? '$' : ''}${t}`
}

/** A group's name as people say it: month and week keys as dates, "(none)" as "Not set". */
export function groupText(raw: unknown, groupBy: string | null | undefined): string {
  const s = String(raw)
  if (s === '(none)') return 'Not set'
  if (groupBy === '@month') {
    const m = /^(\d{4})-(\d{2})$/.exec(s)
    if (m && MONTHS[Number(m[2]) - 1]) return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`
  }
  if (groupBy === '@week') return dayText(s)
  return s
}

const WORDS: Record<ReportFilter['op'], string> = { eq: 'is', neq: 'is not', gt: 'over', gte: 'at least', lte: 'at most', contains: 'contains', is_true: 'Yes', is_false: 'No' }

/** One active filter in plain words, e.g. "Balance due over $0.00", "Status is not cancelled". */
export function filterText(f: ReportFilter, col: DatasetColumn | undefined): string {
  const label = col?.label ?? f.column
  if (f.op === 'is_true' || f.op === 'is_false') return `${label}: ${WORDS[f.op]}`
  // "Completed since 2000" is how a template says "has a completed date".
  if (col?.type === 'date' && f.op === 'gte' && String(f.value) === '2000-01-01') return `Has a ${label.toLowerCase()} date`
  if (f.value === '' || f.value === null || f.value === undefined) return `${label} ${f.op === 'neq' ? 'is set' : 'is not set'}`
  const value = col?.type === 'money' || col?.type === 'date' ? fmt(f.value, col.type) : String(f.value)
  return `${label} ${WORDS[f.op]} ${value}`
}

/** Every month or week key from the first to the last, so a chart over time has no silently missing period. */
export function timeKeys(keys: string[], groupBy: '@month' | '@week'): string[] {
  const dated = keys.filter((k) => /^\d{4}-\d{2}/.test(k)).sort()
  if (dated.length < 2) return keys
  const out: string[] = []
  const d = new Date(`${dated[0]}${groupBy === '@month' ? '-01' : ''}T00:00:00Z`)
  for (let k = dated[0]; k <= dated[dated.length - 1] && out.length < 1000; k = d.toISOString().slice(0, groupBy === '@month' ? 7 : 10)) {
    out.push(k)
    if (groupBy === '@month') d.setUTCMonth(d.getUTCMonth() + 1)
    else d.setUTCDate(d.getUTCDate() + 7)
  }
  return [...out, ...keys.filter((k) => !dated.includes(k))]
}
