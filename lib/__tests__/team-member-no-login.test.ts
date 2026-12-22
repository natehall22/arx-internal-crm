/** @jest-environment node */
/**
 * People with no CRM login (pay emails only; Nathan 2026-12-22): the ONE user writer adds them with name + email, a banned auth user
 * with a random password, no invite / reset email and no permissions; turning them back on never lifts the ban; only an owner turns a
 * login on (lib/crm-login.ts, /api/admin/users).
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
const sendPasswordResetEmail = jest.fn(async (..._a: unknown[]) => ({ ok: true }))
jest.mock('@/lib/password-reset-email', () => ({ sendPasswordResetEmail: (...a: unknown[]) => sendPasswordResetEmail(...a) }))
jest.mock('@/lib/setter-email', () => ({ getCrmEmailFrom: () => 'x@example.com', getMailTransport: () => ({ sendMail: jest.fn() }) }))
jest.mock('@/lib/money-permission-guard', () => ({
  ...jest.requireActual('@/lib/money-permission-guard'),
  actorIsOwner: jest.fn(async () => true),
  isOwnerOnlyPermissionName: () => false,
  lockMoneyPermissions: (next: string[]) => next,
  ownerOnlyPermissionIds: jest.fn(async () => new Set<string>()),
}))

const appMeta = new Map<string, Record<string, unknown>>()
const updateUserById = jest.fn(async (id: string, patch: Record<string, unknown>) => {
  if (patch.app_metadata) appMeta.set(id, { ...(appMeta.get(id) ?? {}), ...(patch.app_metadata as Record<string, unknown>) })
  return { error: null }
})
const createUser = jest.fn(async (args: Record<string, unknown>) => {
  appMeta.set('u-new', (args.app_metadata as Record<string, unknown>) ?? {})
  return { data: { user: { id: 'u-new' } }, error: null }
})
const getUserById = jest.fn(async (id: string) => ({ data: { user: { id, app_metadata: appMeta.get(id) ?? {} } }, error: null }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ ...(db.client as object), auth: { admin: { updateUserById, createUser, getUserById, deleteUser: jest.fn() } } }),
}))

import { PATCH, POST, PUT } from '@/app/api/admin/users/route'
import { createServiceClient } from '@/lib/supabase/service'
import { NO_LOGIN_BAN } from '@/lib/crm-login'
import { defaultsToNoLogin } from '@/lib/crm-login-rule'
import { createTeamMember } from '@/lib/team-member-create'

const as = (id: string, role: string, extra: Record<string, unknown> = {}) => ({ authUser: { id, email: null }, profile: { id, org_id: 'org-a', role, active: true, ...extra } })
const req = (method: string, body: unknown) => new NextRequest('https://crm.example/api/admin/users', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const user = (id: string) => db.tables.users.find((u) => u.id === id)

beforeEach(() => {
  appMeta.clear()
  updateUserById.mockClear()
  createUser.mockClear()
  sendPasswordResetEmail.mockClear()
  authResult = as('u-admin', 'admin')
  db = createFakeDb({
    users: [
      { id: 'u-admin', org_id: 'org-a', role: 'admin', active: true, is_super_admin: false, email: 'a@a.test' },
      { id: 'u-owner', org_id: 'org-a', role: 'admin', active: true, is_super_admin: true, email: 'o@a.test' },
      { id: 'u-rep', org_id: 'org-a', role: 'sales_rep', active: true, email: 'rep@a.test' },
      { id: 'u-crew', org_id: 'org-a', role: 'field_tech', active: true, email: 'crew@a.test', crm_login: false },
    ],
    user_permissions: [],
  })
  appMeta.set('u-crew', { crm_login: false })
})

describe('adding a person with no CRM login', () => {
  it('creates a banned auth user with a random password, sends no invite, grants nothing', async () => {
    const res = await POST(req('POST', { email: 'jo@crew.test', full_name: 'Jo Crew', phone: '555', role: 'field_tech', no_login: true, permission_ids: ['p1'] }))
    expect(res.status).toBe(200)
    const args = createUser.mock.calls[0][0] as Record<string, unknown>
    expect(args.ban_duration).toBe(NO_LOGIN_BAN)
    expect(args.app_metadata).toEqual({ crm_login: false })
    expect(typeof args.password).toBe('string')
    expect((args.password as string).length).toBeGreaterThanOrEqual(32)
    expect(sendPasswordResetEmail).not.toHaveBeenCalled()
    expect(user('u-new')).toEqual(expect.objectContaining({ email: 'jo@crew.test', full_name: 'Jo Crew', phone: '555', role: 'field_tech', active: true, crm_login: false }))
    expect(db.tables.user_permissions).toHaveLength(0)
  })

  it('needs an email (pay previews go there) but no password', async () => {
    expect((await POST(req('POST', { full_name: 'No Mail', role: 'field_tech', no_login: true }))).status).toBe(400)
    expect(createUser).not.toHaveBeenCalled()
  })

  it('an admin or owner always needs a login', async () => {
    expect((await POST(req('POST', { email: 'x@y.test', full_name: 'X', role: 'admin', no_login: true }))).status).toBe(400)
    expect(createUser).not.toHaveBeenCalled()
  })

  it('an ordinary add is unchanged: password required, no ban', async () => {
    expect((await POST(req('POST', { email: 'r@y.test', full_name: 'R', role: 'sales_rep' }))).status).toBe(400)
    expect((await POST(req('POST', { email: 'r@y.test', full_name: 'R', role: 'sales_rep', password: 'secret12' }))).status).toBe(200)
    const args = createUser.mock.calls[0][0] as Record<string, unknown>
    expect(args.ban_duration).toBeUndefined()
    expect(args.password).toBe('secret12')
  })

  it('the shared writer (AI connector door) behaves the same', async () => {
    const made = await createTeamMember(createServiceClient(), { userId: 'u-admin', profile: { org_id: 'org-a', role: 'admin' } }, { email: 'k@crew.test', full_name: 'K', role: 'field_tech', no_login: true })
    expect(made.ok).toBe(true)
    expect((createUser.mock.calls[0][0] as Record<string, unknown>).ban_duration).toBe(NO_LOGIN_BAN)
  })
})

describe('turning people back on and turning a login on', () => {
  it('reactivating a no-login person keeps the ban; an ordinary person is unbanned', async () => {
    expect((await PUT(req('PUT', { id: 'u-crew', active: true }))).status).toBe(200)
    expect(updateUserById).toHaveBeenLastCalledWith('u-crew', { ban_duration: NO_LOGIN_BAN })
    expect((await PUT(req('PUT', { id: 'u-rep', active: true }))).status).toBe(200)
    expect(updateUserById).toHaveBeenLastCalledWith('u-rep', { ban_duration: 'none' })
  })

  it('the auth marker alone (column not there yet) still keeps the ban', async () => {
    delete user('u-crew')!.crm_login
    await PUT(req('PUT', { id: 'u-crew', active: true }))
    expect(updateUserById).toHaveBeenLastCalledWith('u-crew', { ban_duration: NO_LOGIN_BAN })
  })

  it('an unreadable login state keeps the ban and says so', async () => {
    getUserById.mockImplementationOnce(async () => ({ data: null, error: { message: 'down' } }) as never).mockImplementationOnce(async () => ({ data: null, error: { message: 'down' } }) as never)
    delete user('u-crew')!.crm_login
    const res = await PUT(req('PUT', { id: 'u-crew', active: true }))
    expect((await res.json()).warning).toMatch(/sign-in stays off/)
    expect(updateUserById).toHaveBeenLastCalledWith('u-crew', { ban_duration: NO_LOGIN_BAN })
  })

  it('one failed auth read is retried', async () => {
    getUserById.mockImplementationOnce(async () => ({ data: null, error: { message: 'blip' } }) as never)
    delete user('u-crew')!.crm_login
    await PUT(req('PUT', { id: 'u-crew', active: true }))
    expect(updateUserById).toHaveBeenLastCalledWith('u-crew', { ban_duration: NO_LOGIN_BAN })
  })

  it('an unreadable login state never blocks an ordinary password reset (the sign-in ban still protects)', async () => {
    getUserById.mockImplementationOnce(async () => ({ data: null, error: { message: 'down' } }) as never).mockImplementationOnce(async () => ({ data: null, error: { message: 'down' } }) as never)
    expect((await PATCH(req('PATCH', { userId: 'u-rep', action: 'reset_password' }))).status).toBe(200)
  })

  it('the edit sheet asks the login state (works before the column exists)', async () => {
    delete user('u-crew')!.crm_login
    const r = await PATCH(req('PATCH', { userId: 'u-crew', action: 'login_state' }))
    expect(await r.json()).toEqual({ state: 'off', canTurnOnLogin: false })
    authResult = as('u-owner', 'admin', { is_super_admin: true })
    const r2 = await PATCH(req('PATCH', { userId: 'u-rep', action: 'login_state' }))
    expect(await r2.json()).toEqual({ state: 'on', canTurnOnLogin: true })
  })

  it('a password reset is refused for a no-login person (it would not let them in)', async () => {
    const res = await PATCH(req('PATCH', { userId: 'u-crew', action: 'reset_password' }))
    expect(res.status).toBe(409)
    expect(sendPasswordResetEmail).not.toHaveBeenCalled()
    expect((await PATCH(req('PATCH', { userId: 'u-rep', action: 'reset_password' }))).status).toBe(200)
  })

  it('only an owner turns a login on: ban lifted, markers cleared, set-password email sent', async () => {
    expect((await PATCH(req('PATCH', { userId: 'u-crew', action: 'enable_login' }))).status).toBe(403)
    expect(updateUserById).not.toHaveBeenCalled()
    authResult = as('u-owner', 'admin', { is_super_admin: true })
    expect((await PATCH(req('PATCH', { userId: 'u-crew', action: 'enable_login' }))).status).toBe(200)
    expect(updateUserById).toHaveBeenCalledWith('u-crew', { ban_duration: 'none', app_metadata: { crm_login: true } })
    expect(user('u-crew')!.crm_login).toBe(true)
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1)
  })

  it('a switched-off person cannot get a login turned on', async () => {
    authResult = as('u-owner', 'admin', { is_super_admin: true })
    user('u-crew')!.active = false
    expect((await PATCH(req('PATCH', { userId: 'u-crew', action: 'enable_login' }))).status).toBe(409)
  })
})

describe('the one default rule', () => {
  it('a crew member who is not a lead starts with no login; a lead and every other role start with one', () => {
    expect(defaultsToNoLogin({ role: 'field_tech', crewLead: false })).toBe(true)
    expect(defaultsToNoLogin({ role: 'field_tech', crewLead: true })).toBe(false)
    expect(defaultsToNoLogin({ role: 'sales_rep', crewLead: false })).toBe(false)
    expect(defaultsToNoLogin({ role: 'operations', crewLead: false })).toBe(false)
  })
})
