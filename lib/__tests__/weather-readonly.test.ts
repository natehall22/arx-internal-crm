/** @jest-environment node */
/** A weather-card load (Today, Dashboard) creates nothing: the card's reader, through the two real schedule routes. */
import { GET as BOARD } from '@/app/api/ops/install-schedule/route'
import { GET as VISITS } from '@/app/api/ops/visits/route'
import { ensureJobTrades } from '@/lib/job-trades-db'
import { ensureServiceVisits } from '@/lib/service-plans-db'
import { loadSchedule } from '@/lib/schedule-load'

const writes: string[] = []
/** A database that answers every read with one row and notes every write. */
function table(name: string): unknown {
  const answer = { data: [{ id: 'j1' }], error: null, count: 0 }
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop: string) => {
      if (prop === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok)
      if (['insert', 'update', 'upsert', 'delete'].includes(prop)) return () => (writes.push(`${prop} ${name}`), chain)
      return () => chain
    },
  })
  return chain
}
const db = { from: table, rpc: (fn: string) => (writes.push(`rpc ${fn}`), table(fn)) }

jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u' }, profile: { id: 'u', org_id: 'org-a', role: 'admin' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ({ canJobBoard: true })) }))
jest.mock('@/lib/service-plans-access', () => ({ servicePlanRouteAuth: jest.fn(async () => ({ admin: db, orgId: 'org-a', userId: 'u', profile: { id: 'u', org_id: 'org-a', role: 'admin' }, access: { edit: false } })) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/job-trades-db', () => ({ ensureJobTrades: jest.fn() }))
jest.mock('@/lib/service-plans-db', () => ({ ensureServiceVisits: jest.fn(async () => undefined), loadVisitsPage: jest.fn(async () => ({ visits: [], total: 0, hasMore: false })), crewDayLinkSubIds: jest.fn(async () => new Set()), createOneOffVisit: jest.fn(), SERVICE_PLANS_NOT_READY: '' }))
jest.mock('@/lib/visit-window-db', () => ({ emergencyReady: async () => false }))
jest.mock('@/lib/org-trades', () => ({ loadOrgTrades: async () => [], tradeOptions: () => [], sortTrades: (t: unknown) => t }))
jest.mock('@/lib/closer-scope', () => ({ filterJobsForPerson: jest.fn(async (..._a: unknown[]) => []) }))
jest.mock('@/lib/company-holidays', () => ({ companyHolidays: async () => ({}) }))
jest.mock('@/lib/crew-day-db', () => ({ loadCrewDaySettings: async () => ({}) }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => false }))
jest.mock('@/lib/lot-jobs-queue', () => ({ enrichJobsWithDevelopment: async (_a: unknown, _o: unknown, j: unknown) => j }))
jest.mock('@/lib/work-order-moves-db', () => ({ loadWorkOrderRollCounts: async () => new Map() }))
jest.mock('@/lib/ops-board-sold-squares', () => ({ enrichOpsJobsWithMeasureSoldSquaresFallback: async (_a: unknown, _o: unknown, j: unknown) => j, enrichOpsJobsWithSoldSquares: async (_a: unknown, j: unknown) => j }))

const urls: string[] = []
const statuses: number[] = []
beforeEach(() => {
  jest.clearAllMocks()
  writes.length = urls.length = statuses.length = 0
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string) => {
    urls.push(url)
    const res = await (url.startsWith('/api/ops/visits') ? VISITS : BOARD)(new Request(`http://x.test${url}`))
    statuses.push(res.status)
    return res
  }) as never
})

it('looking only: both routes answer and nothing is written', async () => {
  await loadSchedule('2026-12-24', '2026-12-30', true, { readOnly: true })
  expect(urls).toHaveLength(2)
  expect(urls.every((u) => u.includes('readOnly=1'))).toBe(true)
  expect(statuses).toEqual([200, 200])
  expect(ensureJobTrades).not.toHaveBeenCalled()
  expect(ensureServiceVisits).not.toHaveBeenCalled()
  expect(writes).toEqual([])
})

it('the schedule page is unchanged: it still creates the trade crews and tops up visits', async () => {
  await loadSchedule('2026-12-24', '2026-12-30', true)
  expect(urls.some((u) => u.includes('readOnly'))).toBe(false)
  expect(ensureJobTrades).toHaveBeenCalledTimes(1)
  expect(ensureServiceVisits).toHaveBeenCalledTimes(1)
})
