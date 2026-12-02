/** @jest-environment node */
/**
 * Deleting a person: only with zero history (the SQL function; no app fallback, a missing function refuses with 503);
 * history in any category refuses with 409; grants are never stripped by a refused / failed delete.
 */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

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
  test('only setup references (territory / crew / manager) → 409 with the remove-them-first message', async () => {
    rpcImpl = async () => ({ data: { ok: false, code: 'has_history', reason: 'setup_only', blocking: ['crew_members.user_id'] }, error: null })
    const res = await del('u-new')
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('Remove them from territories, crews and as a manager first, or deactivate them')
    expect(body.reason).toBe('setup_only')
    expect(deleteAuthUser).not.toHaveBeenCalled()
  })
  test('login removal fails twice → still success, with a warning; one retry is made', async () => {
    rpcImpl = async () => ({ data: { ok: true }, error: null })
    deleteAuthUser.mockResolvedValueOnce({ error: { message: 'down' } as never }).mockResolvedValueOnce({ error: { message: 'down' } as never })
    const res = await del('u-new')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.warning).toBe('Login could not be removed; re-inviting this email may fail')
    expect(deleteAuthUser).toHaveBeenCalledTimes(2)
  })
  test('login removal fails once then works → no warning', async () => {
    rpcImpl = async () => ({ data: { ok: true }, error: null })
    deleteAuthUser.mockResolvedValueOnce({ error: { message: 'blip' } as never })
    const body = await (await del('u-new')).json()
    expect(body.warning).toBeUndefined()
    expect(deleteAuthUser).toHaveBeenCalledTimes(2)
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

describe('function missing (migration not applied)', () => {
  test('503 with the plain message, nothing deleted, no login removed', async () => {
    rpcImpl = missingFn
    const res = await del('u-new')
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe("User delete isn't ready yet — deactivate them instead")
    expect(db.tables.users.some((u) => u.id === 'u-new')).toBe(true)
    expect(db.tables.user_permissions).toHaveLength(1)
    expect(deleteAuthUser).not.toHaveBeenCalled()
  })
})
