/** @jest-environment node */
/** /api/cron/recurring-commission: company order, the shared time budget, and a failed company answering non-200. */
const sweep = jest.fn()
jest.mock('@/lib/cron-auth', () => ({ verifyCronSecret: () => null }))
jest.mock('@/lib/cron-orgs', () => ({ loadCronOrgs: async () => [{ id: 'A' }, { id: 'B' }, { id: 'C' }] }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/payroll-recurring-commission', () => ({
  SWEEP_BUDGET_MS: 240_000,
  orderCompaniesForSweep: async (_a: unknown, ids: string[]) => [...ids].reverse(),
  runRecurringCommissionSweep: (...args: unknown[]) => sweep(...args),
}))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/cron/recurring-commission/route'

const call = () => GET(new NextRequest('http://x/api/cron/recurring-commission'))

beforeEach(() => {
  sweep.mockReset()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

it('sweeps companies in the stored order with one shared deadline, 200 when all is well', async () => {
  sweep.mockResolvedValue({ written: 2, invoices: 1 })
  const res = await call()
  expect(res.status).toBe(200)
  expect(sweep.mock.calls.map((c) => c[1])).toEqual(['C', 'B', 'A'])
  expect(new Set(sweep.mock.calls.map((c) => (c[3] as { deadlineMs: number }).deadlineMs)).size).toBe(1)
  expect(await res.json()).toMatchObject({ orgs: 3, written: 6, failed: [], stopped: [] })
})

it('a company that had failures, or threw, answers 500 and is named; the others still ran', async () => {
  sweep.mockImplementation(async (_a: unknown, org: string) => {
    if (org === 'B') return { written: 0, invoices: 1, failed: 1, error: 'boom' }
    if (org === 'A') throw new Error('down')
    return { written: 1, invoices: 1, stoppedEarly: true }
  })
  const res = await call()
  expect(res.status).toBe(500)
  expect(await res.json()).toMatchObject({ failed: ['B', 'A'], stopped: ['C'] })
})

it('companies not reached before the deadline are reported, not failed', async () => {
  const realNow = Date.now
  let t = 1_000_000
  Date.now = () => t
  sweep.mockImplementation(async () => {
    t += 250_000 // the first company uses up the whole budget
    return { written: 0, invoices: 0, stoppedEarly: true }
  })
  const res = await call()
  Date.now = realNow
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ notReached: ['B', 'A'], stopped: ['C'] })
})
