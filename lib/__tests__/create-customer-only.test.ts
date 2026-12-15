/** @jest-environment node */
/**
 * "Save builder": a customer and nothing else. The writer (`createCustomerOnly`) is upsertCustomer + setCustomerCategory; the route
 * (POST /api/customers) decides who may, and always works inside the signed-in person's company.
 */
import type { ThreadViewer } from '@/lib/threads/visibility'

const upsert = jest.fn()
const setCategory = jest.fn()
const perms = jest.fn()
let viewer: ThreadViewer
let role = 'admin'
let tables: string[] = []
let sameNameRows: Array<{ id: string }> = []

jest.mock('@/lib/customers', () => ({ upsertCustomer: (...a: unknown[]) => upsert(...a) }))
jest.mock('@/lib/categories-db', () => ({ setCustomerCategory: (...a: unknown[]) => setCategory(...a) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: (...a: unknown[]) => perms(...a) }))
jest.mock('@/lib/category-scope', () => {
  const actual = jest.requireActual('@/lib/category-scope')
  return { ...actual, customerInScope: jest.fn(async () => false) }
})
const admin = {
  from: (t: string) => {
    tables.push(t)
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'ilike', 'order']) q[m] = () => q
    q.limit = async () => ({ data: sameNameRows, error: null })
    return q
  },
}
jest.mock('@/lib/threads/api', () => ({
  threadAuth: async () => ({ admin, profile: { id: 'u-me', role, org_id: 'org-1', custom_role_id: null }, viewer }),
}))

import { POST } from '@/app/api/customers/route'
import { createCustomerOnly } from '@/lib/customer-file/create-customer'

const base: ThreadViewer = { userId: 'u-me', orgId: 'org-1', ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false }
const owner: ThreadViewer = { ...base, ownerLike: true, jobBoard: true, jobEdit: true, jobFinancials: true }
const post = (body: unknown) => POST(new Request('http://x/api/customers', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  jest.clearAllMocks()
  viewer = owner
  role = 'admin'
  tables = []
  sameNameRows = []
  perms.mockResolvedValue({ fullAccess: true, permissionNames: new Set() })
  upsert.mockResolvedValue({ customer_id: 'cust-1', created: true })
  setCategory.mockResolvedValue({ ok: true, category: 'new_build' })
})

describe('createCustomerOnly (the writer)', () => {
  it('makes the customer through upsertCustomer and sets the category: no lead, no deal, no property written', async () => {
    const r = await createCustomerOnly(admin as never, 'org-1', { name: ' D.R. Horton ', category: 'new_build' })
    expect(r).toEqual({ ok: true, customerId: 'cust-1', matchedExisting: false })
    expect(upsert).toHaveBeenCalledWith(admin, 'org-1', { name: 'D.R. Horton', phone: null, email: null, address_text: null })
    expect(setCategory).toHaveBeenCalledWith(admin, 'org-1', 'cust-1', 'new_build', { onlyIfBlank: true })
    expect(tables).not.toEqual(expect.arrayContaining(['leads', 'opportunities', 'properties']))
  })
  it('address is optional; an office address is only the customer address text', async () => {
    await createCustomerOnly(admin as never, 'org-1', { name: 'D.R. Horton', address_text: '1 Main St, Concord, NC 28025', category: 'new_build' })
    expect(upsert).toHaveBeenCalledWith(admin, 'org-1', expect.objectContaining({ address_text: '1 Main St, Concord, NC 28025' }))
  })
  it('a name alone reuses the builder with the same name (a retry or double tap never makes a second one)', async () => {
    sameNameRows = [{ id: 'cust-old' }]
    const r = await createCustomerOnly(admin as never, 'org-1', { name: 'd.r. horton', category: 'new_build' })
    expect(r).toEqual({ ok: true, customerId: 'cust-old', matchedExisting: true })
    expect(upsert).not.toHaveBeenCalled()
  })
  it('with a phone, email or address the one matching rule decides (upsertCustomer)', async () => {
    sameNameRows = [{ id: 'cust-old' }]
    upsert.mockResolvedValue({ customer_id: 'cust-9', created: false })
    const r = await createCustomerOnly(admin as never, 'org-1', { name: 'D.R. Horton', phone: '7045550101', category: 'new_build' })
    expect(r).toEqual({ ok: true, customerId: 'cust-9', matchedExisting: true })
  })
  it('refuses a missing name and a bad email', async () => {
    expect(await createCustomerOnly(admin as never, 'org-1', { name: '  ' })).toMatchObject({ ok: false, status: 400 })
    expect(await createCustomerOnly(admin as never, 'org-1', { name: 'A', email: 'nope' })).toMatchObject({ ok: false, status: 400 })
    expect(upsert).not.toHaveBeenCalled()
  })
  it('a category that did not stick is an error that names the customer, never a silent non-builder', async () => {
    setCategory.mockResolvedValue({ ok: false, status: 400, error: 'Pick one of the company’s categories' })
    expect(await createCustomerOnly(admin as never, 'org-1', { name: 'A', category: 'zzz' })).toMatchObject({ ok: false, status: 400, customerId: 'cust-1' })
  })
})

describe('POST /api/customers (who may, which company)', () => {
  it('an owner with customers:edit saves the builder (201) in the signed-in company, whatever the body says', async () => {
    const res = await post({ name: 'D.R. Horton', category: 'new_build', org_id: 'org-evil' })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ customerId: 'cust-1', matchedExisting: false })
    expect(upsert.mock.calls[0][1]).toBe('org-1')
    expect(setCategory.mock.calls[0][1]).toBe('org-1')
  })
  it('an existing match answers 200 and says so', async () => {
    upsert.mockResolvedValue({ customer_id: 'cust-1', created: false })
    const res = await post({ name: 'D.R. Horton', phone: '7045550101', category: 'new_build' })
    expect(res.status).toBe(200)
    expect((await res.json()).matchedExisting).toBe(true)
  })
  it.each([
    ['a field role (setter)', { ...base, setterLike: true, fieldRoleLike: true, pricingBarred: true }, 'setter'],
    ['a canvasser', { ...base, fieldRoleLike: true }, 'canvasser'],
    ['a rep', { ...owner, ownerLike: false, jobBoard: false, closerLike: true }, 'rep'],
    ['a closer with no company-wide view', { ...base, closerLike: true }, 'closer'],
  ])('%s gets 403 and nothing is written', async (_n, v, r) => {
    viewer = v as ThreadViewer
    role = r
    const res = await post({ name: 'D.R. Horton', category: 'new_build' })
    expect(res.status).toBe(403)
    expect(upsert).not.toHaveBeenCalled()
  })
  it('a person without customers:edit gets 403', async () => {
    perms.mockResolvedValue({ fullAccess: false, permissionNames: new Set(['customers:view']) })
    expect((await post({ name: 'A', category: 'new_build' })).status).toBe(403)
    expect(upsert).not.toHaveBeenCalled()
  })
  it('a person limited to other categories cannot add a builder', async () => {
    viewer = { ...owner, categoryScope: { limited: true, allowed: new Set(['residential']) } }
    expect((await post({ name: 'A', category: 'new_build' })).status).toBe(403)
    expect(upsert).not.toHaveBeenCalled()
  })
  it('a limited person whose save matches a customer outside their categories is never told about it', async () => {
    viewer = { ...owner, categoryScope: { limited: true, allowed: new Set(['new_build']) } }
    upsert.mockResolvedValue({ customer_id: 'cust-secret', created: false })
    const res = await post({ name: 'A', phone: '7045550101', category: 'new_build' })
    expect(res.status).toBe(403)
    expect(JSON.stringify(await res.json())).not.toContain('cust-secret')
  })
})
