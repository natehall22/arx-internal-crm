/** @jest-environment node */
/** Labor hours as Excel: the CSV's rows cell by cell, behind the CSV's gate. */
import { NextRequest, NextResponse } from 'next/server'

import { GET } from '@/app/api/reports/labor/route'
import { parseCsv } from '@/lib/csv'
import { readXlsx } from '@/lib/test-helpers/xlsx-read'

let mockGate: unknown
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null })) // full reports on; off is plan-gates.test.ts
jest.mock('@/lib/job-labor-access', () => ({ laborGate: jest.fn(async () => mockGate) }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrand: jest.fn(async () => ({ name: 'Oak Services' })) }))
jest.mock('@/lib/job-labor-db', () => ({
  ...jest.requireActual('@/lib/job-labor-db'),
  loadLaborReport: jest.fn(async () => ({
    unitLabel: 'pallet', capped: false, options: { crews: [], leads: [], developments: [], builders: [], workTypes: [], units: [] },
    rows: [{ jobId: 'j1', jobNumber: '26-0001', address: '=1+1 Oak Ln', development: null, builder: 'Oak', crew: 'A', crewSize: 3, crewHours: 18.5, onSiteHours: 6, people: 'Sam, Lee', estHours: 20, overHours: -1.5, units: 8, unitSource: 'used', hoursPerUnit: 2.31, workTypes: 'Lawn', laborCost: 640, revenue: 5200, profitPerCrewHour: -12.5, flags: [] }],
  })),
}))

const get = (format: string) => GET(new NextRequest(`http://x/api/reports/labor?from=2026-10-01&to=2026-12-28&format=${format}`))

it('matches the CSV cell by cell, money as numbers and a loss negative', async () => {
  mockGate = { ok: true, c: { admin: {}, orgId: 'o1', withMoney: true } }
  const csv = parseCsv(await (await get('csv')).text())
  const x = readXlsx(new Uint8Array(await (await get('xlsx')).arrayBuffer()))
  const head = x.rows.findIndex((r) => r?.[0]?.v === 'Job')
  expect(x.rows[head].map((c) => c.v)).toEqual(csv[0])
  csv[1].forEach((raw, j) => {
    const v = x.rows[head + 1][j]?.v ?? ''
    expect([j, String(v)]).toEqual([j, raw.replace(/^'/, '')])
  })
  expect(x.rows[head + 1][csv[0].length - 1]).toMatchObject({ v: -12.5, text: false, s: 3 })
  expect(x.rows[head + 1][1]?.text).toBe(true)
})

it('without reports:financials the file has no money columns, and a refused person gets no file', async () => {
  mockGate = { ok: true, c: { admin: {}, orgId: 'o1', withMoney: false } }
  expect(readXlsx(new Uint8Array(await (await get('xlsx')).arrayBuffer())).xml).not.toContain('Revenue')
  mockGate = { ok: false, res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  expect((await get('xlsx')).status).toBe(403)
})

it('a report cut at the job limit says so in both files', async () => {
  mockGate = { ok: true, c: { admin: {}, orgId: 'o1', withMoney: true } }
  const full = await (jest.requireMock('@/lib/job-labor-db').loadLaborReport as () => Promise<object>)()
  ;(jest.requireMock('@/lib/job-labor-db').loadLaborReport as jest.Mock).mockResolvedValue({ ...full, capped: true })
  const csv = parseCsv(await (await get('csv')).text())
  expect(csv[csv.length - 1]).toEqual(['Showing the newest 1,000 jobs.'])
  expect(readXlsx(new Uint8Array(await (await get('xlsx')).arrayBuffer())).xml).toContain('Showing the newest 1,000 jobs.')
})

