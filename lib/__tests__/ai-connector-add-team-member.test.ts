/** @jest-environment node */
/**
 * add_team_member (owner decision 2026-12-18): the AI prepares, the person approves; the save is the Users screen's own writer
 * (createTeamMember). Roles are the screen's list minus admin / owner / operations; custom roles admin-only, money roles owner-only;
 * another company's sign-in is never named; the AI never sees or chooses a password.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { ToolError, type ToolContext } from '@/lib/ai-connector/tools/types'

let mockOwner = false
jest.mock('@/lib/money-permission-guard', () => ({
  ...jest.requireActual('@/lib/money-permission-guard'),
  actorIsOwner: jest.fn(async () => mockOwner),
  lockMoneyPermissions: (next: string[]) => next,
  ownerOnlyPermissionIds: jest.fn(async () => new Set(['perm-money'])),
}))
let mockFeatures = { canvassing: true, servicePlans: false, timeTracking: false }
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async () => mockFeatures }))
const mockSend = jest.fn(async (..._a: unknown[]) => ({ ok: true }))
jest.mock('@/lib/password-reset-email', () => ({ sendPasswordResetEmail: (...a: unknown[]) => mockSend(...a) }))

import { addTeamMemberTool } from '@/lib/ai-connector/tools/team'

const ORG = 'org-a'
let db: ReturnType<typeof createFakeDb>
const createUser = jest.fn(async (..._a: unknown[]) => ({ data: { user: { id: 'u-new' } }, error: null as null | { message: string } }))

function ctxAs(role: string, over: Partial<ToolContext> = {}): ToolContext {
  const admin = { ...(db.client as object), from: (db.client as { from: unknown }).from, auth: { admin: { createUser, deleteUser: jest.fn() } } }
  return { admin: admin as never, profile: { id: 'u-me', org_id: ORG, role } as never, userId: 'u-me', orgId: ORG, clientName: 'Claude', ...over }
}
const prepare = (ctx: ToolContext, args: Record<string, unknown>) => addTeamMemberTool.write.prepare(ctx, addTeamMemberTool.schema.parse(args))
const apply = (ctx: ToolContext, args: Record<string, unknown>) => addTeamMemberTool.write.apply(ctx, addTeamMemberTool.schema.parse(args), 'chg-1')
const fail = async (p: Promise<unknown>) => {
  try {
    await p
    return null
  } catch (e) {
    return e as ToolError
  }
}
const base = { full_name: 'Jamie New', email: 'Jamie.New@Example.com', role: 'Sales Rep' }

beforeEach(() => {
  mockOwner = false
  mockFeatures = { canvassing: true, servicePlans: false, timeTracking: false }
  mockSend.mockReset().mockResolvedValue({ ok: true })
  createUser.mockClear()
  db = createFakeDb({
    users: [
      { id: 'u-me', org_id: ORG, role: 'admin', active: true, email: 'me@example.com' },
      { id: 'u-old', org_id: ORG, role: 'sales_rep', active: false, email: 'Old.Rep@example.com' },
      { id: 'u-und', org_id: ORG, role: 'sales_rep', active: true, email: 'axb@example.com' }, { id: 'u-und2', org_id: ORG, role: 'sales_rep', active: true, email: 'c_d@example.com' },
      { id: 'u-far', org_id: 'org-b', role: 'sales_rep', active: true, email: 'far@example.com' },
    ],
    custom_roles: [
      { id: 'cr-office', org_id: ORG, display_name: 'Office' },
      { id: 'cr-books', org_id: ORG, display_name: 'Bookkeeper' },
      { id: 'cr-far', org_id: 'org-b', display_name: 'Far Role' },
      { id: 'cr-full', org_id: ORG, display_name: 'Partner' },
      { id: 'cr-hr', org_id: ORG, display_name: 'Hiring' },
      { id: 'cr-set', org_id: ORG, display_name: 'Settings Keeper' },
      { id: 'cr-ghost', org_id: ORG, display_name: 'Ghost' },
    ],
    role_permissions: [
      { role_id: 'cr-office', permission_id: 'perm-leads' },
      { role_id: 'cr-books', permission_id: 'perm-money' },
      { role_id: 'cr-full', permission_id: 'perm-full' },
      { role_id: 'cr-hr', permission_id: 'perm-users' },
      { role_id: 'cr-set', permission_id: 'perm-settings' },
      { role_id: 'cr-ghost', permission_id: 'perm-gone' },
    ],
    permissions: [
      { id: 'perm-leads', name: 'leads:view' },
      { id: 'perm-money', name: 'reports:financials' },
      { id: 'perm-full', name: 'admin:full' },
      { id: 'perm-users', name: 'users:create' },
      { id: 'perm-settings', name: 'admin:settings' },
    ],
    permission_denials: [],
    user_permissions: [],
  })
})

describe('prepare', () => {
  it('an admin gets the exact preview: who, sign-in email, role, and that an invite email goes out on Approve', async () => {
    const p = await prepare(ctxAs('admin'), { ...base, phone: '704-555-0101' })
    expect(p.title).toBe('Add a team member')
    expect(p.lines).toEqual([
      { label: 'Name', value: 'Jamie New' },
      { label: 'Email (their sign-in)', value: 'jamie.new@example.com' },
      { label: 'Phone', value: '704-555-0101' },
      { label: 'Role', value: 'Sales Rep' },
      { label: 'Invite email', value: expect.stringMatching(/When you tap Approve, an email goes to jamie\.new@example\.com/) },
    ])
    expect(db.writes).toEqual([])
  })
  it('the Users screen door: admin, owner and regional managers only', async () => {
    for (const role of ['admin', 'owner', 'regional_manager', 'regional_setter_manager']) expect(await fail(prepare(ctxAs(role), base))).toBeNull()
    for (const role of ['sales_manager', 'operations', 'sales_rep', 'setter', 'canvasser', 'field_tech', 'inside_sales', 'custom']) {
      expect((await fail(prepare(ctxAs(role), base)))?.reason).toBe('no_permission')
    }
  })
  it('a profile from another company than the connection is refused', async () => {
    expect((await fail(prepare(ctxAs('admin', { orgId: 'org-b' }), base)))?.reason).toBe('no_permission')
  })
  it.each(['Admin', 'owner', 'Operations', 'custom'])('never the %s role', async (role) => {
    expect((await fail(prepare(ctxAs('owner'), { ...base, role })))?.reason).toBe('role_not_assignable')
  })
  it('roles the company does not use are refused (setter with canvassing off, field tech without crews)', async () => {
    mockFeatures = { canvassing: false, servicePlans: false, timeTracking: false }
    expect((await fail(prepare(ctxAs('admin'), { ...base, role: 'Setter' })))?.reason).toBe('role_not_offered')
    expect((await fail(prepare(ctxAs('admin'), { ...base, role: 'field_tech' })))?.reason).toBe('role_not_offered')
  })
  it('an unknown role lists only what the AI can give (no admin / operations)', async () => {
    const e = await fail(prepare(ctxAs('admin'), { ...base, role: 'Wizard' }))
    expect(e?.reason).toBe('role_unknown')
    expect(e?.message).toMatch(/Sales Rep/)
    expect(e?.message).toMatch(/Office/)
    expect(e?.message).not.toMatch(/Admin|Operations|Far Role|Manager/)
  })
  it.each(['Regional Manager', 'regional_setter_manager', 'Sales Manager', 'setter_manager'])('built-in roles that manage people or teams (%s) are refused, even for the owner', async (role) => {
    mockOwner = true
    for (const caller of ['owner', 'admin', 'regional_manager']) {
      const e = await fail(prepare(ctxAs(caller), { ...base, role }))
      expect(`${caller}: ${e?.reason}`).toBe(`${caller}: role_admin_power`)
      expect(e?.message).toMatch(/Users screen/)
    }
  })
  it.each(['Sales Rep', 'Inside Sales', 'Setter', 'Call Center', 'Canvasser'])('the plain built-in role %s is still given', async (role) => {
    expect(await fail(prepare(ctxAs('admin'), { ...base, role }))).toBeNull()
  })
  it('custom roles: by name for an admin; never for a regional manager; another company’s role is unknown', async () => {
    const p = await prepare(ctxAs('admin'), { ...base, role: 'office' })
    expect(p.lines.find((l) => l.label === 'Role')?.value).toBe('Office')
    expect((await fail(prepare(ctxAs('regional_manager'), { ...base, role: 'Office' })))?.reason).toBe('custom_role_admin_only')
    expect((await fail(prepare(ctxAs('admin'), { ...base, role: 'Far Role' })))?.reason).toBe('role_unknown')
  })
  it('a custom role carrying money access: only the owner', async () => {
    expect((await fail(prepare(ctxAs('admin'), { ...base, role: 'Bookkeeper' })))?.reason).toBe('role_money')
    mockOwner = true
    expect(await fail(prepare(ctxAs('owner'), { ...base, role: 'Bookkeeper' }))).toBeNull()
  })
  it.each(['Partner', 'Hiring', 'Settings Keeper'])('a custom role giving full access or managing people/settings (%s) is refused, even for the owner', async (role) => {
    mockOwner = true
    expect((await fail(prepare(ctxAs('owner'), { ...base, role })))?.reason).toBe('role_admin_power')
    expect((await fail(prepare(ctxAs('admin'), { ...base, role })))?.reason).toBe('role_admin_power')
  })
  it('fails closed: an unreadable grant list, or a grant whose permission cannot be named, refuses', async () => {
    expect((await fail(prepare(ctxAs('admin'), { ...base, role: 'Ghost' })))?.reason).toBe('role_unreadable')
    const ctx = ctxAs('admin')
    const realFrom = (ctx.admin as unknown as { from: (t: string) => unknown }).from
    ;(ctx.admin as unknown as { from: unknown }).from = (t: string) =>
      t === 'role_permissions' ? { select: () => ({ eq: async () => ({ data: null, error: { message: 'boom' } }) }) } : realFrom(t)
    expect((await fail(prepare(ctx, { ...base, role: 'Office' })))?.reason).toBe('role_unreadable')
  })
  it('someone already in this company (any case, switched off too) is refused; an email elsewhere is not looked up', async () => {
    expect((await fail(prepare(ctxAs('admin'), { ...base, email: 'me@EXAMPLE.com' })))?.reason).toBe('already_member')
    const off = await fail(prepare(ctxAs('admin'), { ...base, email: 'old.rep@example.com' }))
    expect(off?.message).toMatch(/switched off/)
    expect(await fail(prepare(ctxAs('admin'), { ...base, email: 'far@example.com' }))).toBeNull()
    // `_` is not a wildcard: a_b@ is not axb@ (on file), while c_d@ (on file, with its underscore) is still found
    expect(await fail(prepare(ctxAs('admin'), { ...base, email: 'a_b@example.com' }))).toBeNull()
    expect((await fail(prepare(ctxAs('admin'), { ...base, email: 'C_D@example.com' })))?.reason).toBe('already_member')
  })
  it('strict args: no password, org, permissions or team can be passed', () => {
    for (const extra of [{ password: 'x12345' }, { org_id: 'org-b' }, { permission_ids: ['perm-money'] }, { team_id: 't' }]) {
      expect(addTeamMemberTool.schema.safeParse({ ...base, ...extra }).success).toBe(false)
    }
  })
})

describe('apply (after the person taps Approve)', () => {
  it('saves through the Users screen writer, in this company, with a random password, then sends the set-password email', async () => {
    const out = await apply(ctxAs('admin'), base)
    const [arg] = createUser.mock.calls[0] as [{ email: string; password: string }]
    expect(arg.email).toBe('jamie.new@example.com')
    expect(arg.password.length).toBeGreaterThanOrEqual(24)
    const row = db.tables.users.find((u) => u.id === 'u-new')
    expect(row).toEqual(expect.objectContaining({ org_id: ORG, role: 'sales_rep', custom_role_id: null, full_name: 'Jamie New', active: true }))
    expect(db.tables.user_permissions).toEqual([])
    expect(mockSend).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orgId: ORG, email: 'jamie.new@example.com' }))
    expect(out.recordIds).toEqual(['u-new'])
    expect(out.summary).toMatch(/email was sent/)
    expect(JSON.stringify(out)).not.toContain(arg.password)
  })
  it('sign_in false: no login (banned, marked), no invite email, the preview says so', async () => {
    const preview = await prepare(ctxAs('admin'), { ...base, sign_in: false })
    expect(JSON.stringify(preview)).toMatch(/cannot sign in and no invite is sent/)
    expect(JSON.stringify(preview)).not.toMatch(/link to set their password/)
    const out = await apply(ctxAs('admin'), { ...base, sign_in: false })
    const [arg] = createUser.mock.calls[0] as [{ ban_duration?: string; app_metadata?: unknown; password: string }]
    expect(arg.ban_duration).toBe('876000h')
    expect(arg.app_metadata).toEqual({ crm_login: false })
    expect(mockSend).not.toHaveBeenCalled()
    expect(out.summary).toMatch(/no CRM login/)
    expect(db.tables.users.find((u) => u.id === 'u-new')).toEqual(expect.objectContaining({ crm_login: false, active: true }))
  })
  it('sign_in left out follows the Users screen default: a Field Tech crew member gets none, a crew lead gets one', async () => {
    mockFeatures = { canvassing: true, servicePlans: true, timeTracking: true }
    await apply(ctxAs('admin'), { ...base, role: 'Field Tech' })
    expect((createUser.mock.calls[0] as [{ ban_duration?: string }])[0].ban_duration).toBe('876000h')
    expect(mockSend).not.toHaveBeenCalled()
    db.tables.users = db.tables.users.filter((u) => u.id !== 'u-new')
    createUser.mockClear()
    await apply(ctxAs('admin'), { ...base, role: 'Field Tech', crew_lead: true })
    expect((createUser.mock.calls[0] as [{ ban_duration?: string }])[0].ban_duration).toBeUndefined()
    expect(mockSend).toHaveBeenCalledTimes(1)
  })
  it('a custom role is saved on the empty `custom` base role', async () => {
    await apply(ctxAs('admin'), { ...base, role: 'Office' })
    expect(db.tables.users.find((u) => u.id === 'u-new')).toEqual(expect.objectContaining({ role: 'custom', custom_role_id: 'cr-office' }))
  })
  it('an email signed in at another company is not named', async () => {
    createUser.mockResolvedValueOnce({ data: { user: null as never }, error: { message: 'A user with this email address has already been registered' } })
    const e = await fail(apply(ctxAs('admin'), base))
    expect(e?.reason).toBe('email_taken')
    expect(e?.message).not.toMatch(/already exists|registered|company/i)
    expect(db.tables.users.find((u) => u.id === 'u-new')).toBeUndefined()
    expect(mockSend).not.toHaveBeenCalled()
  })
  it('the invite names the company (escaped in the HTML) and says to use Forgot password after the link expires', async () => {
    db.tables.orgs = [{ id: ORG, name: 'Apex <b>Lawn</b>' }]
    await apply(ctxAs('admin'), base)
    const [, args] = mockSend.mock.calls[0] as [unknown, { subject: string; intro: string; note: string }]
    expect(args.subject).toBe('You have been added to Apex <b>Lawn</b>')
    expect(args.intro).toContain('Apex &lt;b&gt;Lawn&lt;/b&gt;')
    expect(args.note).toMatch(/Forgot password/)
    expect(args.note).not.toMatch(/didn.t request/)
  })
  it('the invite failing does not undo the person; the summary says so', async () => {
    mockSend.mockRejectedValueOnce(new Error('smtp down'))
    const out = await apply(ctxAs('admin'), base)
    expect(db.tables.users.find((u) => u.id === 'u-new')).toBeTruthy()
    expect(out.summary).toMatch(/could not be sent/)
  })
  it('the door is re-checked at save time', async () => {
    expect((await fail(apply(ctxAs('sales_manager'), base)))?.reason).toBe('no_permission')
    expect(createUser).not.toHaveBeenCalled()
  })
})
