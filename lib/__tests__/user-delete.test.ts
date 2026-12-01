/** @jest-environment node */
/**
 * Deleting a person: only with zero history (SQL function, or the app fallback while the migration is unapplied);
 * history in any category refuses with 409; grants are never stripped by a refused / failed delete.
 */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { USER_HISTORY_COLUMNS } from '@/lib/user-history-columns'

let authResult: unknown = null
jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => {
    if (!authResult) throw new Error('Unauthorized')
    return authResult
  }),
}))
jest.mock('@/lib/setter-email', () => ({ getCrmEmailFrom: () => 'x@example.com', getMailTransport: () => ({ sendMail: jest.fn() }) }))
jest.mock('@/lib/money-permission-guard', () => ({
  actorIsOwner: jest.fn(async () => false),
  isMoneyPermissionName: () => false,
  lockMoneyPermissions: (next: string[]) => next,
  moneyPermissionIds: jest.fn(async () => new Set<string>()),
}))

const deleteAuthUser = jest.fn(async (..._a: unknown[]) => ({ error: null }))
let db: ReturnType<typeof createFakeDb>
let rpcImpl: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
const rpcCalls: Array<[string, Record<string, unknown>]> = []
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    ...(db.client as object),
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push([name, args])
      return rpcImpl(name, args)
    },
    auth: { admin: { deleteUser: deleteAuthUser } },
  }),
}))

import { DELETE } from '@/app/api/admin/users/route'

const as = (id: string, role: string, org = 'org-a') => ({ authUser: { id, email: null }, profile: { id, org_id: org, role } })
const del = (id: string) => DELETE(new NextRequest(`https://crm.example/api/admin/users?id=${id}`, { method: 'DELETE' }))
const missingFn = async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.delete_user_if_no_history' } })

beforeEach(() => {
  deleteAuthUser.mockClear()
  rpcCalls.length = 0
  authResult = as('u-admin', 'admin')
  db = createFakeDb({
    users: [
      { id: 'u-admin', org_id: 'org-a', role: 'admin', active: true },
      { id: 'u-owner', org_id: 'org-a', role: 'admin', active: true, is_super_admin: true },
      { id: 'u-new', org_id: 'org-a', role: 'sales_rep', active: true },
      { id: 'u-far', org_id: 'org-b', role: 'sales_rep', active: true },
    ],
    user_permissions: [{ id: 'p1', user_id: 'u-new' }],
  })
})

describe('SQL function path', () => {
  test('ok → deleted, auth login removed, one rpc with org + actor', async () => {
    rpcImpl = async () => ({ data: { ok: true }, error: null })
    const res = await del('u-new')
    expect(res.status).toBe(200)
    expect(rpcCalls).toEqual([['delete_user_if_no_history', { p_user_id: 'u-new', p_org_id: 'org-a', p_actor_id: 'u-admin' }]])
    expect(deleteAuthUser).toHaveBeenCalledWith('u-new')
  })
  test('has_history → 409 with the plain message, login untouched, grants untouched', async () => {
    rpcImpl = async () => ({ data: { ok: false, code: 'has_history', blocking: ['payroll_payout_lines.user_id'] }, error: null })
    const res = await del('u-new')
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('This person has history — deactivate them instead')
    expect(body.canDeactivate).toBe(true)
    expect(deleteAuthUser).not.toHaveBeenCalled()
    expect(db.tables.user_permissions).toHaveLength(1)
  })
  test('super admin → 403, self → 400, other company → 404', async () => {
    rpcImpl = async (_n, a) => ({ data: { ok: false, code: a.p_user_id === 'u-owner' ? 'super_admin' : 'not_found' }, error: null })
    expect((await del('u-owner')).status).toBe(403)
    expect((await del('u-far')).status).toBe(404)
    expect((await del('u-admin')).status).toBe(400) // caught before the rpc
    expect(deleteAuthUser).not.toHaveBeenCalled()
  })
  test('an unexpected function error deletes nothing', async () => {
    rpcImpl = async () => ({ data: null, error: { code: 'XX000', message: 'boom' } })
    expect((await del('u-new')).status).toBe(500)
    expect(deleteAuthUser).not.toHaveBeenCalled()
    expect(db.tables.users.some((u) => u.id === 'u-new')).toBe(true)
  })
  test('same access as before: non-admins are refused', async () => {
    rpcImpl = async () => ({ data: { ok: true }, error: null })
    authResult = as('u-m', 'sales_manager')
    expect((await del('u-new')).status).toBe(403)
    authResult = null
    expect((await del('u-new')).status).toBe(401)
    expect(rpcCalls).toHaveLength(0)
  })
})

describe('fallback while the migration is not applied', () => {
  beforeEach(() => {
    rpcImpl = missingFn
  })
  test('zero history → deleted in one statement; grants are not pre-deleted by the app', async () => {
    const res = await del('u-new')
    expect(res.status).toBe(200)
    expect(db.tables.users.some((u) => u.id === 'u-new')).toBe(false)
    expect(db.tables.user_permissions).toHaveLength(1) // removed by ON DELETE CASCADE in Postgres, never separately
    expect(deleteAuthUser).toHaveBeenCalled()
  })
  test('their own setup leftovers (grants, closer-queue row, saved views) are not history', async () => {
    db.tables.team_closer_queue = [{ id: 'q', user_id: 'u-new' }]
    db.tables.table_views = [{ id: 'v', user_id: 'u-new' }]
    expect((await del('u-new')).status).toBe(200)
  })
  test('super admin refused', async () => {
    expect((await del('u-owner')).status).toBe(403)
    expect(db.tables.users.some((u) => u.id === 'u-owner')).toBe(true)
  })
  test('other company → 404', async () => {
    expect((await del('u-far')).status).toBe(404)
  })

  // One representative per category from the brief; every listed column behaves the same way.
  const categories: Array<[string, string, string]> = [
    ['payroll payout lines', 'payroll_payout_lines', 'user_id'],
    ['payroll bonus lines', 'payroll_bonus_lines', 'user_id'],
    ['payroll hours', 'payroll_rep_hours', 'user_id'],
    ['payroll chargebacks', 'payroll_chargebacks', 'user_id'],
    ['payroll disputes', 'payroll_disputes', 'user_id'],
    ['time entries', 'time_entries', 'user_id'],
    ['leads owner', 'leads', 'owner_user_id'],
    ['lead pin attribution (no FK)', 'leads', 'pin_attributed_user_id'],
    ['opportunities', 'opportunities', 'owner_user_id'],
    ['setter on a deal (no FK)', 'opportunities', 'setter_user_id'],
    ['appointments', 'scheduled_appointments', 'closer_user_id'],
    ['activities', 'activities', 'user_id'],
    ['canvass knocks (no FK)', 'canvass_knocks', 'user_id'],
    ['commissions', 'commissions', 'user_id'],
    ['contracts created', 'order_form_contracts', 'created_by'],
    ['proposals created', 'proposals', 'created_by'],
    ['notes', 'production_job_notes', 'user_id'],
    ['crew membership', 'crew_members', 'user_id'],
    ['audit of their permissions', 'permission_audit', 'target_user_id'],
    ['a person reports to them', 'users', 'manager_user_id'],
  ]
  test.each(categories)('%s → 409, nothing deleted, grants kept, login kept', async (_label, table, column) => {
    const row: Record<string, unknown> = { id: 'h1', org_id: 'org-a', [column]: 'u-new' }
    db.tables[table] = [...(db.tables[table] ?? []), row]
    const res = await del('u-new')
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('This person has history — deactivate them instead')
    expect(db.tables.users.some((u) => u.id === 'u-new')).toBe(true)
    expect(db.tables.user_permissions).toHaveLength(1)
    expect(deleteAuthUser).not.toHaveBeenCalled()
  })
  test('the fallback list names every category above', () => {
    const have = new Set(USER_HISTORY_COLUMNS.map(([t, c]) => `${t}.${c}`))
    for (const [, t, c] of categories) expect(have.has(`${t}.${c}`)).toBe(true)
  })
  test('a history check that cannot run deletes nothing', async () => {
    const real = db.client as { from: (t: string) => unknown }
    const orig = real.from
    real.from = (t: string) => (t === 'payroll_payout_lines' ? { select: () => ({ eq: async () => ({ count: null, error: { code: 'XX000', message: 'down' } }) }) } : orig(t))
    expect((await del('u-new')).status).toBe(500)
    expect(db.tables.users.some((u) => u.id === 'u-new')).toBe(true)
    real.from = orig
  })
})
