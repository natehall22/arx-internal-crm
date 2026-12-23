/** @jest-environment node */
/**
 * Security batch S1 (2026-12-22): account takeover, owner escalation, self-escalation, managers creating powerful accounts and
 * deactivated people on the hand-rolled cookie routes. The REAL guards run (lib/money-permission-guard.ts, lib/role-presets.ts,
 * lib/supabase/active-session.ts) over an in-memory database; only sign-in and mail are faked.
 */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

let authResult: unknown = null
jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => {
    if (!authResult) throw new Error('Unauthorized')
    return authResult
  }),
}))
const sendMail = jest.fn(async (..._a: unknown[]) => ({}))
jest.mock('@/lib/setter-email', () => ({ getCrmEmailFrom: async () => 'crm@example.test', getMailTransport: () => ({ sendMail }) }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://a.example.test' }))
let mockFence: unknown = { kind: 'open' }
jest.mock('@/lib/company-host-server', () => ({ getRequestCompanyFence: async () => mockFence }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrandResult: async () => ({ ok: true, brand: { name: 'Acme' } }) }))

// The cookie routes check the token with an anon client: token "tok-<user id>" belongs to that user.
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getUser: async (t?: string) =>
        t && t.startsWith('tok-') ? { data: { user: { id: t.slice(4), email: `${t.slice(4)}@example.test` } }, error: null } : { data: { user: null }, error: { message: 'bad' } },
    },
  }),
}))

const updateUserById = jest.fn(async (..._a: unknown[]) => ({ error: null as null | { message: string } }))
const createUser = jest.fn(async (..._a: unknown[]) => ({ data: { user: { id: 'u-new' } }, error: null }))
const generateLink = jest.fn(async (..._a: unknown[]) => ({ data: { properties: { action_link: 'https://x/verify?redirect_to=y' } }, error: null }))
const rpcCalls: string[] = []
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ ...(db.client as object), auth: { admin: { updateUserById, createUser, generateLink, deleteUser: jest.fn(), getUserById: jest.fn(async () => ({ data: { user: { app_metadata: {} } }, error: null })) } } }),
}))

import { POST as createUserRoute, PUT as editUser, GET as listUsers } from '@/app/api/admin/users/route'
import { POST as grantPermission, DELETE as revokePermission } from '@/app/api/permissions/route'
import { PUT as saveUserPermissions } from '@/app/api/admin/user-permissions/route'
import { GET as listRoles, POST as createRole, PUT as editRole } from '@/app/api/admin/roles/route'
import { GET as getSettings } from '@/app/api/admin/settings/route'
import { GET as getLeads } from '@/app/api/leads/route'
import { GET as getProposals } from '@/app/api/proposals/route'
import { profileGateRefusal } from '@/lib/supabase/active-session'
import { assignableRoles, roleChangeRefusal } from '@/lib/role-presets'
import { accessEditRefusal, isOwnerOnlyPermissionName } from '@/lib/money-permission-guard'

type Row = Record<string, unknown>
const PROFILES: Record<string, Row> = {
  'u-own': { id: 'u-own', org_id: 'org-a', role: 'admin', is_super_admin: true, active: true, full_name: 'Olive Owner', email: 'owner@example.test' },
  'u-own2': { id: 'u-own2', org_id: 'org-a', role: 'owner', is_super_admin: false, active: true, full_name: 'Second Owner', email: 'owner2@example.test' },
  'u-adm': { id: 'u-adm', org_id: 'org-a', role: 'admin', is_super_admin: false, active: true, full_name: 'Adam Admin', email: 'admin@example.test' },
  'u-adm2': { id: 'u-adm2', org_id: 'org-a', role: 'admin', is_super_admin: false, active: true, full_name: 'Other Admin', email: 'admin2@example.test' },
  'u-rm': { id: 'u-rm', org_id: 'org-a', role: 'regional_manager', is_super_admin: false, active: true, custom_role_id: 'cr-mine', full_name: 'Rita Regional', email: 'rm@example.test' },
  'u-rep': { id: 'u-rep', org_id: 'org-a', role: 'sales_rep', is_super_admin: false, active: true, full_name: 'Rex Rep', email: 'rep@example.test' },
  'u-ops': { id: 'u-ops', org_id: 'org-a', role: 'operations', is_super_admin: false, active: true, full_name: 'Opal Ops', email: 'ops@example.test' },
  'u-boss': { id: 'u-boss', org_id: 'org-a', role: 'custom', is_super_admin: false, active: true, custom_role_id: 'cr-full', full_name: 'Bo Boss', email: 'boss@example.test' },
  'u-sm': { id: 'u-sm', org_id: 'org-a', role: 'sales_manager', is_super_admin: false, active: true, full_name: 'Sam Manager', email: 'sm@example.test' },
  'u-off': { id: 'u-off', org_id: 'org-a', role: 'admin', is_super_admin: false, active: false, full_name: 'Gone Admin', email: 'gone@example.test' },
}
const as = (id: string) => ({ authUser: { id, email: null }, profile: { ...PROFILES[id] } })
const json = (url: string, method: string, body?: unknown, cookieUser?: string) =>
  new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cookieUser ? { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: `tok-${cookieUser}` }))}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const user = (id: string) => db.tables.users.find((u) => u.id === id) as Row
const perms = (id: string) => db.tables.user_permissions.filter((p) => p.user_id === id).map((p) => p.permission_id)
const put = (body: Row) => editUser(json('https://crm.example/api/admin/users', 'PUT', body))
const create = (body: Row) => createUserRoute(json('https://crm.example/api/admin/users', 'POST', body))
const grant = (user_id: string, permission_name: string) => grantPermission(json('https://crm.example/api/permissions', 'POST', { user_id, permission_name }))

beforeEach(() => {
  updateUserById.mockClear()
  createUser.mockClear()
  sendMail.mockClear()
  rpcCalls.length = 0
  mockFence = { kind: 'open' }
  authResult = as('u-adm')
  db = createFakeDb(
    {
      users: Object.values(PROFILES).map((p) => ({ custom_role_id: null, ...p })),
      permissions: [
        { id: 'p-full', name: 'admin:full' },
        { id: 'p-fin', name: 'reports:financials' },
        { id: 'p-leads', name: 'leads:view' },
      ],
      user_permissions: [{ user_id: 'u-rep', org_id: 'org-a', permission_id: 'p-leads' }],
      custom_roles: [
        { id: 'cr-full', org_id: 'org-a', name: 'boss', display_name: 'Boss' },
        { id: 'cr-plain', org_id: 'org-a', name: 'helper', display_name: 'Helper' },
        { id: 'cr-mine', org_id: 'org-a', name: 'rm_role', display_name: 'RM role' },
      ],
      role_permissions: [
        { role_id: 'cr-full', permission_id: 'p-full' },
        { role_id: 'cr-plain', permission_id: 'p-leads' },
        { role_id: 'cr-mine', permission_id: 'p-leads' },
      ],
      orgs: [{ id: 'org-a', name: 'Acme', settings: {} }],
    },
    {
      onRpc: (name) => rpcCalls.push(name),
      rpc: { revoke_user_sessions: () => 1 },
    }
  )
})

describe('1. account takeover: only an owner changes an owner', () => {
  test("an admin cannot change an owner's email, role or sign-in", async () => {
    for (const target of ['u-own', 'u-own2']) {
      expect((await put({ id: target, email: 'attacker@example.test' })).status).toBe(403)
      expect((await put({ id: target, role: 'sales_rep' })).status).toBe(403)
      expect((await put({ id: target, active: false })).status).toBe(403)
      expect((await put({ id: target, custom_role_id: 'cr-plain' })).status).toBe(403)
    }
    expect(user('u-own').email).toBe('owner@example.test')
    expect(user('u-own2').role).toBe('owner')
    expect(updateUserById).not.toHaveBeenCalled()
    expect(sendMail).not.toHaveBeenCalled()
  })

  test("an admin cannot change another admin's email either", async () => {
    expect((await put({ id: 'u-adm2', email: 'attacker@example.test' })).status).toBe(403)
    expect(user('u-adm2').email).toBe('admin2@example.test')
  })

  test('an admin can still edit an owner\u2019s name and phone, and a rep\u2019s email (the old address is told)', async () => {
    expect((await put({ id: 'u-own', phone: '555', full_name: 'Olive O.' })).status).toBe(200)
    expect(user('u-own').phone).toBe('555')
    expect((await put({ id: 'u-rep', email: 'rex@example.test' })).status).toBe(200)
    expect(user('u-rep').email).toBe('rex@example.test')
    expect(sendMail).toHaveBeenCalledTimes(1)
    const mail = sendMail.mock.calls[0][0] as { to: string; html: string }
    expect(mail.to).toBe('rep@example.test')
    expect(mail.html).toContain('re***@example.test')
    expect(mail.html).toContain('Adam Admin')
  })

  test("an owner can change an owner's email; the old address gets the notice", async () => {
    authResult = as('u-own')
    expect((await put({ id: 'u-own2', email: 'new-owner2@example.test' })).status).toBe(200)
    expect(user('u-own2').email).toBe('new-owner2@example.test')
    expect((sendMail.mock.calls[0][0] as { to: string }).to).toBe('owner2@example.test')
  })
})

describe('2. owner escalation', () => {
  test('an admin cannot make anyone an owner, admin or operations person, by edit or by create', async () => {
    for (const role of ['owner', 'admin', 'operations']) {
      expect((await put({ id: 'u-rep', role })).status).toBe(403)
      expect((await create({ email: `${role}@x.test`, full_name: 'X', role })).status).toBe(403)
    }
    expect(user('u-rep').role).toBe('sales_rep')
    expect(createUser).not.toHaveBeenCalled()
  })

  test('an unknown role is refused (no free text into users.role)', async () => {
    expect((await put({ id: 'u-rep', role: 'superuser' })).status).toBe(403)
    expect((await create({ email: 'x@x.test', full_name: 'X', role: 'superuser' })).status).toBe(400)
  })

  test('an admin cannot demote another admin', async () => {
    expect((await put({ id: 'u-adm2', role: 'sales_rep' })).status).toBe(403)
    expect(user('u-adm2').role).toBe('admin')
  })

  test('an owner can give and remove owner / admin / operations, and the write names the owner for the database guard', async () => {
    authResult = as('u-own')
    expect((await put({ id: 'u-rep', role: 'owner' })).status).toBe(200)
    expect(user('u-rep').role).toBe('owner')
    expect(db.sentHeaders).toContainEqual({ table: 'users', name: 'x-capitol-actor', value: 'u-own' })
    expect((await put({ id: 'u-rep', role: 'operations' })).status).toBe(200)
    expect((await put({ id: 'u-adm2', role: 'sales_rep' })).status).toBe(200)
    const res = await create({ email: 'boss@x.test', full_name: 'Boss', role: 'owner', password: 'chosen-by-owner' })
    expect(res.status).toBe(200)
    expect((createUser.mock.calls[0][0] as { password: string }).password).toBe('chosen-by-owner')
    expect(db.tables.users.find((u) => u.id === 'u-new')?.role).toBe('owner')
  })

  test('the role table (pure)', () => {
    expect(assignableRoles('admin', false)).not.toEqual(expect.arrayContaining(['admin']))
    expect(assignableRoles('admin', false)).not.toContain('operations')
    expect(assignableRoles('admin', true)).toEqual(expect.arrayContaining(['admin', 'operations', 'owner']))
    expect(assignableRoles('sales_manager', false)).toEqual([])
    expect(roleChangeRefusal({ role: 'admin', isOwner: false }, 'operations', 'sales_rep')).toMatch(/owner/)
    expect(roleChangeRefusal({ role: 'admin', isOwner: false }, 'closer', 'sales_rep')).toBeNull()
  })
})

describe('3. self-escalation', () => {
  beforeEach(() => {
    authResult = as('u-rm')
  })

  test('admin:full is owner-only, like the money permissions', () => {
    expect(isOwnerOnlyPermissionName('admin:full')).toBe(true)
    expect(isOwnerOnlyPermissionName('reports:financials')).toBe(true)
    expect(isOwnerOnlyPermissionName('leads:view')).toBe(false)
  })

  test('a regional manager cannot grant themselves anything', async () => {
    expect((await grant('u-rm', 'leads:view')).status).toBe(403)
    expect((await grant('u-rm', 'admin:full')).status).toBe(403)
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-rm', permission_ids: ['p-full', 'p-leads'] }))).status).toBe(403)
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-rm', permission_ids: [], custom_role_id: 'cr-full' }))).status).toBe(403)
    expect(perms('u-rm')).toEqual([])
    expect(user('u-rm').custom_role_id).toBe('cr-mine')
  })

  test('a regional manager cannot grant admin:full to anyone, nor hand out a role carrying it', async () => {
    expect((await grant('u-rep', 'admin:full')).status).toBe(403)
    const res = await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-rep', permission_ids: ['p-leads', 'p-full'] }))
    expect(res.status).toBe(200)
    expect(perms('u-rep')).toEqual(['p-leads'])
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-rep', custom_role_id: 'cr-full' }))).status).toBe(403)
    expect(user('u-rep').custom_role_id).toBeNull()
    // an ordinary role is still fine
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-rep', permission_ids: ['p-leads'], custom_role_id: 'cr-plain' }))).status).toBe(200)
    expect(user('u-rep').custom_role_id).toBe('cr-plain')
  })

  test("a regional manager cannot touch an admin's or owner's access", async () => {
    expect((await grant('u-adm', 'leads:view')).status).toBe(403)
    expect((await revokePermission(json('https://crm.example/api/permissions?user_id=u-own&permission_name=leads:view', 'DELETE'))).status).toBe(403)
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-own', permission_ids: [] }))).status).toBe(403)
  })

  test('a regional manager can still grant an ordinary permission to a rep', async () => {
    expect((await grant('u-rep', 'leads:view')).status).toBe(200)
  })

  test('custom roles: admin:full is dropped from a role a regional manager makes or edits; their own role is off limits', async () => {
    const made = await createRole(json('https://crm.example/api/admin/roles', 'POST', { name: 'sneaky', display_name: 'Sneaky', permission_ids: ['p-full', 'p-leads'] }, 'u-rm'))
    expect(made.status).toBe(200)
    const roleId = (await made.json()).role.id
    expect(db.tables.role_permissions.filter((r) => r.role_id === roleId).map((r) => r.permission_id)).toEqual(['p-leads'])
    expect((await editRole(json('https://crm.example/api/admin/roles', 'PUT', { id: 'cr-plain', display_name: 'Helper', permission_ids: ['p-full', 'p-leads'] }, 'u-rm'))).status).toBe(200)
    expect(db.tables.role_permissions.filter((r) => r.role_id === 'cr-plain').map((r) => r.permission_id)).toEqual(['p-leads'])
    expect((await editRole(json('https://crm.example/api/admin/roles', 'PUT', { id: 'cr-mine', display_name: 'RM role', permission_ids: ['p-leads', 'p-fin'] }, 'u-rm'))).status).toBe(403)
  })

  test('the access rule (pure)', () => {
    expect(accessEditRefusal({ id: 'a', isOwner: false }, { id: 'a', role: 'sales_manager' })).toMatch(/your own/)
    expect(accessEditRefusal({ id: 'a', isOwner: true }, { id: 'a', role: 'admin', is_super_admin: true })).toBeNull()
    expect(accessEditRefusal({ id: 'a', isOwner: false }, { id: 'b', role: 'operations' })).toMatch(/owner/)
    expect(accessEditRefusal({ id: 'a', isOwner: false }, { id: 'b', role: 'sales_rep', is_super_admin: true })).toMatch(/owner/)
    expect(accessEditRefusal({ id: 'a', isOwner: true }, { id: 'b', role: 'admin' })).toBeNull()
  })

  test('an owner can grant admin:full, give a role carrying it, and edit an admin', async () => {
    authResult = as('u-own')
    expect((await grant('u-adm', 'admin:full')).status).toBe(200)
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-rep', permission_ids: ['p-full'], custom_role_id: 'cr-full' }))).status).toBe(200)
    expect(perms('u-rep')).toEqual(['p-full'])
    expect(user('u-rep').custom_role_id).toBe('cr-full')
  })
})

describe('4. managers creating powerful accounts', () => {
  beforeEach(() => {
    authResult = as('u-rm')
  })

  test('a regional manager cannot create operations, admin or owner, nor give a full-access custom role', async () => {
    for (const role of ['operations', 'admin', 'owner', 'regional_manager']) {
      expect((await create({ email: `${role}@x.test`, full_name: 'X', role })).status).toBe(403)
    }
    expect((await create({ email: 'c@x.test', full_name: 'X', role: 'custom', custom_role_id: 'cr-full' })).status).toBe(403)
    expect(createUser).not.toHaveBeenCalled()
  })

  test('a regional manager creates a rep by invite: their typed password is not used, admin:full is dropped', async () => {
    const res = await create({ email: 'new@x.test', full_name: 'New Rep', role: 'sales_rep', password: 'manager-chose', permission_ids: ['p-full', 'p-leads'] })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.invited).toBe(true)
    expect(body.inviteSent).toBe(true)
    expect(body.moneyAccessRemoved).toBe(true)
    const arg = createUser.mock.calls[0][0] as { password: string }
    expect(arg.password).not.toBe('manager-chose')
    expect(arg.password.length).toBeGreaterThanOrEqual(32)
    expect(perms('u-new')).toEqual(['p-leads'])
    expect((sendMail.mock.calls[0][0] as { to: string; subject: string }).subject).toBe('You have been added to Acme')
  })

  test('the Users screen is told which roles this person may give', async () => {
    const body = await (await listUsers(json('https://crm.example/api/admin/users', 'GET'))).json()
    expect(body.assignableRoles).toContain('sales_rep')
    expect(body.assignableRoles).not.toContain('operations')
    expect(body.canTurnOnLogin).toBe(false)
  })
})

describe('5. deactivated people', () => {
  test('the gate (pure): inactive, other company, no profile, lookup down', () => {
    const open = { kind: 'open' } as const
    expect(profileGateRefusal({ org_id: 'o', active: true }, open)).toBeNull()
    expect(profileGateRefusal({ org_id: 'o', active: null }, open)).toBeNull()
    expect(profileGateRefusal({ org_id: 'o', active: false }, open)).toBe('inactive')
    expect(profileGateRefusal(null, open)).toBe('no_profile')
    expect(profileGateRefusal({ org_id: 'o' }, { kind: 'org', orgId: 'other' } as never)).toBe('no_profile')
    expect(profileGateRefusal({ org_id: 'o' }, { kind: 'closed', reason: 'lookup_error' } as never)).toBe('company_unavailable')
  })

  test('a deactivated person gets 401 on the formerly hand-checked routes; an active admin still gets in', async () => {
    const calls: Array<[string, Promise<Response>]> = [
      ['admin/roles', listRoles(json('https://crm.example/api/admin/roles', 'GET', undefined, 'u-off'))],
      ['admin/settings', getSettings(json('https://crm.example/api/admin/settings', 'GET', undefined, 'u-off'))],
      ['leads', getLeads(json('https://crm.example/api/leads', 'GET', undefined, 'u-off'))],
      ['proposals', getProposals(json('https://crm.example/api/proposals', 'GET', undefined, 'u-off'))],
    ]
    for (const [name, p] of calls) expect([name, (await p).status]).toEqual([name, 401])
    expect((await listRoles(json('https://crm.example/api/admin/roles', 'GET', undefined, 'u-adm'))).status).toBe(200)
  })

  test('switching someone off bans them and ends every session', async () => {
    expect((await put({ id: 'u-rep', active: false })).status).toBe(200)
    expect(user('u-rep').active).toBe(false)
    expect(updateUserById).toHaveBeenCalledWith('u-rep', { ban_duration: '876000h' })
    expect(rpcCalls).toContain('revoke_user_sessions')
  })

  test('a failed ban is reported, not hidden', async () => {
    updateUserById.mockResolvedValueOnce({ error: { message: 'auth down' } })
    const body = await (await put({ id: 'u-rep', active: false })).json()
    expect(body.warning).toMatch(/could not be blocked/)
  })
})

describe('review round 1', () => {
  test('a plain admin cannot switch off, re-role or re-custom-role another admin or an operations person', async () => {
    for (const target of ['u-adm2', 'u-ops']) {
      expect((await put({ id: target, active: false })).status).toBe(403)
      expect((await put({ id: target, custom_role_id: 'cr-plain' })).status).toBe(403)
      expect((await put({ id: target, email: 'x@example.test' })).status).toBe(403)
      expect(user(target).active).toBe(true)
      expect(user(target).custom_role_id).toBeNull()
    }
    expect((await put({ id: 'u-ops', role: 'sales_rep' })).status).toBe(403)
    expect(updateUserById).not.toHaveBeenCalled()
    // name / phone stay editable
    expect((await put({ id: 'u-ops', phone: '777' })).status).toBe(200)
  })

  test('a sales manager cannot touch an admin or an owner at all', async () => {
    authResult = as('u-sm')
    for (const target of ['u-adm', 'u-own']) expect((await put({ id: target, phone: '1' })).status).toBe(403)
  })

  test('an owner can switch off an admin and an operations person', async () => {
    authResult = as('u-own')
    expect((await put({ id: 'u-adm2', active: false })).status).toBe(200)
    expect((await put({ id: 'u-ops', active: false })).status).toBe(200)
    expect(user('u-ops').active).toBe(false)
  })

  test('removing or replacing a custom role that carries full / money access is owner-only, on both screens', async () => {
    expect((await put({ id: 'u-boss', custom_role_id: null })).status).toBe(403)
    expect((await put({ id: 'u-boss', custom_role_id: 'cr-plain' })).status).toBe(403)
    authResult = as('u-rm')
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-boss', permission_ids: [], custom_role_id: null }))).status).toBe(403)
    expect(user('u-boss').custom_role_id).toBe('cr-full')
    authResult = as('u-own')
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-boss', permission_ids: [], custom_role_id: 'cr-plain' }))).status).toBe(200)
    expect(user('u-boss').custom_role_id).toBe('cr-plain')
  })

  test('an owner may edit their own permission list; a non-owner still may not', async () => {
    authResult = as('u-own')
    expect((await saveUserPermissions(json('https://crm.example/api/admin/user-permissions', 'PUT', { user_id: 'u-own', permission_ids: ['p-leads'] }))).status).toBe(200)
    expect(perms('u-own')).toEqual(['p-leads'])
    expect((await grant('u-own', 'reports:financials')).status).toBe(200)
    authResult = as('u-adm')
    expect((await grant('u-adm', 'leads:view')).status).toBe(403)
  })

  test('company lookup down: the hand-rolled routes answer 503, not 401', async () => {
    mockFence = { kind: 'closed', reason: 'lookup_error' }
    expect((await listRoles(json('https://crm.example/api/admin/roles', 'GET', undefined, 'u-adm'))).status).toBe(503)
    expect((await getLeads(json('https://crm.example/api/leads', 'GET', undefined, 'u-adm'))).status).toBe(503)
  })

  test('the sub-login block still holds alongside the role table, even for an owner', async () => {
    authResult = as('u-own')
    const edit = await put({ id: 'u-rep', role: 'sub' })
    expect(edit.status).toBe(400)
    expect((await edit.json()).error).toMatch(/Subcontractor logins/)
    const made = await create({ email: 'sub@x.test', full_name: 'Sub', role: 'sub', password: 'owner-chosen' })
    expect(made.status).toBe(400)
    expect(user('u-rep').role).toBe('sales_rep')
    expect(createUser).not.toHaveBeenCalled()
  })
})
