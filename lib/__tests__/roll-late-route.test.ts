/** @jest-environment node */
/** What the job's crews list offers: permission, service plans on / off, late crews, the job's count. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let db: ReturnType<typeof createFakeDb>
let canEditJobs = true
let plans = true
let late = true
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'admin' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: true, canEditJobs }) }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false, recordHiddenFrom: async () => false, workOrderInScope: {} }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async (_o: string, f: string) => plans && (f === 'servicePlans' || (f === 'lateRolls' && late)) }))
jest.mock('@/lib/job-trades-db', () => ({ ensureJobTrades: async () => undefined, addManualTrade: async () => ({}), syncJobScheduleFromTrades: async () => undefined }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/job-photos-db', () => ({ loadJobPhotoRule: async () => () => true }))

beforeAll(() => jest.useFakeTimers({ now: new Date('2026-12-31T15:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] }))
afterAll(() => jest.useRealTimers())
beforeEach(() => {
  canEditJobs = true
  plans = true
  late = true
  db = createFakeDb({
    production_jobs: [{ id: 'j1', org_id: 'o1', status: 'in_progress', cancelled_at: null }],
    work_orders: [{ id: 'w1', org_id: 'o1', job_id: 'j1', trade: 'roofing', work_order_type: 'install', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-12-28', install_days: 2 }],
    work_order_moves: [{ id: 'm1', org_id: 'o1', work_order_id: 'w1', kind: 'roll', from_date: '2026-12-24', to_date: '2026-12-28', moved_at: '2026-12-24T12:00:00Z' }],
    org_trades: [],
    sub_contractors: [],
    photos: [],
  })
})
const read = async () => {
  const { GET } = await import('@/app/api/ops/jobs/[id]/trades/route')
  return (await GET(new Request('http://x'), { params: { id: 'j1' } })).json()
}

it('a late 2-day crew: the button, the server’s day, the days-left answers and the job’s count', async () => {
  const body = await read()
  expect(body).toMatchObject({ job_rolls: 1, roll_today: '2026-12-31' })
  expect(body.trades[0]).toMatchObject({ can_roll: true, roll_late: true, roll_to: '2027-01-04', roll_days: [0.5, 1, 1.5, 2] })
})

it('a crew work item with nobody on it is not offered Roll', async () => {
  db.tables.work_orders[0].assigned_sub_id = null
  expect((await read()).trades[0]).toMatchObject({ can_roll: false })
})

it('without jobs:edit nothing can be rolled', async () => {
  canEditJobs = false
  expect((await read()).trades[0]).toMatchObject({ can_roll: false })
})

it('without service plans nothing is offered or counted', async () => {
  plans = false
  const body = await read()
  expect(body).toMatchObject({ rollEnabled: false })
  expect(body).not.toHaveProperty('job_rolls')
  expect(body).not.toHaveProperty('roll_today')
  expect(body.trades[0]).toMatchObject({ can_roll: false, roll_count: 0 })
  expect(body.trades[0]).not.toHaveProperty('roll_late')
  expect(body.trades[0].roll_to).toBeUndefined()
})

it('switch off, service plans on: the answer it gave before the switch', async () => {
  late = false
  db.tables.work_orders[0].install_days = 1
  const body = await read()
  expect(Object.keys(body)).not.toEqual(expect.arrayContaining(['job_rolls']))
  expect(body).not.toHaveProperty('roll_today')
  expect(body.trades[0]).toMatchObject({ can_roll: true, roll_count: 1 })
  for (const key of ['roll_late', 'roll_to', 'roll_days']) expect(body.trades[0]).not.toHaveProperty(key)
})

it('switch off: a late 2-day crew is not offered Roll', async () => {
  late = false
  expect((await read()).trades[0]).toMatchObject({ can_roll: false })
})

it('switch off: the move list is the old shape, and the job’s list is not there', async () => {
  late = false
  const { GET } = await import('@/app/api/ops/work-orders/[id]/moves/route')
  const body = await (await GET(new Request('http://x'), { params: { id: 'w1' } })).json()
  expect(Object.keys(body)).toEqual(['moves'])
  expect(Object.keys(body.moves[0]).sort()).toEqual(['at', 'by', 'from', 'id', 'kind', 'reason', 'to'])
  const job = await import('@/app/api/ops/jobs/[id]/moves/route')
  expect((await job.GET(new Request('http://x'), { params: { id: 'j1' } })).status).toBe(404)
})
