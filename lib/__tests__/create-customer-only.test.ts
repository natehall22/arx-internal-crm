/** @jest-environment node */
/**
 * "Save builder": a customer and nothing else, through ONE door (`createCustomerOnly`, also the AI connector's create_customer).
 * Runs the REAL upsertCustomer / category rules against an in-memory table; only the permission lookup and the sign-in are stubbed.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import type { ThreadViewer } from '@/lib/threads/visibility'

const perms = jest.fn()
let viewer: ThreadViewer
let role = 'admin'
let db: ReturnType<typeof createFakeDb>

jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: (...a: unknown[]) => perms(...a) }))
jest.mock('@/lib/threads/api', () => ({
  threadAuth: async () => ({ admin: db.client, profile: { id: 'u-me', role, org_id: 'org-1', custom_role_id: null }, viewer }),
}))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => viewer }))

import { POST } from '@/app/api/customers/route'
import { createCustomerOnly, customerAddRefusal, mayAddCustomerByHand } from '@/lib/customer-file/create-customer'

const base: ThreadViewer = { userId: 'u-me', orgId: 'org-1', ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false }
const owner: ThreadViewer = { ...base, ownerLike: true, jobBoard: true, jobEdit: true, jobFinancials: true }
const post = (body: unknown) => POST(new Request('http://x/api/customers', { method: 'POST', body: JSON.stringify(body) }))
const row = (name: string) => db.tables.customers.find((c) => c.name === name)

beforeEach(() => {
  viewer = owner
  role = 'admin'
  perms.mockResolvedValue({ fullAccess: true, permissionNames: new Set() })
  db = createFakeDb({
    orgs: [{ id: 'org-1', settings: {} }, { id: 'org-2', settings: {} }],
    customers: [
      { id: 'h1', org_id: 'org-1', name: 'Hidden Homeowner', phone: '7045550101', phone_normalized: '7045550101', category: null },
      { id: 'r1', org_id: 'org-1', name: 'Pat Residential', email: 'pat@x.com', email_lower: 'pat@x.com', category: 'residential' },
      { id: 'b1', org_id: 'org-1', name: 'D.R. Horton', category: 'new_build' },
      { id: 'x1', org_id: 'org-2', name: 'Other Co Builder', phone: '7045559999', phone_normalized: '7045559999', category: 'new_build' },
    ],
  })
})

describe('Save builder: a customer and nothing else', () => {
  it('makes a new builder with the category in the same insert; no lead, deal or property row', async () => {
    const res = await post({ name: ' Acme Homes ', category: 'new_build', address_text: '1 Main St' })
    expect(res.status).toBe(201)
    const out = await res.json()
    expect(out).toMatchObject({ matchedExisting: false, name: 'Acme Homes' })
    expect(row('Acme Homes')).toMatchObject({ org_id: 'org-1', category: 'new_build', address_text: '1 Main St' })
    expect(db.writes.map((w) => w.table)).toEqual(['customers'])
  })
  it('a second save of the same name reuses the builder (double tap / retry)', async () => {
    await post({ name: 'Acme Homes', category: 'new_build' })
    const again = await post({ name: 'acme homes', category: 'new_build' })
    expect(again.status).toBe(200)
    expect(db.tables.customers.filter((c) => (c.name as string).toLowerCase() === 'acme homes')).toHaveLength(1)
  })
  it('the name match is exact: "*" and "_" in a name are not wildcards', async () => {
    const res = await post({ name: 'D*R* Horton', category: 'new_build' })
    expect(res.status).toBe(201)
    expect(row('D*R* Horton')).toBeTruthy() // a new row: it did not match D.R. Horton
  })
  it('M3: a phone match with an existing homeowner never turns them into a builder, and the stored name is returned', async () => {
    const res = await post({ name: 'Horton Builders', phone: '(704) 555-0101', category: 'new_build' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ customerId: 'h1', name: 'Hidden Homeowner', matchedExisting: true })
    expect(db.tables.customers.find((c) => c.id === 'h1')!.category).toBeNull()
  })
  it('another company is never matched', async () => {
    const res = await post({ name: 'Somebody', phone: '7045559999', category: 'new_build' })
    expect(res.status).toBe(201)
    expect((await res.json()).customerId).not.toBe('x1')
  })
  it('a category that is not on the company list is refused before any write', async () => {
    expect((await post({ name: 'A', category: 'zzz' })).status).toBe(400)
    expect(db.writes).toHaveLength(0)
  })
  it('refuses a missing name and a bad email', async () => {
    expect((await post({ name: ' ' })).status).toBe(400)
    expect((await post({ name: 'A', email: 'nope' })).status).toBe(400)
    expect(db.writes).toHaveLength(0)
  })
})

describe('H1: a category-limited person (real upsert, real category rules)', () => {
  const limited = (...allowed: string[]): ThreadViewer => ({ ...owner, categoryScope: { limited: true, allowed: new Set(allowed) } })
  it('a phone match with a customer outside their categories writes NOTHING and answers the same plain 403', async () => {
    viewer = limited('new_build')
    // An email the matched row lacks: a write-before-check bug would fill it in (the test must see that).
    const hidden = await post({ name: 'Horton Builders', phone: '7045550101', email: 'new@x.com', category: 'new_build' })
    const refused = await (async () => { viewer = limited('residential'); return post({ name: 'Zed', category: 'new_build' }) })()
    expect(hidden.status).toBe(403)
    expect(refused.status).toBe(403)
    expect(await hidden.json()).toEqual(await refused.json())
    expect(db.writes).toHaveLength(0)
    const h1 = db.tables.customers.find((c) => c.id === 'h1')!
    expect(h1.category).toBeNull()
    expect(h1.email ?? null).toBeNull()
  })
  it('a new builder inside their limit is saved', async () => {
    viewer = limited('new_build')
    const res = await post({ name: 'x', category: 'new_build' }) // new builder inside their limit
    expect(res.status).toBe(201)
  })
})

describe('who may', () => {
  it.each([
    ['a field role (setter)', { ...base, setterLike: true, fieldRoleLike: true, pricingBarred: true }, 'setter'],
    ['a canvasser', { ...base, fieldRoleLike: true }, 'canvasser'],
    ['a rep', { ...owner, ownerLike: false, jobBoard: false, closerLike: true }, 'rep'],
    ['a closer with no company-wide view', { ...base, closerLike: true }, 'closer'],
  ])('%s gets 403 and nothing is written', async (_n, v, r) => {
    viewer = v as ThreadViewer
    role = r
    expect((await post({ name: 'D.R. Horton', category: 'new_build' })).status).toBe(403)
    expect(db.writes).toHaveLength(0)
  })
  it('a person without customers:edit gets 403', async () => {
    perms.mockResolvedValue({ fullAccess: false, permissionNames: new Set(['customers:view']) })
    expect((await post({ name: 'A', category: 'new_build' })).status).toBe(403)
    expect(db.writes).toHaveLength(0)
  })
  it('the browser signal and the route agree', () => {
    expect(mayAddCustomerByHand(owner, true, 'admin')).toBe(true)
    expect(mayAddCustomerByHand(owner, false, 'admin')).toBe(false)
    expect(mayAddCustomerByHand({ ...base, closerLike: true }, true, 'closer')).toBe(false)
  })
  it('the connector keeps its own rule: a non-company-wide, non-field person with customers:edit may add (no viewerMustOpen)', async () => {
    viewer = { ...base, closerLike: true }
    const actor = { orgId: 'org-1', userId: 'u-me', profile: { id: 'u-me', role: 'closer', org_id: 'org-1', custom_role_id: null } as never, viewer }
    expect(await customerAddRefusal(db.client, actor, { viewerMustOpen: false })).toBeNull()
    expect(await customerAddRefusal(db.client, actor, { viewerMustOpen: true })).toBe('no_permission')
    const r = await createCustomerOnly(db.client, actor, { name: 'Connector Made', phone: '7045550777' }, { viewerMustOpen: false })
    expect(r).toMatchObject({ ok: true, matchedExisting: false })
  })
})
