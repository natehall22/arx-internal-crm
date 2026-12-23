/** @jest-environment node */
/**
 * A crew cannot be booked onto a day that is over (stale tab, direct API call). The staff door enforces it on the company's
 * calendar; work already on a past day and an Undo of a move made moments ago still go through.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ({ canEditJobs: true, canMakeLotJobs: true })) }))
jest.mock('@/lib/category-scope', () => ({ recordHiddenFrom: jest.fn(async () => false), workOrderInScope: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'org-a', role: 'operations' } })) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
let day: string | null = null
jest.mock('@/lib/job-trade-calendar', () => ({
  loadTradeWithJob: jest.fn(async () => ({ trade: { id: 'wo1', status: day ? 'scheduled' : 'pending', scheduled_date: day, install_days: 1, assigned_sub_id: null, trade: 'roofing' }, job: { id: 'j1', cancelled_at: null } })),
  syncTradeCalendar: jest.fn(),
}))

import { POST } from '@/app/api/ops/install-schedule/assign/route'
import { POST as UNASSIGN } from '@/app/api/ops/install-schedule/unassign/route'

type Move = { from_date: string; to_date: string; moved_at: string }
function seed(current: string | null, moves: Move[] = []) {
  day = current
  db = createFakeDb({
    orgs: [{ id: 'org-a', timezone: 'America/New_York' }],
    work_order_moves: moves.map((m, i) => ({ id: `m${i}`, org_id: 'org-a', work_order_id: 'wo1', ...m })),
  })
}
const book = async (scheduledDate: string) => {
  const res = await POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ workOrderId: 'wo1', subId: null, scheduledDate }) }))
  return { status: res.status, error: ((await res.json()) as { error?: string }).error }
}
const refused = { status: 400, error: 'That day has passed' }
/** Past the gate: the fake database has no work order to update, so anything but the refusal means it went on to the write. */
const allowed = async (d: string) => expect((await book(d)).error).not.toBe(refused.error)

afterEach(() => jest.useRealTimers())
const at = (iso: string) => jest.useFakeTimers({ now: new Date(iso), doNotFake: ['nextTick', 'setImmediate'] })

describe.each<[string, string, string, string]>([
  // [case, the instant, the company's day then, the day before]
  ['spring forward, late evening (UTC is already tomorrow)', '2027-03-15T03:30:00Z', '2027-03-14', '2027-03-13'],
  ['spring forward, just after midnight', '2027-03-14T05:30:00Z', '2027-03-14', '2027-03-13'],
  ['fall back, late evening', '2027-11-08T04:30:00Z', '2027-11-07', '2027-11-06'],
  ['fall back, just after midnight', '2027-11-07T04:30:00Z', '2027-11-07', '2027-11-06'],
])('DST: %s', (_case, instant, today, yesterday) => {
  it('books the company day, refuses the day before', async () => {
    at(instant)
    seed(null)
    await allowed(today)
    expect(await book(yesterday)).toEqual(refused)
  })
})

describe('a trade already on a day', () => {
  beforeEach(() => at('2026-12-23T15:00:00Z'))

  it('on a coming day: cannot be moved onto a past one', async () => {
    seed('2026-12-28')
    expect(await book('2026-12-21')).toEqual(refused)
  })
  it('already on a past day: the job page can still correct it', async () => {
    seed('2026-12-18')
    await allowed('2026-12-17')
  })
  it('Undo of a move made moments ago puts it back on its past day', async () => {
    seed('2026-12-28', [{ from_date: '2026-12-21', to_date: '2026-12-28', moved_at: '2026-12-23T14:59:00Z' }])
    await allowed('2026-12-21')
  })
  it('an old move is not an Undo', async () => {
    seed('2026-12-28', [{ from_date: '2026-12-21', to_date: '2026-12-28', moved_at: '2026-12-22T15:00:00Z' }])
    expect(await book('2026-12-21')).toEqual(refused)
  })
})

describe('unassign with keepDate', () => {
  beforeEach(() => at('2026-12-23T15:00:00Z'))
  const unassign = async (extra: Record<string, unknown>) => {
    const res = await UNASSIGN(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ workOrderId: 'wo1', keepDate: true, ...extra }) }))
    return { status: res.status, error: ((await res.json()) as { error?: string }).error }
  }

  it('cannot write a new past day', async () => {
    seed('2026-12-28')
    expect(await unassign({ scheduledDate: '2026-12-21' })).toEqual(refused)
  })
  it('takes the crew off a past day that stays as it is, with or without naming it', async () => {
    seed('2026-12-18')
    expect((await unassign({})).error).not.toBe(refused.error)
    expect((await unassign({ scheduledDate: '2026-12-18' })).error).not.toBe(refused.error)
  })
})
