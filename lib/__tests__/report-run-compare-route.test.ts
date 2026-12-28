/** @jest-environment node */
/** `compare: true` runs the SAME report, for the SAME viewer, on the earlier dates. */
import { NextRequest } from 'next/server'

import { POST } from '@/app/api/reports/run/route'
import { runReport } from '@/lib/reporting/run'

jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ profile: { id: 'u1', org_id: 'o1', role: 'admin' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: jest.fn(async () => []) }))
jest.mock('@/lib/permissions', () => ({ canAccessReportsFromPermissionNames: () => true, canAccessJobBoardFromPermissionNames: () => true }))
jest.mock('@/lib/reporting/run', () => ({
  ReportAccessError: class extends Error {},
  buildReportContext: jest.fn(async () => ({ orgId: 'o1', canExport: true })),
  runReport: jest.fn(async (_a, _c, _s, opts) => ({ summary: { value: opts?.bounds ? 80 : 100 }, scanned: opts?.bounds ? 4 : 5, truncated: false, rows: [], columns: [] })),
  withBuilders: jest.fn(async (_a, ctx) => ctx),
  resultToCsv: () => '',
  visibleColumns: () => [],
}))

const post = (body: unknown) => POST(new NextRequest('http://x/api/reports/run', { method: 'POST', body: JSON.stringify(body) }))
const spec = { dataset: 'sales', mode: 'summary', groupBy: 'closer', metric: { kind: 'sum', column: 'amount' }, date: { preset: '30d' }, filters: [{ column: 'closer', op: 'eq', value: 'A' }] }

beforeEach(() => (runReport as jest.Mock).mockClear())

it('adds the earlier period from a second run with the same context and spec', async () => {
  const body = await (await post({ spec, compare: true })).json()
  expect(body.previous).toMatchObject({ value: 80, records: 4, truncated: false })
  const calls = (runReport as jest.Mock).mock.calls
  expect(calls).toHaveLength(2)
  expect(calls[1][1]).toBe(calls[0][1])
  expect(calls[1][2]).toBe(calls[0][2])
  expect(calls[1][3].bounds.end < new Date().toISOString()).toBe(true)
})

it('runs once when not asked, for CSV, and for all time', async () => {
  await post({ spec })
  await post({ spec, compare: true, format: 'csv' })
  await post({ spec: { ...spec, date: { preset: 'all' } }, compare: true })
  expect(runReport).toHaveBeenCalledTimes(3)
})

it('compares nothing when the report holds later-dated records', async () => {
  ;(runReport as jest.Mock).mockResolvedValueOnce({ summary: { value: 100 }, scanned: 5, truncated: false, rows: [], columns: [], future: true })
  const body = await (await post({ spec, compare: true })).json()
  expect(body.previous).toBeNull()
  expect(runReport).toHaveBeenCalledTimes(1)
})
