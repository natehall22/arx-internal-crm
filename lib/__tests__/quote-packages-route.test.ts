/** @jest-environment node */
/** GET /api/quote-packages: only people who may quote see package prices. Field roles (incl. field techs / crew) never do. */
let me: Record<string, unknown> = {}
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: me.id }, profile: me }) }))
jest.mock('@/lib/org-features', () => {
  const actual = jest.requireActual('@/lib/org-features')
  return { ...actual, loadOrgFeatures: async () => ({ ...actual.DEFAULT_ORG_FEATURES, servicePlans: true, quoteApproval: true, squaresPricing: false }) }
})
const gold = {
  id: 'gold', name: 'Gold', description: '', active: true, billing_basis: 'per_month', term_months: 12, image_url: null, taxable: false, seasons: [],
  included_services: [{ key: 'm', name: 'Mowing', item_id: null, per_year: 12, months: [1] }],
  pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
}
jest.mock('@/lib/service-plans-db', () => ({ loadTemplates: async () => ({ ready: true, templates: [gold] }) }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
const ORG = 'org-1'
const db = createFakeDb({
  users: [],
  custom_roles: [{ id: 'cr-crew', org_id: ORG, name: 'lawn_crew', display_name: 'Lawn Crew Field Tech' }, { id: 'cr-isr', org_id: ORG, name: 'isr', display_name: 'Inside Sales Rep' }],
  roles: [],
  role_permissions: [],
  permissions: [],
  user_permissions: [],
  orgs: [{ id: ORG, settings: {} }],
})
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))

import { GET } from '@/app/api/quote-packages/route'

const as = async (role: string, extra: Record<string, unknown> = {}) => {
  me = { id: `u-${role}`, org_id: ORG, role, custom_role_id: null, is_super_admin: false, active: true, ...extra }
  const res = await GET()
  return ((await res.json()) as { packages: Array<{ id: string; price: number }> }).packages
}

describe('GET /api/quote-packages: who sees package prices', () => {
  it.each([['owner'], ['admin'], ['sales_rep']])('%s may quote: sees the package with its price', async (role) => {
    expect(await as(role)).toEqual([expect.objectContaining({ id: 'gold', price: 169 })])
  })
  it.each([
    ['setter', {}],
    ['canvasser', {}],
    ['inside_sales', {}],
    ['field_tech', {}],
    ['crew (custom role named Field Tech)', { role: 'sales_rep', custom_role_id: 'cr-crew' }],
    ['inside sales (custom role)', { role: 'sales_rep', custom_role_id: 'cr-isr' }],
  ])('%s: empty list (never a price)', async (role, extra) => {
    expect(await as(role.split(' ')[0], extra)).toEqual([])
  })
})

describe('Customer File quote link (quoteHrefFor): the same rule, field roles refused first', () => {
  const ctxFor = async (role: string, extra: Record<string, unknown> = {}) => {
    const { resolveThreadViewer } = await import('@/lib/threads/viewer')
    const { tabsFor } = await import('@/lib/customer-file/access')
    const { quoteHrefFor } = await import('@/lib/customer-file/quote-href')
    const viewer = await resolveThreadViewer(db.client as never, { id: `u-${role}`, org_id: ORG, role, custom_role_id: null, is_super_admin: false, active: true, ...extra } as never)
    return quoteHrefFor({ tabs: tabsFor(viewer, { hasJob: false }), viewer, deal: { id: 'd1', address_text: '1 Oak' }, customer: { name: 'Pat' } } as never)
  }
  it.each([['owner'], ['admin'], ['sales_rep']])('%s: unchanged, gets the quote link', async (role) => {
    expect(await ctxFor(role)).toContain('/proposals/builder?opportunity_id=d1')
  })
  it.each([
    ['field_tech', {}],
    ['setter', {}],
    ['canvasser', {}],
    ['crew (custom role named Field Tech)', { role: 'sales_rep', custom_role_id: 'cr-crew' }],
  ])('%s: no quote link', async (role, extra) => {
    expect(await ctxFor(role.split(' ')[0], extra)).toBeNull()
  })
  it('mayQuote denies a field role before any grant, even with the Sales tab and no other bar', async () => {
    const { mayQuote } = await import('@/lib/customer-file/quote-href')
    expect(mayQuote(['overview', 'sales'], { pricingBarred: false, setterLike: false, fieldRoleLike: true })).toBe(false)
    expect(mayQuote(['overview', 'sales'], { pricingBarred: false, setterLike: false, fieldRoleLike: false })).toBe(true)
  })
})

describe('Customer File Sales tab: the builder link goes through the same rule', () => {
  const { readFileSync } = jest.requireActual('fs') as typeof import('fs')
  const sales = readFileSync(require('path').join(process.cwd(), 'components/customer-file/SalesTab.tsx'), 'utf8')
  it('no hand-built builder URL; the link exists only when mayQuote says so (field roles get none)', () => {
    expect(sales).not.toContain('/proposals/builder?')
    expect(sales).toMatch(/const builderUrl = mayQuote\(ctx\.tabs, ctx\.viewer\) \? quoteBuilderHref\(/)
    // Every builder link is conditional on builderUrl (the step card and the header button).
    expect(sales).toContain('...(builderUrl ? { href: builderUrl')
    expect(sales).toContain('{!builderUrl ? null : ctx.newWork ? (')
    expect(sales).toContain(') : <Link href={builderUrl}')
  })
  it('the rule it calls refuses each field role and keeps owner / admin / sales', async () => {
    const { resolveThreadViewer } = await import('@/lib/threads/viewer')
    const { tabsFor } = await import('@/lib/customer-file/access')
    const { mayQuote } = await import('@/lib/customer-file/quote-href')
    const may = async (role: string, extra: Record<string, unknown> = {}) => {
      const v = await resolveThreadViewer(db.client as never, { id: `u-${role}`, org_id: ORG, role, custom_role_id: null, is_super_admin: false, active: true, ...extra } as never)
      return mayQuote(tabsFor(v, { hasJob: false }), v)
    }
    for (const r of ['field_tech', 'setter', 'canvasser']) expect(await may(r)).toBe(false)
    expect(await may('sales_rep', { custom_role_id: 'cr-crew' })).toBe(false)
    for (const r of ['owner', 'admin', 'sales_rep', 'manager']) expect(await may(r)).toBe(true)
  })
})
