/** @jest-environment node */
/** The hourly Sisu job: points for work run after every company's contests, and a company that fails makes the run end as failed. */
const order: string[] = []
jest.mock('@/lib/cron-auth', () => ({ verifyCronSecret: () => null }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }) }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadCronOrgIds: async () => new Set(['a', 'b']) }))
jest.mock('@/lib/auth', () => ({ profileAllowedOnThisDeployment: () => true }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureChecker: () => async () => true }))
jest.mock('@/lib/sync-setter-ramp-core', () => ({}))
jest.mock('@/lib/sisu-heats', () => ({ settleEndedHeats: async () => ({ settled: 0, qualified: 0 }), alertStartedHeats: async () => 0 }))
jest.mock('@/lib/sisu-contests-db', () => ({ runContestHour: async (_c: unknown, org: string) => { order.push(`contests ${org}`); return { settled: 0 } } }))
const settle = jest.fn()
jest.mock('@/lib/sisu-work-points-db', () => ({ settleWorkPoints: (_c: unknown, org: string) => { order.push(`points ${org}`); return settle(org) } }))

import { GET } from '@/app/api/cron/sync-setter-ramp/route'

beforeEach(() => { order.length = 0 })
it('all fine: 200', async () => {
  settle.mockResolvedValue({ days: 1 })
  const res = await GET({} as never)
  expect([res.status, (await res.json()).heats]).toEqual([200, expect.objectContaining({ pointDays: 2, pointsFailed: [] })])
  expect(order).toEqual(['contests a', 'contests b', 'points a', 'points b'])
})
it('one company fails: the others still run and the run ends as failed', async () => {
  settle.mockImplementation(async (org: string) => { if (org === 'a') throw new Error('stuck'); return { days: 1 } })
  const res = await GET({} as never)
  expect([res.status, (await res.json()).heats]).toEqual([500, expect.objectContaining({ pointDays: 1, pointsFailed: ['a'] })])
})
