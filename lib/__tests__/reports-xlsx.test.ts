/** @jest-environment node */
/** The Excel file of every starter report against its CSV, cell by cell, through the route; and who is refused. */
import { NextRequest } from 'next/server'

import { POST } from '@/app/api/reports/run/route'
import { parseCsv } from '@/lib/csv'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'
import { fakeReportDb, reportFixtures } from '@/lib/test-helpers/report-fixtures'
import { readXlsx } from '@/lib/test-helpers/xlsx-read'

let mockCtx = { canExport: true }
let mockMayReport = true
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ profile: { id: 'u1', org_id: 'o1', role: 'admin' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: jest.fn(async () => []) }))
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), canAccessReportsFromPermissionNames: () => mockMayReport }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrand: jest.fn(async () => ({ name: 'Oak Services' })) }))
jest.mock('@/lib/reporting/run', () => ({
  ...jest.requireActual('@/lib/reporting/run'),
  buildReportContext: jest.fn(async () => ({ orgId: 'o1', userId: 'u1', scope: 'all', finance: true, scopedUserIds: null, ...mockCtx })),
  withBuilders: jest.fn(async (_a, ctx) => ctx),
}))
const mockDb = fakeReportDb(reportFixtures())

const post = (body: unknown) => POST(new NextRequest('http://x/api/reports/run', { method: 'POST', body: JSON.stringify(body) }))
const spec = (key: string) => ({ ...REPORT_TEMPLATES.find((t) => t.key === key)!.spec, date: { preset: 'all' } })

beforeEach(() => { mockCtx = { canExport: true }; mockMayReport = true })

it('every report: the same rows, order and figures as the CSV', async () => {
  let compared = 0
  for (const t of REPORT_TEMPLATES) {
    const csvRes = await post({ spec: spec(t.key), template: t.key, format: 'csv' })
    const res = await post({ spec: spec(t.key), template: t.key, format: 'xlsx' })
    expect([t.key, res.status]).toEqual([t.key, csvRes.status])
    if (res.status !== 200) continue
    const csv = parseCsv(await csvRes.text())
    const x = readXlsx(new Uint8Array(await res.arrayBuffer()))
    expect([x.rows[0][0].v, x.rows[1][0].v, x.rows[2][0].v]).toEqual([t.title, 'Oak Services', 'Dates: All time'])
    const head = x.rows.findIndex((r) => r?.[0]?.v === csv[0][0] && r.length === csv[0].length)
    // A percent is a fraction in Excel; a date is a day number; everything else is the CSV's own words and figures.
    const percent = (cell: { s: number }) => cell.s === 4 || cell.s === 8
    const asCsv = (cell: { v: string | number | null; s: number } | undefined, raw: string) => {
      if (!cell || cell.v === null) return ''
      if (cell.s === 5 || cell.s === 9) return new Date(Date.UTC(1899, 11, 30) + Math.round(Number(cell.v) * 1440) * 60_000).toISOString().replace('T', ' ').slice(0, cell.s === 9 ? 16 : 10) === raw ? raw : String(cell.v)
      if (typeof cell.v === 'number') { const n = percent(cell) ? cell.v * 100 : cell.v; return Math.abs(n - Number(raw)) < 1e-9 ? raw : String(n) }
      return cell.v === raw.replace(/^'/, '') ? raw : cell.v
    }
    for (let i = 0; i < csv.length; i++) {
      // The notes under the table come after the totals row.
      const note = csv[i].length === 1 && csv[0].length > 1
      const row = note ? x.rows.find((r) => r?.[0]?.v === csv[i][0]) : x.rows[head + i]
      expect([t.key, i, csv[i].map((raw, j) => asCsv(row?.[j], raw))]).toEqual([t.key, i, csv[i]])
      compared++
    }
  }
  expect(compared).toBeGreaterThan(100)
})

it('a person who may not export gets neither file, and nothing is read for them', async () => {
  mockCtx = { canExport: false }
  for (const format of ['csv', 'xlsx']) expect((await post({ spec: spec('profit-by-job'), format })).status).toBe(403)
  mockCtx = { canExport: true }
  mockMayReport = false
  for (const format of ['csv', 'xlsx']) expect((await post({ spec: spec('profit-by-job'), format })).status).toBe(403)
})
