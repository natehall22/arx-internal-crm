/** @jest-environment node */
/**
 * Every company type, created by the real seed with nothing overridden, must be able to go bid -> signed -> job. A new industry
 * profile joins this list by itself (INDUSTRY_PROFILE_IDS), so one that cannot sell fails the build. Nothing here sends an email.
 */
let actor: Record<string, unknown> = {}
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: actor.id }, profile: actor }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://new.example.test', tryOrgAppUrl: async () => 'https://new.example.test' }))
jest.mock('@/lib/admin-sale-email', () => ({ ...jest.requireActual('@/lib/admin-sale-email'), notifyOrgAdminsOfSale: jest.fn() }))
jest.mock('@/lib/quotes/pdf', () => ({ storeApprovalPdf: async () => 'org/x/quotes/a.pdf' }))
jest.mock('@/lib/quotes/send', () => ({ sendApprovalConfirmation: async () => true, sendQuoteLinkEmail: jest.fn() }))
jest.mock('@/lib/deal-own-pin', () => ({ soldDealPin: async () => null }))

import { NextRequest } from 'next/server'

import { POST as uploadContract } from '@/app/api/opportunities/[id]/contract/route'
import { POST as quoteLink } from '@/app/api/proposals/[id]/quote-link/route'
import { newCompanySwitches, parseCompanySeedInput, runCompanySeed, seedEntitlements } from '@/lib/company-seed'
import { INDUSTRY_PROFILE_IDS, INDUSTRY_PROFILES, type IndustryProfileId } from '@/lib/industry-profiles'
import { resolveOrgFeatures } from '@/lib/org-features'
import { mergeSettingsAt } from '@/lib/org-settings'
import { approveQuote } from '@/lib/quotes/approve'
import { fingerprintOf, loadQuoteContext } from '@/lib/quotes/load'
import { resolveQuoteLink } from '@/lib/quotes/links'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const OWNER = '11111111-1111-4111-8111-111111111111'
type Row = Record<string, unknown>

/** The company exactly as `npm run seed:company` leaves it: the real seed, applied. */
async function newCompany(profile: IndustryProfileId | null) {
  const org = (t: Record<string, Row[]>, id: unknown) => t.orgs.find((o) => o.id === id) as Row
  mockDb = createFakeDb(
    { orgs: [], users: [], order_form_contracts: [], production_jobs: [], projects: [], opportunities: [], proposals: [], activities: [], files: [] },
    {
      rpc: {
        merge_org_settings: (a, t) => {
          const o = org(t, a.p_org_id)
          o.settings = mergeSettingsAt(o.settings, a.p_path as string[], a.p_set as Row, a.p_remove as string[])
          return null
        },
        set_plan_entitlement: (a, t) => {
          const o = org(t, a.p_org)
          o.plan_entitlements = { ...(o.plan_entitlements as Row), [a.p_feature as string]: a.p_entitled }
          return null
        },
      },
    }
  )
  const client = Object.assign(mockDb.client, {
    auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }), createUser: async () => ({ data: { user: { id: OWNER } }, error: null }) } },
  })
  const parsed = parseCompanySeedInput({ org: { name: 'New Co', phone: '5555550100', email: 'office@new.example', address: '1 Main St' }, owner: { email: 'owner@new.example', fullName: 'New Owner' }, ...(profile ? { profile } : {}) })
  if (!parsed.ok) throw new Error(parsed.errors.join())
  const report = await runCompanySeed(client as never, parsed.input, { apply: true, ownerPassword: 'test-only' })
  const orgId = report.orgId as string
  const t = mockDb.tables
  actor = t.users.find((u) => u.id === OWNER) as Row
  t.customers = [{ id: 'cust', org_id: orgId, name: 'Pat Doe', email: 'pat@x.test', phone: null, address_text: '9 Oak St' }]
  t.opportunities.push({ id: 'deal', org_id: orgId, customer_id: 'cust', lead_id: null, owner_user_id: OWNER, address_text: '9 Oak St', project_type: 'other', status: 'open', job_source: 'retail' })
  t.proposals.push({ id: 'bid', org_id: orgId, opportunity_id: 'deal', status: 'draft', title: 'Bid', proposal_number: 'P-1', customer_name: 'Pat Doe', customer_email: null, customer_address: '9 Oak St', discount_amount: 0, discount_percent: 0, total: 25000, tax_amount: 0, created_by: OWNER })
  t.proposal_line_items = [{ id: 'line', org_id: orgId, proposal_id: 'bid', name: 'The work', quantity: 1, unit: 'each', unit_price: 25000, line_total: 25000, sort_order: 0 }]
  return { orgId, client, t }
}

beforeEach(() => {
  process.env.SIGNING_TOKEN_SECRET = 'test-signing-secret'
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

const TYPES: Array<[string, IndustryProfileId | null]> = [['no type chosen', null], ...INDUSTRY_PROFILE_IDS.map((id) => [id, id] as [string, IndustryProfileId])]

describe.each(TYPES)('a new company, %s, on day one', (_name, profile) => {
  it('sends a bid, the customer approves it, and the job exists at that price', async () => {
    const { orgId, client, t } = await newCompany(profile)
    const res = (await quoteLink(
      new Request('http://x.test/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'link', saleCredit: { closerUserId: OWNER } }) }),
      { params: { id: 'bid' } }
    ))!
    const sent = await res.json()
    expect({ status: res.status, error: sent.error }).toEqual({ status: 200, error: undefined })
    const link = await resolveQuoteLink(client as never, String(sent.url).split('/q/')[1])
    const ctx = await loadQuoteContext(client as never, orgId, 'bid')
    const approved = await approveQuote(client as never, link!, { typedName: 'Pat Doe', selectedIds: [], fingerprint: fingerprintOf(ctx!), agreed: true, ip: '1.2.3.4', userAgent: null, pageUrl: null })
    expect(approved).toMatchObject({ ok: true, finalized: true })
    expect(t.order_form_contracts).toEqual([expect.objectContaining({ status: 'completed', project_cost: 25000 })])
    expect(t.production_jobs).toEqual([expect.objectContaining({ org_id: orgId, sale_amount: 25000, commission_comp_base: 25000, salesperson_id: OWNER })])
    expect(t.opportunities[0].status).toBe('won')
  })

  it('or uploads the contract it had signed on paper, with the same result', async () => {
    const { orgId, t } = await newCompany(profile)
    t.files.push({ id: 'f', org_id: orgId, opportunity_id: 'deal', tag: 'contract', storage_path: 'signed.pdf', file_name: 'signed.pdf' })
    const res = await uploadContract(new NextRequest('http://x.test/api', { method: 'POST', body: JSON.stringify({ price: '25000', sale_credit: { closerUserId: OWNER, setterUserId: null, isSelfGenerated: false } }) }), { params: { id: 'deal' } })
    expect({ status: res.status, body: await res.json() }).toMatchObject({ status: 200, body: { success: true } })
    expect(t.production_jobs).toEqual([expect.objectContaining({ org_id: orgId, sale_amount: 25000, commission_comp_base: 25000, salesperson_id: OWNER })])
    expect(t.opportunities[0].status).toBe('won')
  })

  it('may connect QuickBooks, but it is off until the owner turns it on', async () => {
    const { t } = await newCompany(profile)
    const { settings, plan_entitlements } = t.orgs[0]
    expect(resolveOrgFeatures(settings, plan_entitlements).quickbooks).toBe(false)
    expect(resolveOrgFeatures(mergeSettingsAt(settings, ['features'], { quickbooks: true }, []), plan_entitlements).quickbooks).toBe(true)
  })
})

describe('existing companies are untouched', () => {
  it('the shared roofing profile says nothing about quote approval or QuickBooks (the original company runs on it)', () => {
    expect(INDUSTRY_PROFILES.roofing.features).not.toHaveProperty('quoteApproval')
    expect(INDUSTRY_PROFILES.roofing.features).not.toHaveProperty('quickbooks')
    expect(resolveOrgFeatures({}, null).quoteApproval).toBe(false)
  })
  it('re-running the seed for an existing company plans the same modules as before', () => {
    for (const profile of [null, ...INDUSTRY_PROFILE_IDS]) {
      expect(seedEntitlements({ profile, demo: false, entitlements: null })).toEqual(resolveOrgFeatures(profile ? { features: {}, profile: { id: profile } } : {}))
    }
  })
  it('a seed file can still leave quote approval out of the plan, and then no switch is saved', () => {
    const plan = seedEntitlements({ profile: 'roofing', demo: false, entitlements: { quoteApproval: false } }, { newCompany: true })
    expect(plan.quoteApproval).toBe(false)
    expect(newCompanySwitches('roofing', plan)).toEqual({})
  })
})
