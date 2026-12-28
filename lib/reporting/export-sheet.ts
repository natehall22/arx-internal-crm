/** A report's result as a sheet for the one spreadsheet writer (lib/xlsx-export.ts): the CSV's rows, in its order, with types. */
import { dayText, filterText, periodText } from '@/components/reports/format'
import { columnOf, DATASETS } from '@/lib/reporting/catalog'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import { periodYmd } from '@/lib/reporting/report-spec'
import { cutNote, type ReportResult } from '@/lib/reporting/run'
import type { ExportSheet, ExportValue } from '@/lib/xlsx-export'

/** "Last 30 days: Nov 28, 2026 to Dec 28, 2026": a file is read later, when "last 30 days" means nothing. */
function datesText(date: ReportSpec['date'], timeZone: string): string {
  const { label } = periodText(date)
  const { start, end } = periodYmd(date, timeZone)
  if (date.preset === 'custom' || !start) return label
  return `${label}: ${dayText(start)}${end ? ` to ${dayText(end)}` : ' onward'}`
}

export function reportSheet(result: ReportResult, spec: ReportSpec, head: { file: string; title: string; company?: string | null }, timeZone: string): ExportSheet {
  const ds = DATASETS[spec.dataset]
  const summary = spec.mode === 'summary'
  const columns = result.columns.map((c) => ({ label: c.label, type: summary && spec.metric.kind === 'rate' && c.key === 'value' ? 'percent' : c.type }))
  // Totals only where the screen has them: a summary's when the sheet holds every group, a list's money columns.
  const whole = !result.truncated && result.matched === result.rows.length
  const added = (key: string) => (result.rows.every((r) => r[key] === null || r[key] === undefined) ? null : Math.round(result.rows.reduce((s, r) => s + (Number(r[key]) || 0), 0) * 100) / 100)
  const totals: ExportValue[] = result.columns.map((c) => {
    if (!summary) return c.type === 'money' ? added(c.key) : null
    if (c.key === 'value') return spec.metric.kind === 'sum' || spec.metric.kind === 'count' ? result.summary?.value ?? null : null
    return whole && (c.key === 'rows' || c.key.startsWith('sum_')) ? added(c.key) : null
  })
  const some = result.rows.length > 0 && totals.some((v) => v !== null)
  if (some && totals[0] === null) totals[0] = !summary && !whole ? `Total of ${result.rows.length.toLocaleString('en-US')} shown` : 'Total'
  return {
    ...head,
    dates: datesText(spec.date, timeZone),
    filters: spec.filters.map((f) => filterText(f, columnOf(ds, f.column), spec.dataset)),
    columns,
    rows: result.rows.map((r) => result.columns.map((c) => r[c.key] ?? null)),
    totals: some ? totals : null,
    notes: [result.note, cutNote(result)],
  }
}
