/** @jest-environment node */
/** Selling a deal (or adding one) never carries the neighbour's pin: every place that copies a deal's pin. */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
process.env.SIGNING_TOKEN_SECRET = 'test-signing-secret'
const mockDb = { current: null as unknown }
const profile = { id: 'u1', org_id: 'o', role: 'admin', is_super_admin: true }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile }) }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, proposalHiddenFrom: async () => false, customerInScope: async () => true, customerHiddenFrom: async () => false, categoryScopeOf: () => null, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => ({ fullAccess: true, permissionNames: new Set() }) }))
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), canEditCustomerRecordsFromPermissionNames: () => true }))
jest.mock('@/lib/google-server-key', () => ({ googleMapsServerKey: () => 'key' }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { NextRequest } from 'next/server'

import { POST as addOn } from '@/app/api/customers/[id]/add-on-opportunity/route'
import { POST as upload } from '@/app/api/opportunities/[id]/contract/route'
import { POST as createProject } from '@/app/api/proposals/[id]/create-project/route'
import { PATCH as patchProposal } from '@/app/api/proposals/[id]/route'
import { materializeSaleFromInspectionOutcome } from '@/lib/opportunity-sale-pipeline'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const LEAD = { id: 'l1', org_id: 'o', customer_id: null, address_text: '608 Beavers Cove Ln NW, Concord, NC 28027, USA', lat: 35.4, lng: -80.6 }
const DEAL = { id: 'd1', org_id: 'o', lead_id: 'l1', customer_id: 'c1', owner_user_id: 'u1', status: 'won', address_text: '612 Beavers Cove Ln NW, Concord, NC 28027, USA', lat: 35.4, lng: -80.6 }
const OWN = { lat: 35.4012, lng: -80.6009 }
const NONE = { lat: null, lng: null }
let geocoded: string[] = []
let lookup: 'found' | 'partial' | 'down' = 'found'

function seed(deal: Record<string, unknown> = {}) {
  const db = createFakeDb({
    users: [profile], orgs: [{ id: 'o', settings: {} }], leads: [LEAD], opportunities: [{ ...DEAL, ...deal }],
    customers: [{ id: 'c1', org_id: 'o', name: 'Pat', address_text: LEAD.address_text }],
    proposals: [{ id: 'p1', org_id: 'o', opportunity_id: 'd1', status: 'accepted', total: 1, project_id: null }],
    projects: [], files: [],
  }, { relations: { opportunities: { leads: { table: 'leads', fk: 'lead_id' } } } })
  mockDb.current = db.client
  return db.tables
}

const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const req = (method: string, body?: BodyInit) => new NextRequest('http://x.test/api', { method, headers: { cookie }, body })

/** Each sale path makes one project from the deal and answers 200. */
const SALES: Array<[string, () => Promise<unknown>]> = [
  ['inspection marked Sale', () => materializeSaleFromInspectionOutcome(mockDb.current as never, 'o', 'u1', { outcome: 'sale', opportunityId: 'd1', leadId: 'l1', lead: { id: 'l1', address_text: LEAD.address_text } })],
  ['create project from a quote', async () => expect((await createProject(req('POST'), { params: { id: 'p1' } })).status).toBe(200)],
  ['quote marked accepted', async () => {
    // the quote is not accepted yet
    await (mockDb.current as { from: (t: string) => any }).from('proposals').update({ status: 'sent' }).eq('id', 'p1')
    expect((await patchProposal(req('PATCH', JSON.stringify({ status: 'accepted' })), { params: { id: 'p1' } })).status).toBe(200)
  }],
  ['signed contract uploaded', async () => {
    // The file is already on the deal; its price and credit are confirmed.
    await (mockDb.current as { from: (t: string) => any }).from('files').insert({ org_id: 'o', opportunity_id: 'd1', tag: 'contract', storage_path: 'org/o/c.pdf', file_name: 'c.pdf' })
    expect((await upload(req('POST', JSON.stringify({ price: '9000', sale_credit: { closerUserId: 'u1', setterUserId: null, isSelfGenerated: false } })), { params: { id: 'd1' } })).status).toBe(200)
  }],
]

beforeEach(() => {
  geocoded = []
  lookup = 'found'
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    geocoded.push(new URL(url).searchParams.get('address') ?? '')
    expect(init?.signal).toBeDefined() // a sale never waits on the lookup without a limit
    if (lookup === 'down') throw new Error('timeout')
    return { ok: true, json: async () => ({ status: 'OK', results: [{ geometry: { location: OWN }, partial_match: lookup === 'partial' }] }) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

describe.each(SALES)('%s', (_n, sell) => {
  it('a borrowed pin is looked up from the deal\'s own address', async () => {
    const t = seed()
    await sell()
    expect(t.projects).toHaveLength(1)
    expect(t.projects[0]).toMatchObject(OWN)
    expect(geocoded).toEqual([DEAL.address_text])
  })
  it.each(['down', 'partial'] as const)('lookup %s: the sale still happens, with no pin', async (how) => {
    lookup = how
    const t = seed()
    await sell()
    expect(t.projects).toHaveLength(1)
    expect(t.projects[0]).toMatchObject(NONE)
  })
  it('the deal\'s own pin is copied with no lookup', async () => {
    const t = seed({ lat: 35.5, lng: -80.7 })
    await sell()
    expect(t.projects[0]).toMatchObject({ lat: 35.5, lng: -80.7 })
    expect(geocoded).toEqual([])
  })
  it('0,0 is no pin', async () => {
    const t = seed({ lat: 0, lng: 0 })
    await sell()
    expect(t.projects[0]).toMatchObject(NONE)
  })
})

describe('the address of an inspection Sale', () => {
  const sell = SALES[0][1]
  it('is the deal\'s own, not the lead\'s house', async () => {
    const t = seed()
    await sell()
    expect(t.projects[0]).toMatchObject({ address_text: DEAL.address_text })
  })
  it.each([null, '  '])('falls back to the lead\'s when the deal has none (%p)', async (address_text) => {
    const t = seed({ address_text, lat: 35.5, lng: -80.7 })
    await sell()
    expect(t.projects[0]).toMatchObject({ address_text: LEAD.address_text, lat: 35.5, lng: -80.7 })
  })
})

describe('add-on deal from the Customer File', () => {
  const add = async () => expect((await addOn(req('POST'), { params: { id: 'c1' } })).status).toBe(200)
  it('the latest pin is borrowed: looked up from that address', async () => {
    const t = seed()
    await add()
    expect(t.opportunities[1]).toMatchObject({ address_text: DEAL.address_text, ...OWN })
  })
  it('a borrowed pin and no lookup = no pin', async () => {
    lookup = 'down'
    const t = seed()
    await add()
    expect(t.opportunities[1]).toMatchObject(NONE)
  })
  it('a good pin is copied; 0,0 is not', async () => {
    let t = seed({ lat: 35.5, lng: -80.7 })
    await add()
    expect(t.opportunities[1]).toMatchObject({ lat: 35.5, lng: -80.7 })
    expect(geocoded).toEqual([])
    t = seed({ lat: 0, lng: 0 })
    await add()
    expect(t.opportunities[1]).toMatchObject(OWN)
  })
})
