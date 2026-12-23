/** Company Directory: search, who sees which list (field roles, partners, sub logins), company scope, no money columns, empty. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { searchDirectory } from '@/lib/directory'
import type { ThreadViewer } from '@/lib/threads/visibility'

const viewerMock = { current: null as ThreadViewer | null }
const perms = { current: { fullAccess: false, permissionNames: new Set<string>() } }
const builderGate = { open: true }
const builderRead = jest.fn(async () => [{ id: 'b1', name: 'Pafford', phone: '7045550100', email: null, contacts: [{ name: 'Sam Super', role: 'Super', phone: '7045550111' }] }])

jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => viewerMock.current }))
jest.mock('@/lib/effective-permissions', () => ({ ...jest.requireActual('@/lib/effective-permissions'), resolveEffectivePermissionNames: async () => perms.current }))
jest.mock('@/lib/builders-db', () => ({
  resolveBuilderViewAccess: async () => (builderGate.open ? { viewer: {}, orgId: 'org-a' } : null),
  loadBuilderContactRows: () => builderRead(),
}))

import { loadDirectory } from '@/lib/directory-db'
import { findContact } from '@/lib/ai-connector/tools/directory'

const ORG = 'org-a'
const v = (o: Partial<ThreadViewer> = {}): ThreadViewer => ({ userId: 'u1', orgId: ORG, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false, ...o })
const profile = (role = 'owner') => ({ id: 'u1', org_id: ORG, role })

const seed = () => ({
  users: [
    { id: 'u1', org_id: ORG, full_name: 'Olive Owner', role: 'owner', phone: '(704) 555-0101', email: 'olive@a.test', active: true },
    { id: 'u2', org_id: ORG, full_name: 'Gone Guy', role: 'sales_rep', phone: '7045550102', active: false },
    { id: 'u3', org_id: ORG, full_name: 'Test Account', role: 'sales_rep', active: true, is_test_account: true },
    { id: 'u4', org_id: ORG, full_name: 'Sub Login', role: 'sub', active: true },
    { id: 'x1', org_id: 'org-b', full_name: 'Other Person', role: 'admin', phone: '7045550999', active: true },
  ],
  sub_contractors: [
    { id: 's1', org_id: ORG, tracks_time: true, company_name: 'Peak Crew', contact_name: 'Luis', phone: '7045550103', active: true, rating: 5, internal_notes: 'PRIVATE', license_number: 'LIC1' },
    { id: 's2', org_id: ORG, company_name: 'Gutter Sub', phone: '7045550107', active: true },
    { id: 'x2', org_id: 'org-b', company_name: 'Other Crew', phone: '7045550998', active: true },
  ],
  crews: [{ id: 'c1', org_id: ORG, name: 'Gutter Crew', phone: null, active: true }],
  vendors: [
    { id: 'v1', org_id: ORG, name: 'ABC Supply', contact_name: 'Joe', phone: '7045550104', order_email: 'orders@abc.test', account_number: 'ACCT-777', notes: 'PRICING', active: true, deleted_at: null },
    { id: 'v2', org_id: ORG, name: 'Peak Crew vendor', sub_contractor_id: 's1', active: true, deleted_at: null },
    { id: 'x3', org_id: 'org-b', name: 'Other Vendor', active: true, deleted_at: null },
  ],
  referral_partners: [
    { id: 'p1', org_id: ORG, name: 'Mine Realtor', phone: '7045550105', email: 'm@r.test', assigned_user_id: 'u1', status: 'assigned' },
    { id: 'p2', org_id: ORG, name: 'Their Realtor', phone: '7045550106', email: 't@r.test', assigned_user_id: 'u9', status: 'assigned' },
    { id: 'x4', org_id: 'org-b', name: 'Other Realtor', phone: '7045550997', status: 'open' },
  ],
})
const admin = () => createFakeDb(seed()).client as never

beforeEach(() => {
  viewerMock.current = v({ ownerLike: true })
  perms.current = { fullAccess: false, permissionNames: new Set(['referral_partners:view', 'customers:view']) }
  builderGate.open = true
  builderRead.mockClear()
})

describe('search', () => {
  const list = [
    { name: 'Joe Smith', detail: 'ABC Supply', phone: '(704) 555-0104', email: null },
    { name: 'Luis', detail: 'Peak Crew', phone: '704.555.0103', email: 'luis@peak.test' },
  ]
  it('matches name, company, email and number however it is punctuated', () => {
    expect(searchDirectory(list, 'abc').map((e) => e.name)).toEqual(['Joe Smith'])
    expect(searchDirectory(list, 'smith joe')).toHaveLength(1)
    expect(searchDirectory(list, 'luis@peak')).toHaveLength(1)
    expect(searchDirectory(list, '555-0103').map((e) => e.name)).toEqual(['Luis'])
    expect(searchDirectory(list, '1 704 555 0104').map((e) => e.name)).toEqual(['Joe Smith'])
    expect(searchDirectory(list, '  ')).toHaveLength(2)
    expect(searchDirectory(list, 'nobody')).toEqual([])
  })
})

describe('loadDirectory', () => {
  const names = async (role = 'owner') => (await loadDirectory(admin(), profile(role), 'u1'))!.entries.map((e) => e.name)

  it('office: every list, this company only, no inactive / test / sub-login people', async () => {
    const d = (await loadDirectory(admin(), profile(), 'u1'))!
    expect(d.entries.map((e) => e.name).sort()).toEqual(['ABC Supply', 'Gutter Crew', 'Gutter Sub', 'Mine Realtor', 'Olive Owner', 'Peak Crew', 'Sam Super', 'Their Realtor'])
    expect(d.failed).toEqual([])
    expect(Object.fromEntries(d.entries.map((e) => [e.name, e.kind]))).toMatchObject({ 'Peak Crew': 'crew', 'Gutter Sub': 'sub', 'Gutter Crew': 'crew' })
    expect(d.customersLink).toBe(true)
  })

  it('never carries account numbers, notes, ratings or licence numbers', async () => {
    const d = await loadDirectory(admin(), profile(), 'u1')
    expect(JSON.stringify(d)).not.toMatch(/ACCT-777|PRICING|PRIVATE|LIC1/)
  })

  it('field roles: staff and crews only (no suppliers, builders or customer link); partners only with the permission', async () => {
    viewerMock.current = v({ fieldRoleLike: true })
    perms.current = { fullAccess: false, permissionNames: new Set() }
    const d = (await loadDirectory(admin(), profile('field_tech'), 'u1'))!
    expect(new Set(d.entries.map((e) => e.kind))).toEqual(new Set(['staff', 'crew', 'sub']))
    expect(d.customersLink).toBe(false)
    expect(builderRead).not.toHaveBeenCalled()
  })

  it('another rep’s partner shows without phone or email', async () => {
    const d = (await loadDirectory(admin(), profile('sales_rep'), 'u1'))!
    expect(d.entries.find((e) => e.name === 'Mine Realtor')!.phone).toBe('7045550105')
    expect(d.entries.find((e) => e.name === 'Their Realtor')).toMatchObject({ phone: null, email: null })
    expect(d.entries.find((e) => e.name === 'Their Realtor')!.note).toBeTruthy()
  })

  it('no builders for someone who may not open the Builders view', async () => {
    builderGate.open = false
    expect(await names()).not.toContain('Sam Super')
  })

  it('a sub-only login gets nothing', async () => {
    expect(await loadDirectory(admin(), profile('sub'), 'u1')).toBeNull()
  })

  it('a company with nothing added gets an empty list', async () => {
    builderGate.open = false
    const d = (await loadDirectory(createFakeDb({}).client as never, profile(), 'u1'))!
    expect(d.entries).toEqual([])
    expect(d.failed).toEqual([])
  })
})

describe('find_contact', () => {
  const run = (role = 'owner', query = 'realtor') => findContact.run({ admin: admin(), profile: profile(role), userId: 'u1', orgId: ORG } as never, { query } as never)

  it('returns what the page would show this person, nothing wider', async () => {
    const out = JSON.stringify((await run()).data)
    expect(out).toContain('7045550105')
    expect(out).not.toContain('7045550106')
    expect(out).not.toContain('Other Realtor')
  })

  it('field role: no supplier', async () => {
    viewerMock.current = v({ fieldRoleLike: true })
    expect((await run('setter', 'ABC Supply')).data.results).toEqual([])
  })

  it('refuses a sub-only login', async () => {
    await expect(run('sub')).rejects.toThrow()
  })
})
