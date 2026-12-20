/** @jest-environment node */
/**
 * Crew day flow doors: the crew clock route refuses a Start on a later stop (server-side, not just the UI); Can't finish rolls the stop
 * with the existing roll writer and rings the office; Pallets loaded saves once per crew per day and says "needs a database update"
 * before the migration.
 */
const applied: unknown[] = []
const rolled: unknown[] = []
const rung: unknown[] = []
let visits: Array<{ id: string; status: string; routePosition: number | null; address: string | null }> = []
let projects: Array<Record<string, unknown>> = []
let entries: Array<Record<string, unknown>> = []
let upsertError: { code: string; message: string } | null = null
const upserts: unknown[] = []

jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: async () => ({ orgId: 'org1', subId: 's1', crewName: 'Green Team' }) }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true, orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
let crewVisit: { id: string; status: string; customerId: string | null } | null = null
jest.mock('@/lib/service-plans-db', () => ({ loadVisits: async () => visits, loadCrewVisit: async () => crewVisit }))
jest.mock('@/lib/crew-day-projects', () => ({ loadCrewProjectStops: async () => projects }))
jest.mock('@/lib/work-order-roll', () => ({
  rollWorkOrder: async (_a: unknown, _o: string, id: string, o: unknown) => {
    rolled.push({ id, o })
    return { ok: true, from: '2026-12-18', to: '2026-12-21', rolls: 1 }
  },
}))
jest.mock('@/lib/time-tracking-db', () => ({
  loadClockState: async () => ({ ready: true, people: [] }),
  applyClockTap: async (_a: unknown, actor: unknown, tap: unknown) => {
    applied.push({ actor, tap })
    return { ok: true, done: 1 }
  },
}))
jest.mock('@/lib/crew-flow-db', () => ({
  ...jest.requireActual('@/lib/crew-flow-db'),
  notifyOfficeCrewProblem: async (...args: unknown[]) => {
    rung.push(args)
  },
}))
/** A query chain that answers every read with the rows of its table (orgDb adds `.eq('org_id', …)`; filters are not this test's subject). */
function chain(table: string) {
  const rows = table === 'time_entries' ? entries : []
  const q: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'is', 'or', 'in', 'not', 'gte', 'lt', 'order', 'limit']) q[m] = () => q
  q.maybeSingle = async () => ({ data: null, error: null })
  q.upsert = (row: unknown) => {
    upserts.push(row)
    return { eq: () => Promise.resolve({ error: upsertError }), then: (r: (v: unknown) => unknown) => r({ error: upsertError }) }
  }
  q.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null })
  return q
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: (t: string) => chain(t) }) }))

import * as crewClock from '@/app/api/crew/day/[token]/clock/route'
import * as roll from '@/app/api/crew/day/[token]/roll/route'
import * as load from '@/app/api/crew/day/[token]/load/route'

const post = (body: unknown) => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
const tap = (extra: Record<string, unknown>) => ({ tapId: 'tap-00000001', action: 'clock_in', userIds: ['aaaaaaaa-0000-4000-8000-000000000001'], at: new Date().toISOString(), deviceNow: new Date().toISOString(), ...extra })
const W1 = 'aaaaaaaa-0000-4000-8000-0000000000a1'
const W2 = 'aaaaaaaa-0000-4000-8000-0000000000a2'
const W3 = 'aaaaaaaa-0000-4000-8000-0000000000a3'
const lot = (id: string, position: number, status = 'scheduled') => ({ id, jobId: `job-${id}`, status, address: `${position} Oak St`, lot: `Lot ${position} · Oak Ridge`, development: 'oak ridge', position, tradeLabel: 'Sod', jobNumber: null, scheduledDate: '2026-12-18', before: [] })

beforeEach(() => {
  applied.length = 0
  rolled.length = 0
  rung.length = 0
  upserts.length = 0
  upsertError = null
  visits = []
  crewVisit = null
  entries = []
  projects = [lot(W1, 1), lot(W2, 2), { ...lot(W3, 3), development: 'pine hill', lot: 'Lot 3 · Pine Hill' }]
})

describe('next stop only — enforced in the crew clock route', () => {
  it('Start on a later stop is refused (409, permanent) and nothing is clocked', async () => {
    const res = await crewClock.POST(post(tap({ workOrderId: W3 })), { params: { token: 't' } })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ permanent: true, error: expect.stringMatching(/Finish or skip stop 1/) })
    expect(applied).toHaveLength(0)
  })
  it('the next stop, or the side-by-side lots with it, start', async () => {
    expect((await crewClock.POST(post(tap({ workOrderId: W1 })), { params: { token: 't' } })).status).toBe(200)
    expect((await crewClock.POST(post(tap({ workOrderId: W1, workOrderIds: [W1, W2] })), { params: { token: 't' } })).status).toBe(200)
    // Different development: never grouped.
    expect((await crewClock.POST(post(tap({ workOrderId: W2, workOrderIds: [W2, W3] })), { params: { token: 't' } })).status).toBe(409)
  })
  it('once the stop before is done (completed, or worked today with no clock left), the next one starts', async () => {
    projects = [lot(W1, 1, 'completed'), lot(W2, 2), { ...lot(W3, 3), development: 'pine hill' }]
    expect((await crewClock.POST(post(tap({ workOrderId: W2 })), { params: { token: 't' } })).status).toBe(200)
    projects = [lot(W1, 1), lot(W2, 2), { ...lot(W3, 3), development: 'pine hill' }]
    entries = [
      { id: 'e1', kind: 'work', user_id: 'u1', sub_id: 's1', work_order_id: W1, production_job_id: `job-${W1}`, started_at: new Date(Date.now() - 60_000).toISOString(), ended_at: new Date(Date.now() - 50_000).toISOString() },
      { id: 'e2', kind: 'work', user_id: 'u1', sub_id: 's1', work_order_id: W2, production_job_id: `job-${W2}`, started_at: new Date(Date.now() - 40_000).toISOString(), ended_at: new Date(Date.now() - 30_000).toISOString() },
    ]
    expect((await crewClock.POST(post(tap({ workOrderId: W3 })), { params: { token: 't' } })).status).toBe(200)
  })
  it('a clock out / day end is never checked', async () => {
    expect((await crewClock.POST(post(tap({ action: 'clock_out' })), { params: { token: 't' } })).status).toBe(200)
  })
})

describe('Can’t finish rolls the stop and tells the office', () => {
  it('rolls with the mapped reason through the existing roll writer, then rings the office with what was laid', async () => {
    const res = await roll.POST(post({ id: W1, from: '2026-12-18', reason: 'other', problem: { kind: 'cant_finish', reason: 'material_short', palletsSoFar: 6 } }), { params: { token: 't' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ to: '2026-12-21' })
    expect(rolled[0]).toMatchObject({ id: W1, o: { reason: 'other', onlySubId: 's1', expectFrom: '2026-12-18' } })
    expect(rung).toHaveLength(1)
    expect(rung[0]).toEqual([expect.anything(), { orgId: 'org1', subId: 's1', crewName: 'Green Team' }, { problem: { kind: 'cant_finish', label: 'Material short', palletsSoFar: 6, note: null }, stopLabel: 'Lot 1 · Oak Ridge', toDay: '2026-12-21', jobId: `job-${W1}` }])
  })
  it('a visit names the customer and address in the bell (never "A visit")', async () => {
    crewVisit = { id: 'v9', status: 'scheduled', customerId: 'c1' }
    visits = [{ id: 'v9', status: 'scheduled', routePosition: 1, address: '12 Elm St', customerName: 'Pat Lee', planName: 'Mowing' } as never]
    await roll.POST(post({ id: 'v9', from: '2026-12-18', reason: 'weather', problem: { kind: 'cant_finish', reason: 'weather' } }), { params: { token: 't' } })
    expect((rung[0] as unknown[])[2]).toMatchObject({ stopLabel: 'Pat Lee — 12 Elm St', jobId: null })
  })
  it('a plain roll (no problem) rings nobody', async () => {
    await roll.POST(post({ id: W1, from: '2026-12-18', reason: 'weather' }), { params: { token: 't' } })
    expect(rolled).toHaveLength(1)
    expect(rung).toHaveLength(0)
  })
})

describe('Pallets loaded on truck', () => {
  it('saves one number for the link’s crew and the company day; blank clears; a bad number is 400', async () => {
    expect((await load.POST(post({ palletsLoaded: '24' }), { params: { token: 't' } })).status).toBe(200)
    expect(upserts[0]).toMatchObject({ sub_id: 's1', pallets_loaded: 24, updated_by_label: 'Green Team' })
    expect((await load.POST(post({ palletsLoaded: '' }), { params: { token: 't' } })).status).toBe(200)
    expect(upserts[1]).toMatchObject({ pallets_loaded: null })
    expect((await load.POST(post({ palletsLoaded: 'lots' }), { params: { token: 't' } })).status).toBe(400)
  })
  it('before the migration: 503 "needs a database update", never a 500', async () => {
    upsertError = { code: '42P01', message: 'relation "crew_day_loads" does not exist' }
    const res = await load.POST(post({ palletsLoaded: '3' }), { params: { token: 't' } })
    expect(res.status).toBe(503)
    expect((await res.json()).error).toMatch(/database update/)
  })
})
