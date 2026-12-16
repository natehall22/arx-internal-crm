/** @jest-environment node */
/**
 * The assign route's permission check now lives in the staff door assignInstallTradeAsStaff (lib/install-schedule-assign.ts), which the
 * route (job page, schedule board, Developments board tap-to-schedule) calls. Job editing is required; a work order outside the person's
 * work categories is "not found"; an allowed person reaches the ONE writer assignInstallTrade unchanged.
 */
let canEditJobs = true
let canMakeLotJobs = true
let hidden = false
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ({ canEditJobs, canMakeLotJobs })) }))
jest.mock('@/lib/category-scope', () => ({ recordHiddenFrom: jest.fn(async () => hidden), workOrderInScope: jest.fn() }))
const loadTradeWithJob = jest.fn(async (..._a: unknown[]) => null)
jest.mock('@/lib/job-trade-calendar', () => ({ loadTradeWithJob: (...a: unknown[]) => loadTradeWithJob(...a), syncTradeCalendar: jest.fn() }))

jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'org-a', role: 'operations' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))

import { BOARD_ASSIGN_REFUSED, assignInstallTradeAsStaff } from '@/lib/install-schedule-assign'
import { POST } from '@/app/api/ops/install-schedule/assign/route'

const actor = { userId: 'u1', profile: { id: 'u1', org_id: 'org-a', role: 'operations' } }
const input = { workOrderId: 'wo1', subId: 's1', scheduledDate: '2026-12-20' }

beforeEach(() => {
  canEditJobs = true
  canMakeLotJobs = true
  hidden = false
  loadTradeWithJob.mockClear()
})

describe('assignInstallTradeAsStaff', () => {
  it('without job editing: 403, the writer is never reached', async () => {
    canEditJobs = false
    expect(await assignInstallTradeAsStaff({} as never, actor, input)).toEqual({ status: 403, body: { error: 'Forbidden' } })
    expect(loadTradeWithJob).not.toHaveBeenCalled()
  })
  it('a work order outside the person\'s work categories: 404, the writer is never reached', async () => {
    hidden = true
    expect(await assignInstallTradeAsStaff({} as never, actor, input)).toEqual({ status: 404, body: { error: 'Trade not found' } })
    expect(loadTradeWithJob).not.toHaveBeenCalled()
  })
  it('allowed: the one writer runs in the person\'s company', async () => {
    const r = await assignInstallTradeAsStaff({} as never, actor, input)
    expect(loadTradeWithJob).toHaveBeenCalledWith(expect.anything(), 'org-a', 'wo1')
    expect(r).toEqual({ status: 404, body: { error: 'Trade not found' } }) // the stubbed writer found no trade: proves it was reached
  })
})

describe('the assign route keeps its answer order', () => {
  it('no job editing: 403 even for a bad body (permission before validation)', async () => {
    canEditJobs = false
    const res = await POST(new Request('http://x.test', { method: 'POST', body: '{}' }))
    expect(res.status).toBe(403)
  })
  it('job editing and a bad body: 400', async () => {
    const res = await POST(new Request('http://x.test', { method: 'POST', body: '{}' }))
    expect(res.status).toBe(400)
  })
})

describe('from the Developments board: owners, admins and operations only (owner decision 2026-12-16)', () => {
  it('job editing without the lot-job gate (a manager): refused from the board, the writer is never reached', async () => {
    canMakeLotJobs = false
    expect(await assignInstallTradeAsStaff({} as never, actor, input, 'development_board')).toEqual({ status: 403, body: { error: BOARD_ASSIGN_REFUSED } })
    expect(loadTradeWithJob).not.toHaveBeenCalled()
  })
  it('the same person on the job page keeps the job-editing rule (unchanged)', async () => {
    canMakeLotJobs = false
    await assignInstallTradeAsStaff({} as never, actor, input, 'job')
    expect(loadTradeWithJob).toHaveBeenCalled()
  })
  it('the route reads the board path from the body: 403 from the board, the writer reached from the job page', async () => {
    canMakeLotJobs = false
    const body = { workOrderId: 'wo1', subId: 's1', scheduledDate: '2026-12-20' }
    const board = await POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ ...body, from: 'development_board' }) }))
    expect(board.status).toBe(403)
    expect((await board.json()).error).toBe(BOARD_ASSIGN_REFUSED)
    expect(loadTradeWithJob).not.toHaveBeenCalled()
    await POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify(body) }))
    expect(loadTradeWithJob).toHaveBeenCalled()
  })
  it('owners, admins and operations (the lot-job gate) schedule from the board', async () => {
    await assignInstallTradeAsStaff({} as never, actor, input, 'development_board')
    expect(loadTradeWithJob).toHaveBeenCalled()
  })
})
