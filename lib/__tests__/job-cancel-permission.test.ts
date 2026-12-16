/** @jest-environment node */
/**
 * Who may cancel a sold job (owner decision 2026-12-02): admins and owners only. Ops with `jobs:edit` and field roles
 * get 403 and the cancel function never runs. The undo (DELETE) is the same gate.
 */
const state: { profile: Record<string, unknown> } = { profile: {} }
const rpc = jest.fn(async (name: string) =>
  name === 'cancel_production_job'
    ? { data: { job_id: 'j1', job_number: '26-0001', previous_status: 'sold', contracts_voided: 1, address_text: '', scheduled_date: null, install_days: null, install_google_event_id: null, install_calendar_id: null }, error: null }
    : { data: { job_id: 'j1', contracts_restored: 1 }, error: null }
)

jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: state.profile })) }))
jest.mock('@/lib/supabase/service', () => {
  const chain: Record<string, unknown> = {}
  for (const k of ['select', 'eq', 'not', 'update']) chain[k] = () => chain
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null })
  return { createServiceClient: () => ({ rpc, from: () => chain }) }
})
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: jest.fn(async () => false) }))
jest.mock('@/lib/integrations', () => ({ enqueueRecordEvent: jest.fn(async () => undefined) }))
jest.mock('@/lib/install-calendar', () => ({ removeInstallFromCalendar: jest.fn(async () => ({})) }))
jest.mock('@/lib/job-changes', () => ({ recordJobChanges: jest.fn(async () => undefined), jobStatusWord: (s: string) => s }))
// The real resolveOpsAccess runs; only the permission lookup is faked, by role.
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: jest.fn(async (_a: unknown, _u: string, p: { role: string }) => {
    if (p.role === 'admin' || p.role === 'owner') return { fullAccess: true, permissionNames: new Set() }
    if (p.role === 'operations') return { fullAccess: false, permissionNames: new Set(['jobs:edit', 'jobs:view', 'ops:view']) }
    return { fullAccess: false, permissionNames: new Set() } // field roles: every jobs:* stripped
  }),
}))

import { DELETE, POST } from '@/app/api/ops/jobs/[id]/cancel/route'

const P = { params: { id: 'j1' } }
const cancelReq = () => new Request('http://x.test/api', { method: 'POST', body: JSON.stringify({ reason: 'other', notes: 'test' }) })
const as = (role: string, extra: Record<string, unknown> = {}) => {
  state.profile = { id: 'u1', org_id: 'org-a', role, active: true, is_super_admin: false, ...extra }
}

beforeEach(() => rpc.mockClear())

it('ops with jobs:edit cannot cancel or undo (403, nothing runs)', async () => {
  as('operations')
  const res = await POST(cancelReq(), P)
  expect(res.status).toBe(403)
  expect((await res.json()).error).toBe('Only an admin or owner can cancel a sold job')
  expect((await DELETE(cancelReq(), P)).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it.each(['setter', 'canvasser', 'inside_sales', 'field_tech'])('field role %s gets 403', async (role) => {
  as(role)
  expect((await POST(cancelReq(), P)).status).toBe(403)
  expect((await DELETE(cancelReq(), P)).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it('an admin can cancel and undo', async () => {
  as('admin')
  expect((await POST(cancelReq(), P)).status).toBe(200)
  expect((await DELETE(cancelReq(), P)).status).toBe(200)
  expect(rpc.mock.calls.map((c) => c[0])).toEqual(['cancel_production_job', 'uncancel_production_job'])
})

it('an owner (super admin) can cancel and undo, even in the operations role', async () => {
  as('operations', { is_super_admin: true })
  expect((await POST(cancelReq(), P)).status).toBe(200)
  expect((await DELETE(cancelReq(), P)).status).toBe(200)
})

it('a super admin in a field role stays inside the field-role deny (no job board, no cancel)', async () => {
  as('setter', { is_super_admin: true })
  expect((await POST(cancelReq(), P)).status).toBe(403)
  expect((await DELETE(cancelReq(), P)).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it('a deactivated super admin is not an owner', async () => {
  as('operations', { is_super_admin: true, active: false })
  expect((await POST(cancelReq(), P)).status).toBe(403)
})

it('undoing a cancel while a newer job is live on the same lot answers 409 with a plain sentence (migration 202612160010), not 500', async () => {
  as('admin')
  rpc.mockImplementationOnce((async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "production_jobs_one_live_lot_job"' } })) as never)
  const res = await DELETE(cancelReq(), P)
  expect(res.status).toBe(409)
  expect((await res.json()).error).toBe('This lot already has a live job. Cancel that one first.')
  // Any other duplicate is still the generic error path, not this sentence.
  rpc.mockImplementationOnce((async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "other"' } })) as never)
  const other = await DELETE(cancelReq(), P)
  expect(other.status).not.toBe(409)
})
