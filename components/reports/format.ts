/** How reports write their values on screen. Display only: the numbers, the CSV and the saved specs are untouched. */
import { DEFAULT_SCHEDULE_WEEK_START } from '@/lib/crew-day'
import { weekStartOf } from '@/lib/dispatch-week'
import { addDaysYmd, ymdInZone } from '@/lib/payroll-week-schedule'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { JOB_COST_TYPE_LABELS } from '@/lib/job-cost-ledger'
import { materialsStatusLabel } from '@/lib/job-materials-state'
import type { DatasetColumn } from '@/lib/reporting/catalog'
import { statusMeta, type StatusDomain } from '@/lib/status'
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
  // "Total Total cost" (a sum of a column already called a total) says it once.
  return label.replace(/^Total total /i, 'Total ').split(' ').map((w, i) => (i === 0 || (w.length > 1 && w === w.toUpperCase()) ? w : w.toLowerCase())).join(' ')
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

/** Headline numbers (tiles, chart labels): whole dollars. The table keeps the cents. */
export function fmtShort(v: unknown, type: string): string {
  if (type !== 'money' || v === null || v === undefined) return fmt(v, type)
  return Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
}

/** The company's calendar as the reports count by it (GET /api/reports/run sends it). */
export type ReportClock = { timeZone: string; weekStartDay: number }
export const reportClock = (m: { timeZone?: string; weekStartDay?: number } | null | undefined): ReportClock => ({ timeZone: m?.timeZone ?? DEFAULT_TIMEZONE, weekStartDay: m?.weekStartDay ?? DEFAULT_SCHEDULE_WEEK_START })

/** The month or week key that is still running, in the company's days and weeks (the same buckets the runner groups by). */
export function currentPeriodKey(groupBy: '@month' | '@week', clock: ReportClock, now = new Date()): string {
  const today = ymdInZone(now, clock.timeZone)
  return groupBy === '@month' ? today.slice(0, 7) : weekStartOf(today, clock.weekStartDay)
}

/** The first and last day of a month or week key, trimmed to the report's own period. */
export function periodDays(key: string, groupBy: '@month' | '@week', bounds: { start: string | null; end: string | null }): { start: string; end: string } {
  const start = groupBy === '@month' ? `${key}-01` : key
  // 31 days past the 1st is always in the next month.
  const end = addDaysYmd(groupBy === '@month' ? `${addDaysYmd(start, 31).slice(0, 7)}-01` : addDaysYmd(start, 7), -1)
  const { start: from, end: to } = bounds
  return { start: from && from > start ? from : start, end: to && to < end ? to : end }
}

/** The name under a month or week column: "Sep", "Nov 9"; January also says its year on a second line. */
export function shortPeriod(key: string, groupBy: string | null | undefined): string {
  if (groupBy === '@week') return dayText(key).replace(/, \d{4}$/, '')
  const month = groupText(key, '@month')
  return /-01$/.test(key) ? month.replace(/ 20/, '\n’') : month.slice(0, 3)
}

/** The earlier period's figure as /api/reports/run sends it (lib/reporting/compare.ts works out the dates). */
export type Previous = { value: number | null; records: number; truncated: boolean; from: string; to: string; name: string; groups?: Record<string, number> }

/** The ONE up-or-down rule for a total: nothing is claimed when either read was cut short, or there was nothing to compare with. */
export function againstEarlier(now: number, then: Previous | null | undefined, type: string, cut: boolean, opts: { lowerIsBetter?: boolean; neutral?: boolean; /** false = the period's name only, without its figure. */ amount?: boolean } = {}) {
  const { amount = true, ...rest } = opts
  if (!then || then.truncated || cut) return {}
  if (then.records === 0 || then.value === null) return { hint: 'No earlier data to compare' }
  return { compare: { current: now, previous: then.value, vs: amount ? `vs ${then.name} (${fmtShort(then.value, type)})` : `vs ${then.name}`, words: true, ...rest } }
}

/** Short money / number for a chart's axis: $1.2M, $40K, 250. */
export function compact(n: number, money: boolean): string {
  const t = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.abs(n))
  return `${n < 0 ? '−' : ''}${money ? '$' : ''}${t}`
}

/** Columns that store codes ("in_progress"), not words. Names, addresses and numbers are never touched. */
const CODE_COLUMNS = new Set([
  'status', 'job_status', 'materials_status', 'permit_status', 'cost_type', 'job_type', 'payment_method', 'payment_type', 'method', 'funding_status',
  'source', 'job_source', 'disposition', 'canvass_disposition', 'appointment_type', 'pipeline_stage', 'stage', 'inspection_outcome', 'outcome',
  'agreement_type', 'participant_role', 'period_status', 'entry', 'work_type', 'trade', 'measure_source', 'truth_source', 'confidence', 'skip_reason',
])
/** Whose status it is, so it reads the same as on that screen (lib/status.ts, which takes job words from lib/job-status.ts). */
const STATUS_DOMAINS: Record<string, StatusDomain> = {
  'jobs.status': 'job', 'leads.status': 'lead', 'opportunities.status': 'opportunity', 'invoices.status': 'invoice', 'appointments.status': 'appointment',
}

/** A stored value in plain words; anything that is not a code comes back as it is. */
export function codeText(dataset: string, column: string | null | undefined, v: unknown): string {
  const s = String(v)
  if (!column || !CODE_COLUMNS.has(column) || !/^[a-z][a-z0-9]*([_-][a-z0-9]+)*$/.test(s)) return s
  if (column === 'materials_status') return materialsStatusLabel(s) ?? statusMeta('job', s).label
  if (column === 'cost_type' && s in JOB_COST_TYPE_LABELS) return JOB_COST_TYPE_LABELS[s as keyof typeof JOB_COST_TYPE_LABELS]
  const domain = STATUS_DOMAINS[`${dataset}.${column}`] ?? (column === 'job_status' ? 'job' : column === 'permit_status' ? 'permit' : null)
  const words = domain ? statusMeta(domain, s).label : s.replace(/[_-]/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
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
export function filterText(f: ReportFilter, col: DatasetColumn | undefined, dataset = ''): string {
  const label = col?.label ?? f.column
  if (f.op === 'is_true' || f.op === 'is_false') return `${label}: ${WORDS[f.op]}`
  // "Completed since 2000" is how a template says "has a completed date".
  if (col?.type === 'date' && f.op === 'gte' && String(f.value) === '2000-01-01') return `Has a ${label.toLowerCase()} date`
  if (f.value === '' || f.value === null || f.value === undefined) return `${label} ${f.op === 'neq' ? 'is set' : 'is not set'}`
  const value = col?.type === 'money' || col?.type === 'date' ? fmt(f.value, col.type) : codeText(dataset, f.column, f.value)
  return `${label} ${WORDS[f.op]} ${value}`
}

/** "Nov 1 to 26", with years only where they are not this one. */
export function rangeText(from: string, to: string, now = new Date(), timeZone = DEFAULT_TIMEZONE): string {
  const year = ymdInZone(now, timeZone).slice(0, 4)
  const short = (d: string) => dayText(d).replace(/, \d{4}$/, '')
  const a = from.slice(0, 4)
  const b = to.slice(0, 4)
  if (a !== b) return `${dayText(from)} to ${dayText(to)}`
  const days = from === to ? short(from) : `${short(from)} to ${from.slice(0, 7) === to.slice(0, 7) ? Number(to.slice(8, 10)) : short(to)}`
  return a === year ? days : `${days}, ${a}`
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
