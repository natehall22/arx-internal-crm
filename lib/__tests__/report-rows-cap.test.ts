/** @jest-environment node */
/** A file or email holds every row up to the engine's cap, and says so when it could not; later-dated rows are flagged. */
import { cutNote, resultToCsv, runReport, type ReportContext } from '@/lib/reporting/run'
import { parseSpec, type ReportSpec } from '@/lib/reporting/report-spec'

const ctx: ReportContext = { orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null }

/** A view of `n` door knocks, read in pages like the real one. */
const admin = (n: number, day = '2026-01-05') => {
  const all = Array.from({ length: n }, (_, i) => ({ knock_id: `k${i}`, knocked_at: `${day}T12:00:00Z`, rep: 'Ann', user_id: 'u2' }))
  const q: any = {}
  for (const m of ['select', 'eq', 'gte', 'lte', 'in', 'order']) q[m] = () => q
  q.range = async (from: number, to: number) => ({ data: all.slice(from, to + 1), error: null })
  return { from: () => q } as never
}
// What CSV and Save send for an opened row: no limit of its own, so the parser gives the engine's cap.
const opened = (parseSpec({ dataset: 'canvass_doors', mode: 'rows', metric: { kind: 'count' }, date: { preset: 'all' } }) as { spec: ReportSpec }).spec
const lines = async (n: number) => resultToCsv(await runReport(admin(n), ctx, opened)).split('\n')

it('an opened week of 487 doors is all in the file', async () => {
  const csv = await lines(487)
  expect(csv).toHaveLength(488)
  expect(csv.join('\n')).not.toContain('Cut short')
})

it('2,669 doors: the file holds 2,000 and says so', async () => {
  const csv = await lines(2669)
  expect(csv).toHaveLength(2002)
  expect(csv[2001]).toBe('"Cut short: only 2,000 of 2,669 rows are here."')
  expect(cutNote(await runReport(admin(2669), ctx, opened))).toBe('Cut short: only 2,000 of 2,669 rows are here.')
})

it('says when some records are dated after today', async () => {
  expect((await runReport(admin(3), ctx, opened)).future).toBeUndefined()
  expect((await runReport(admin(3, '2999-01-01'), ctx, opened)).future).toBe(true)
})
