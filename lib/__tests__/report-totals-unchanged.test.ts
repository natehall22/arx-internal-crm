/**
 * Every starter report's numbers over one fixed set of records, pinned. The layout work (2026-12-28) changed labels and
 * screens only: the snapshot was written from the code BEFORE it. Labels are left out on purpose; numbers and groups are not.
 */
import { parseSpec } from '@/lib/reporting/report-spec'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'
import { fakeReportDb as db, reportFixtures as fixtures } from '@/lib/test-helpers/report-fixtures'

const ctx: ReportContext = { orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null }

it('every report gives the same numbers as before', async () => {
  const tables = fixtures()
  const all: Record<string, unknown> = {}
  for (const t of REPORT_TEMPLATES) {
    const parsed = parseSpec({ ...t.spec, date: { preset: 'all' } })
    if (!parsed.ok) throw new Error(`${t.key}: ${parsed.error}`)
    try {
      const r = await runReport(db(tables), ctx, parsed.spec)
      all[t.key] = { matched: r.matched, total: r.summary?.value ?? null, rows: r.rows.map((x) => r.columns.map((c) => x[c.key] ?? null)) }
    } catch (e) {
      all[t.key] = { error: (e as Error).message }
    }
  }
  expect(all).toMatchSnapshot()
})
