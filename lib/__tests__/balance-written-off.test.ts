/** "Balance due" follows the one paid-in-full rule: a balance an owner wrote off is not owed, on the tile or in Balance by age. */
import { parseSpec } from '@/lib/reporting/report-spec'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'
import { fakeReportDb as db, reportFixtures } from '@/lib/test-helpers/report-fixtures'

const ctx: ReportContext = { orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null }
const run = async (tables: ReturnType<typeof reportFixtures>, over: object = {}) => {
  const parsed = parseSpec({ ...REPORT_TEMPLATES.find((t) => t.key === 'ar-aging')!.spec, date: { preset: 'all' }, ...over })
  if (!parsed.ok) throw new Error(parsed.error)
  return runReport(db(tables), ctx, parsed.spec)
}

it('takes a written-off job out of the total and its age group; a legacy flag with no owner on it stays owed', async () => {
  const tables = reportFixtures()
  const before = await run(tables)
  const owing = (tables.rpt_jobs as Record<string, unknown>[]).find((r) => Number(r.balance_due) > 0)!
  const job = (by: string | null) => ({ id: owing.job_id, org_id: 'o1', status: 'collected', sale_amount: owing.sale_amount, allow_close_with_balance: true, close_balance_by: by, billing_mode: null, dealer_fee_amount: null })
  const jobs = (tables as Record<string, unknown[]>).production_jobs ?? []
  const withJob = (by: string | null) => ({ ...tables, production_jobs: [...jobs.filter((j) => (j as { id: string }).id !== owing.job_id), job(by)] }) as never

  expect((await run(withJob(null))).summary!.value).toBe(before.summary!.value)
  const after = await run(withJob('owner-1'))
  expect(after.summary!.value).toBeCloseTo(before.summary!.value - Number(owing.balance_due), 2)
  // The list behind it agrees, whichever way the balance is filtered.
  const list = await run(withJob('owner-1'), { mode: 'rows', groupBy: null })
  expect(list.rows.map((r) => r.balance_due).reduce((s: number, v) => s + Number(v), 0)).toBeCloseTo(after.summary!.value, 2)
  const paid = await run(withJob('owner-1'), { mode: 'rows', groupBy: null, filters: [{ column: 'balance_due', op: 'eq', value: '0' }] })
  expect(paid.matched).toBeGreaterThan(0)
})
