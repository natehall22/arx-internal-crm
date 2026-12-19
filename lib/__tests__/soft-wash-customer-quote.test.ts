/** @jest-environment node */
/**
 * The ONE door into a customer quote (`openCustomerQuote`, used by `/q` and every `/api/q/<token>/*` route) and how a soft wash quote is
 * recognised: by its own key ('softwash:…'), never by its plan template — an ordinary quote on the same template stays an ordinary
 * recurring line, and with only the door soft wash on, no other quote is served.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const TEMPLATE = '11111111-1111-4111-8111-111111111111'
let features = { quoteApproval: false, softWash: true, servicePlans: true }
let linkRow: { id: string; org_id: string; proposal_id: string } | null = null
let fake: ReturnType<typeof createFakeDb>

jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async () => features }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/sales-tax-server', () => ({ loadOrgSalesTax: async () => null, loadCustomerTaxExemption: async () => ({ exempt: false }) }))
jest.mock('@/lib/quotes/links', () => ({ resolvePublicQuoteLink: async () => linkRow }))
jest.mock('@/lib/service-plans-db', () => ({
  loadTemplates: async () => ({ ready: true, templates: [{ id: TEMPLATE, version: 1, name: 'Soft wash', billing_basis: 'per_visit', seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }], pricing: { allowCustom: true, tiers: [{ price: 300 }] }, active: true, included_services: [], term_months: null, taxable: false }] }),
}))

// eslint-disable-next-line import/first
import { openCustomerQuote } from '@/lib/quotes/customer-quote'

function seed(key: string | null) {
  linkRow = { id: 'l1', org_id: ORG, proposal_id: 'p1' }
  fake = createFakeDb({
    orgs: [{ id: ORG, settings: { softWash: { templateId: TEMPLATE, subId: '22222222-2222-4222-8222-222222222222' } } }],
    proposals: [{ id: 'p1', org_id: ORG, status: 'sent', opportunity_id: null, customer_name: 'Pat', customer_address: '1 Elm', estimate_source_key: key, small_order_rules: null }],
    proposal_line_items: [{ id: 'r1', org_id: ORG, proposal_id: 'p1', name: 'Soft wash', unit: 'visit', quantity: 1, unit_price: 300, line_total: 0, service_plan_template_id: TEMPLATE, plan_start_date: '2099-04-06', plan_weekday: null, sort_order: 0 }],
  })
}

describe('openCustomerQuote', () => {
  beforeEach(() => {
    features = { quoteApproval: false, softWash: true, servicePlans: true }
  })

  it('only soft wash on: a soft wash quote (by its key) opens as ONE visit; an ordinary quote on the SAME template is not served', async () => {
    seed('softwash:abc12345')
    const o = await openCustomerQuote(fake.client, 't')
    expect(o?.ctx.softWash).toMatchObject({ subId: '22222222-2222-4222-8222-222222222222' })
    expect(o?.ctx.recurring.r1.template.oneVisit).toBe(true)
    seed(null)
    expect(await openCustomerQuote(fake.client, 't')).toBeNull()
    seed('roof:xyz')
    expect(await openCustomerQuote(fake.client, 't')).toBeNull()
  })

  it('online quotes on: an ordinary quote on the soft wash template stays an ordinary recurring line (no drawing, not one visit)', async () => {
    features = { quoteApproval: true, softWash: true, servicePlans: true }
    seed(null)
    const o = await openCustomerQuote(fake.client, 't')
    expect(o).not.toBeNull()
    expect(o?.ctx.softWash).toBeNull()
    expect(o?.ctx.recurring.r1.template.oneVisit).toBeUndefined()
  })

  it('both switches off, or a dead link: nothing is served', async () => {
    features = { quoteApproval: false, softWash: false, servicePlans: true }
    seed('softwash:abc12345')
    expect(await openCustomerQuote(fake.client, 't')).toBeNull()
    features = { quoteApproval: false, softWash: true, servicePlans: true }
    linkRow = null
    expect(await openCustomerQuote(fake.client, 't')).toBeNull()
  })

  it('soft wash switched off later with online quotes on: the soft wash line is still one visit but cannot be signed', async () => {
    features = { quoteApproval: true, softWash: false, servicePlans: true }
    seed('softwash:abc12345')
    const o = await openCustomerQuote(fake.client, 't')
    expect(o?.ctx.softWash).toBeNull()
    expect(o?.ctx.recurring.r1.template.oneVisit).toBe(true)
    const { recurringLineSellable } = jest.requireActual('@/lib/quotes/load') as typeof import('@/lib/quotes/load')
    expect(recurringLineSellable(o!.ctx, o!.ctx.lines[0])).toBe(false)
  })
})
