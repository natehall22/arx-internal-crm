/** @jest-environment node */
/**
 * Review M1 (Sisu Phase 2): contest / heat cash lines (`sisu_contest`, `sisu_heat`) are approved by an OWNER only, line by
 * line, in every route that changes a bonus line's status. Payroll admins (admin without the owner flag, operations) and
 * regional approvers are refused on them; every other bonus type behaves exactly as before.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Actor = { id: string; org_id: string; role: string; is_super_admin?: boolean }
let actor: Actor = { id: 'own', org_id: 'org-a', role: 'owner' }
jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => ({ authUser: { id: actor.id, email: null }, profile: actor })),
}))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))

import { POST as PAY_WEEK_APPROVE } from '@/app/api/admin/payroll/pay-week/bonus/route'
import { PATCH } from '@/app/api/admin/payroll/bonus-lines/[bonusLineId]/status/route'
import { bonusLineNeedsOwner } from '@/lib/payroll-admin-access'

const patch = (id: string, action = 'approve') =>
  PATCH(new Request(`https://crm.example/api/admin/payroll/bonus-lines/${id}/status`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }) as never, { params: { bonusLineId: id } })

beforeEach(() => {
  db = createFakeDb({
    users: [
      { id: 'own', org_id: 'org-a', manager_user_id: null },
      { id: 'reg', org_id: 'org-a', manager_user_id: null },
      { id: 'rep', org_id: 'org-a', manager_user_id: 'reg' },
    ],
    payroll_periods: [{ id: 'w1', org_id: 'org-a', status: 'open', locked_at: null, paid_at: null }],
    payroll_bonus_lines: [
      { id: 'contest', org_id: 'org-a', payroll_period_id: 'w1', user_id: 'rep', status: 'pending_approval', bonus_type: 'sisu_contest' },
      { id: 'heat', org_id: 'org-a', payroll_period_id: 'w1', user_id: 'rep', status: 'pending_approval', bonus_type: 'sisu_heat' },
      { id: 'manual', org_id: 'org-a', payroll_period_id: 'w1', user_id: 'rep', status: 'pending_approval', bonus_type: 'manual' },
    ],
  })
})
const statusOf = (id: string) => db.tables.payroll_bonus_lines.find((r) => r.id === id)?.status

test('only the two Sisu types need an owner', () => {
  expect(['sisu_contest', 'sisu_heat'].every(bonusLineNeedsOwner)).toBe(true)
  expect(['manual', 'setter_weekly_floor', 'crew_done_right', null].some(bonusLineNeedsOwner)).toBe(false)
})

test.each([
  ['an admin without the owner flag', { id: 'adm', org_id: 'org-a', role: 'admin' }],
  ['operations', { id: 'ops', org_id: 'org-a', role: 'operations' }],
  ['a regional approver over the rep', { id: 'reg', org_id: 'org-a', role: 'regional_manager' }],
])('%s is refused on contest and heat cash (approve, reject, paid), unchanged', async (_n, a) => {
  actor = a as Actor
  for (const id of ['contest', 'heat']) for (const action of ['approve', 'reject', 'mark_paid']) expect((await patch(id, action)).status).toBe(403)
  expect(statusOf('contest')).toBe('pending_approval')
  expect(statusOf('heat')).toBe('pending_approval')
})

test('other bonus types are unchanged for payroll admins and regional approvers', async () => {
  actor = { id: 'ops', org_id: 'org-a', role: 'operations' }
  expect((await patch('manual')).status).toBe(200)
  expect(statusOf('manual')).toBe('approved')
})

test('the owner role and a super admin approve Sisu cash', async () => {
  actor = { id: 'own', org_id: 'org-a', role: 'owner' }
  expect((await patch('contest')).status).toBe(200)
  actor = { id: 'own', org_id: 'org-a', role: 'admin', is_super_admin: true }
  expect((await patch('heat')).status).toBe(200)
  expect([statusOf('contest'), statusOf('heat')]).toEqual(['approved', 'approved'])
})

describe('Pay this week (the other approve route)', () => {
  const OLD = process.env.PAYROLL_PAY_WEEK_ENABLED
  beforeAll(() => { process.env.PAYROLL_PAY_WEEK_ENABLED = 'true' })
  afterAll(() => { process.env.PAYROLL_PAY_WEEK_ENABLED = OLD })
  const W = 'aaaaaaaa-0000-4000-8000-0000000000a1'
  const L = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`
  const approve = (id: string) => PAY_WEEK_APPROVE(new Request('https://crm.example/api/admin/payroll/pay-week/bonus', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, periodId: W, action: 'approve' }) }) as never)
  beforeEach(() => {
    db = createFakeDb({
      payroll_periods: [{ id: W, org_id: 'org-a', status: 'open', locked_at: null, paid_at: null }],
      payroll_bonus_lines: [
        { id: L(1), org_id: 'org-a', payroll_period_id: W, user_id: 'rep', status: 'pending_approval', bonus_type: 'sisu_contest' },
        { id: L(2), org_id: 'org-a', payroll_period_id: W, user_id: 'rep', status: 'pending_approval', bonus_type: 'manual' },
      ],
    })
  })
  test('operations is refused on contest cash; manual is unchanged', async () => {
    actor = { id: 'ops', org_id: 'org-a', role: 'operations' }
    expect((await approve(L(1)))?.status).toBe(403)
    expect((await approve(L(2)))?.status).toBe(200)
    expect(db.tables.payroll_bonus_lines.map((r) => r.status)).toEqual(['pending_approval', 'approved'])
  })
  test('the owner approves contest cash', async () => {
    actor = { id: 'own', org_id: 'org-a', role: 'owner' }
    expect((await approve(L(1)))?.status).toBe(200)
  })
})
