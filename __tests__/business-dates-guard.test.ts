/**
 * Guard for the off-by-one-day bugs (2026-12-23 audit: H3, M2, M3). Two patterns, both shrink-only:
 *  1. `toISOString().slice(0, 10)` / `.split('T')[0]` is the UTC day. A business date ("today", a sale date, a payment date) comes
 *     from `orgTodayYmd` (server with an org) or `todayYmd` (lib/timezone.ts); a local calendar Date uses `ymdOfLocalDate`.
 *  2. `new Date('2026-12-24')` is UTC midnight, which reads as the 23rd in the US. Parse with `parseDateValue`, print with lib/format.
 */
import fs from 'fs'
import path from 'path'

const ROOT = path.join(__dirname, '..')
const ISO_DAY = /toISOString\(\)\??\s*\.\s*(?:slice\(\s*0,\s*10\s*\)|split\(\s*['"]T['"]\s*\)|substring\(\s*0,\s*10\s*\)|substr\(\s*0,\s*10\s*\))/g
/** Names that hold a YYYY-MM-DD (the `date` columns, and the usual variable names for one). */
const DATE_ONLY_NAME =
  '(?:sale_date|install_date|installDate|est_completion_date|scheduled_date|scheduledDate|scheduled_pay_date|pay_date|payDate|effective_from|effective_to|start_date|end_date|due_date|due_on|due_at|issued_at|paid_on|bill_date|booked_for|week_ending|work_date|incurred_on|log_date|line_date|materials_eta|materialsEta|ntp_date|originalContractDate|original_contract_date|event_date|service_date|delivery_date|\\w*[Yy]md)'
const DATE_ONLY_PARSE = new RegExp(`new Date\\(\\s*(?:['"\`]\\d{4}-\\d{2}-\\d{2}['"\`]|(?:[\\w$]+\\??\\.)*${DATE_ONLY_NAME})\\s*\\)`, 'g')

/** file -> [how many, why it is not a business date]. Lower the number when you remove one; a new one needs a reason here. */
const ALLOWED_ISO: Record<string, [number, string]> = {
  'app/api/admin/comp-plan-overlays/route.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'app/api/admin/comp-rates/route.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'app/api/admin/employee-agreements/route.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'app/api/commissions/weekly/route.ts': [2, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'app/api/cron/storm-opportunity-alerts/route.ts': [1, 'retention / look-back window, a day either way is harmless'],
  'app/api/cron/weather-refresh/route.ts': [2, 'NOAA report day is the stored UTC key; moving it would duplicate cached storms (and a retention cutoff)'],
  'app/api/cron/weather-swaths-ingest/route.ts': [1, 'retention / look-back window, a day either way is harmless'],
  'components/ops/PurchaseOrdersCard.tsx': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'components/project-tools/ScheduleCard.tsx': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'components/quotes/PriceApprovalCard.tsx': [1, 'fallback only when the company zone string is invalid'],
  'components/schedule/AllWorkCalendar.tsx': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'components/time/TimeWeekClient.tsx': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/calendar/microsoft-calendar.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/canvass-pin-scheduling.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/checkup-booking.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'lib/comp-plan-defaults.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/dispatch-week.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/external-pay-records.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'lib/insurance-call-booking.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/invoice-lines.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'lib/job-labor-db.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/job-schedule.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/management-comp-overlay.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'lib/nc-onemap-imagery.ts': [1, 'external imagery timestamp, not a business day'],
  'lib/payroll-recurring-commission.ts': [1, 'retention / look-back window, a day either way is harmless'],
  'lib/payroll-week-schedule.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/portal/data.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/portal/job-stages.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/quickbooks/mapping.ts': [1, 'round-trip check that a typed YYYY-MM-DD is a real day'],
  'lib/quickbooks/sweep.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/reporting/run.ts': [1, 'report week buckets (UTC); timestamp grouping by company zone is a follow-up'],
  'lib/reporting/scheduled.ts': [1, 'once-a-day send key, compared with the UTC last_sent_at'],
  'lib/service-packages.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/service-plans.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/supplier-orders.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/time-tracking-db.ts': [2, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/time-tracking.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
  'lib/usgs-3dep.ts': [1, 'external imagery timestamp, not a business day'],
  'lib/weather-storage.ts': [1, 'retention / look-back window, a day either way is harmless'],
  'lib/weekly-payroll/cutoff.ts': [1, 'calendar arithmetic on a YYYY-MM-DD anchored in UTC (no clock involved)'],
}
const ALLOWED_PARSE: Record<string, [number, string]> = {
  'lib/customer-messages-db.ts': [1, 'guarded: a YYYY-MM-DD returns early, only a timestamp is parsed'],
}

function files(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) return ['__tests__', 'node_modules', 'test-helpers'].includes(e.name) ? [] : files(rel)
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [rel] : []
  })
}

function found(re: RegExp): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of ['app', 'components', 'lib'].flatMap(files)) {
    if (file === 'lib/timezone.ts') continue
    const n = fs.readFileSync(path.join(ROOT, file), 'utf8').match(re)?.length ?? 0
    if (n) out[file] = n
  }
  return out
}

const counts = (a: Record<string, [number, string]>) => Object.fromEntries(Object.entries(a).map(([f, [n]]) => [f, n]))
const hits = (re: RegExp, s: string) => new RegExp(re.source).test(s)

describe('business dates', () => {
  test('the guard matches the exact bugs it guards, and not the fixes', () => {
    for (const bad of ["new Date().toISOString().split('T')[0]", 'date.toISOString().slice(0, 10)', 'x.toISOString()\n  .substring(0,10)']) expect(hits(ISO_DAY, bad)).toBe(true)
    for (const bad of ["new Date('2026-12-24')", 'new Date(contract.est_completion_date)', 'new Date(project?.install_date)', 'new Date(dueYmd)']) expect(hits(DATE_ONLY_PARSE, bad)).toBe(true)
    for (const ok of ['new Date().toISOString()', 'new Date(`${ymd}T12:00:00`)', 'new Date(created_at)', 'parseDateValue(install_date)']) {
      expect(hits(ISO_DAY, ok) || hits(DATE_ONLY_PARSE, ok)).toBe(false)
    }
  })
  test('no new UTC-day slicing', () => expect(found(ISO_DAY)).toEqual(counts(ALLOWED_ISO)))
  test('no new date-only parsing as UTC midnight', () => expect(found(DATE_ONLY_PARSE)).toEqual(counts(ALLOWED_PARSE)))
})
