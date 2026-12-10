/** @jest-environment node */
// GET /api/me/training-stats: own numbers only, company day, Sisu's definitions (period-metrics over rpt_* views).

const mockRequireAuthApi = jest.fn()
jest.mock('@/lib/auth', () => {
  class CompanyLookupUnavailableError extends Error {}
  return { CompanyLookupUnavailableError, requireAuthApi: () => mockRequireAuthApi() }
})

type Row = Record<string, unknown>
let mockTables: Record<string, Row[]> = {}
const mockQueried: string[] = []

// A tiny in-memory PostgREST: applies eq / or(a.eq.x,b.eq.y) / gte / lt so scoping and day edges are really tested.
function mockQuery(table: string) {
  let rows = [...(mockTables[table] ?? [])]
  let head = false
  const orderKeys: string[] = []
  const q: any = {
    select: (_cols: string, opts?: { head?: boolean }) => { head = !!opts?.head; return q },
    eq: (c: string, v: unknown) => { mockQueried.push(`${table}.${c}=${String(v)}`); rows = rows.filter((r) => r[c] === v); return q },
    or: (expr: string) => {
      mockQueried.push(`${table}.or=${expr}`)
      const parts = expr.split(',').map((p) => p.split('.eq.'))
      rows = rows.filter((r) => parts.some(([c, v]) => r[c] === v))
      return q
    },
    gte: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) >= v); return q },
    lt: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) < v); return q },
    // Sort by every chained order() key, in order (all ascending, as the code under test asks).
    order: (c: string) => { orderKeys.push(c); return q },
    range: async (from: number, to: number) => ({ data: sorted().slice(from, to + 1), error: null }),
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(head ? { count: rows.length, error: null } : { data: rows, error: null }).then(res, rej),
  }
  const sorted = () =>
    [...rows].sort((a, b) => {
      for (const k of orderKeys) {
        const d = String(a[k] ?? '').localeCompare(String(b[k] ?? ''))
        if (d) return d
      }
      return 0
    })
  return q
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: (t: string) => mockQuery(t) }) }))

import { GET } from '@/app/api/me/training-stats/route'

const ORG = 'org-1'
const OTHER_ORG = 'org-2'
const ME = '11111111-1111-4111-8111-111111111111'
const YOU = '22222222-2222-4222-8222-222222222222'
const ZONE = 'America/Chicago' // test data only: a non-default zone proves the company's own zone is used

function seed(timezone: string | null = ZONE) {
  mockTables = {
    orgs: [{ id: ORG, timezone }, { id: OTHER_ORG, timezone: 'UTC' }],
    rpt_canvass_doors: [],
    rpt_inspection_sets: [],
    rpt_sales: [],
  }
}

beforeEach(() => {
  mockRequireAuthApi.mockReset()
  mockRequireAuthApi.mockResolvedValue({ profile: { id: ME, org_id: ORG, role: 'setter' } })
  mockQueried.length = 0
  seed()
})
afterEach(() => jest.useRealTimers())

const at = (iso: string) => jest.useFakeTimers({ now: new Date(iso), doNotFake: ['nextTick', 'setImmediate'] })

describe('GET /api/me/training-stats', () => {
  it('401 with no-store when not signed in or inactive', async () => {
    for (const msg of ['Unauthorized', 'Account disabled']) {
      mockRequireAuthApi.mockRejectedValueOnce(new Error(msg))
      const res = await GET()
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'Unauthorized' })
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('returns only the caller\'s own counts in their own company, in the contract shape, with no money', async () => {
    at('2026-12-09T18:00:00Z') // noon in Chicago
    mockTables.rpt_canvass_doors = [
      { org_id: ORG, knock_id: 'k1', user_id: ME, knocked_at: '2026-12-09T15:00:00.000Z' },
      { org_id: ORG, knock_id: 'k2', user_id: ME, knocked_at: '2026-12-09T16:00:00.000Z' },
      { org_id: ORG, knock_id: 'k3', user_id: YOU, knocked_at: '2026-12-09T16:00:00.000Z' },
      { org_id: OTHER_ORG, knock_id: 'k4', user_id: ME, knocked_at: '2026-12-09T16:00:00.000Z' },
    ]
    mockTables.rpt_inspection_sets = [
      { org_id: ORG, appointment_id: 'a1', setter_user_id: ME, set_at: '2026-12-09T17:00:00.000Z' },
      { org_id: ORG, appointment_id: 'a2', setter_user_id: YOU, closer_user_id: ME, set_at: '2026-12-09T17:00:00.000Z' },
    ]
    mockTables.rpt_sales = [
      // a split deal: two agreements on one opportunity = one sale, dated by its first signing
      // contract ids sort OPPOSITE to signing order, so only signed_at ordering finds the first signing
      { org_id: ORG, contract_id: 'z3', opportunity_id: 'o2', setter_user_id: null, closer_user_id: ME, signed_at: '2026-12-08T20:00:00.000Z', amount: 1 },
      { org_id: ORG, contract_id: 'z2', opportunity_id: 'o1', setter_user_id: ME, closer_user_id: YOU, signed_at: '2026-12-06T20:00:00.000Z', amount: 5000 },
      { org_id: ORG, contract_id: 'z1', opportunity_id: 'o1', setter_user_id: ME, closer_user_id: YOU, signed_at: '2026-12-05T20:00:00.000Z', amount: 9000 },
      { org_id: ORG, contract_id: 'c4', opportunity_id: 'o3', setter_user_id: YOU, closer_user_id: YOU, signed_at: '2026-11-01T20:00:00.000Z', amount: 1 },
      { org_id: OTHER_ORG, contract_id: 'c5', opportunity_id: 'o4', setter_user_id: ME, closer_user_id: ME, signed_at: '2026-10-01T20:00:00.000Z', amount: 1 },
    ]
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({
      timezone: ZONE,
      date: '2026-12-09',
      today: { doors: 2, inspectionsSet: 1 },
      sales: { count: 2, firstSaleDate: '2026-12-05' },
    })
    // every read is fenced to the caller's company
    for (const t of ['rpt_canvass_doors', 'rpt_inspection_sets', 'rpt_sales']) expect(mockQueried).toContain(`${t}.org_id=${ORG}`)
  })

  it('no sales yet = count 0, firstSaleDate null; a bad stored zone falls back to the app default', async () => {
    seed('Not/AZone')
    at('2026-12-09T18:00:00Z')
    const body = await (await GET()).json()
    expect(body.sales).toEqual({ count: 0, firstSaleDate: null })
    expect(body.timezone).toBe(require('@/lib/timezone').DEFAULT_TIMEZONE)
  })

  it('"today" is the company\'s calendar day, not the UTC day (evening knocks count; yesterday evening does not)', async () => {
    at('2026-12-10T03:30:00Z') // 9:30pm Dec 9 in Chicago, already Dec 10 in UTC
    mockTables.rpt_canvass_doors = [
      { org_id: ORG, knock_id: 'k1', user_id: ME, knocked_at: '2026-12-09T05:59:59.000Z' }, // 11:59:59pm Dec 8 local
      { org_id: ORG, knock_id: 'k2', user_id: ME, knocked_at: '2026-12-09T06:00:00.000Z' }, // midnight Dec 9 local
      { org_id: ORG, knock_id: 'k3', user_id: ME, knocked_at: '2026-12-10T03:00:00.000Z' }, // 9pm Dec 9 local
    ]
    mockTables.rpt_sales = [
      { org_id: ORG, contract_id: 'c1', opportunity_id: 'o1', setter_user_id: ME, closer_user_id: null, signed_at: '2026-12-10T02:00:00.000Z' },
    ]
    const body = await (await GET()).json()
    expect(body.date).toBe('2026-12-09')
    expect(body.today.doors).toBe(2)
    expect(body.sales.firstSaleDate).toBe('2026-12-09') // 8pm local, not the UTC date
  })

  it.each([
    // March 8 2026: spring forward, the local day is 23 hours (06:00Z → 05:00Z next day)
    ['March (23-hour day)', '2026-03-08T20:00:00Z', '2026-03-08', '2026-03-08T06:00:00.000Z', '2026-03-09T04:59:59.000Z', '2026-03-09T05:00:00.000Z'],
    // November 1 2026: fall back, the local day is 25 hours (05:00Z → 06:00Z next day)
    ['November (25-hour day)', '2026-11-01T20:00:00Z', '2026-11-01', '2026-11-01T05:00:00.000Z', '2026-11-02T05:59:59.000Z', '2026-11-02T06:00:00.000Z'],
  ])('DST %s: the day edges follow the clock change', async (_label, now, ymd, firstInstant, lastInstant, nextDay) => {
    at(now)
    const before = new Date(new Date(firstInstant).getTime() - 1000).toISOString()
    mockTables.rpt_canvass_doors = [
      { org_id: ORG, knock_id: 'k0', user_id: ME, knocked_at: before },
      { org_id: ORG, knock_id: 'k1', user_id: ME, knocked_at: firstInstant },
      { org_id: ORG, knock_id: 'k2', user_id: ME, knocked_at: lastInstant },
      { org_id: ORG, knock_id: 'k3', user_id: ME, knocked_at: nextDay },
    ]
    const body = await (await GET()).json()
    expect(body.date).toBe(ymd)
    expect(body.today.doors).toBe(2)
  })

  it('503 with no-store when the company lookup is unavailable', async () => {
    const { CompanyLookupUnavailableError } = require('@/lib/auth')
    mockRequireAuthApi.mockRejectedValueOnce(new CompanyLookupUnavailableError())
    const res = await GET()
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('500 with no-store when a read fails', async () => {
    mockTables = { orgs: [{ id: ORG, timezone: ZONE }] }
    const svc = require('@/lib/supabase/service')
    const spy = jest.spyOn(svc, 'createServiceClient').mockImplementation(() => ({ from: () => { throw new Error('boom') } }))
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await GET()
    expect(res.status).toBe(500)
    expect(res.headers.get('cache-control')).toBe('no-store')
    spy.mockRestore()
    err.mockRestore()
  })
})

describe('loadUserSaleSignedAts with a range (what countUserSales counts)', () => {
  it('[start, end): start included, end excluded, one per opportunity, oldest first', async () => {
    const { loadUserSaleSignedAts, countUserSales } = require('@/lib/reporting/period-metrics')
    const { createServiceClient } = require('@/lib/supabase/service')
    const admin = createServiceClient()
    mockTables.rpt_sales = [
      { org_id: ORG, contract_id: 'b', opportunity_id: 'o1', setter_user_id: ME, signed_at: '2026-12-01T05:00:00.000Z' }, // = start
      { org_id: ORG, contract_id: 'a', opportunity_id: 'o1', setter_user_id: ME, signed_at: '2026-12-02T05:00:00.000Z' }, // same deal
      { org_id: ORG, contract_id: 'c', opportunity_id: 'o2', closer_user_id: ME, signed_at: '2026-12-07T04:59:59.000Z' },
      { org_id: ORG, contract_id: 'd', opportunity_id: 'o3', closer_user_id: ME, signed_at: '2026-12-07T05:00:00.000Z' }, // = end
      { org_id: ORG, contract_id: 'e', opportunity_id: 'o4', closer_user_id: ME, signed_at: '2026-11-30T04:59:59.000Z' }, // before
    ]
    const range = { start: new Date('2026-12-01T05:00:00.000Z'), end: new Date('2026-12-07T05:00:00.000Z') }
    expect(await loadUserSaleSignedAts(admin, ORG, ME, range)).toEqual(['2026-12-01T05:00:00.000Z', '2026-12-07T04:59:59.000Z'])
    expect(await countUserSales(admin, ORG, ME, range)).toBe(2)
    expect(await loadUserSaleSignedAts(admin, ORG, ME)).toHaveLength(4)
  })
})
