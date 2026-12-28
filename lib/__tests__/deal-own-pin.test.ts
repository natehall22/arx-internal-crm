/** @jest-environment node */
/** A deal two doors from its lead opens on its own house: create, edit and the roof page's read. */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
const mockDb = { current: null as unknown }
const profile = { id: 'u1', org_id: 'o', role: 'admin', is_super_admin: true }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile }) }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, leadInScope: async () => true, categoryScopeOf: () => null, limitCol: async () => '', filterProposalsToScope: async () => [] }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/deal-scope', () => ({ dealInViewerScope: async () => true }))
jest.mock('@/lib/contact-scope', () => ({ isContactScoped: async () => false, leadHiddenFromCloser: async () => false, myLeadIds: async () => new Set() }))
jest.mock('@/lib/customer-file/ensure-customer', () => ({ customerIdForLead: async () => 'c1' }))
jest.mock('@/lib/google-server-key', () => ({ googleMapsServerKey: () => 'key' }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { NextRequest } from 'next/server'

import { POST } from '@/app/api/leads/[id]/opportunity/route'
import { GET } from '@/app/api/measurements/route'
import { PATCH } from '@/app/api/opportunities/[id]/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const LEAD = { id: 'l1', org_id: 'o', address_text: '608 Beavers Cove Ln NW, Concord, NC 28027, USA', lat: 35.4, lng: -80.6 }
const DEAL = { id: 'd1', org_id: 'o', lead_id: 'l1', address_text: '612 Beavers Cove Ln NW, Concord, NC 28027, USA', lat: 35.4, lng: -80.6 }
const OWN = { lat: 35.4012, lng: -80.6009 }
let geocoded: string[] = []
let answer: { partial?: boolean } | null = {}
const seed = (deal: Record<string, unknown> | null, lead: Record<string, unknown> = {}) => {
  const db = createFakeDb({ users: [profile], leads: [{ ...LEAD, ...lead }], opportunities: deal ? [{ ...DEAL, ...deal }] : [], scheduled_appointments: [], activities: [], orgs: [{ id: 'o', settings: {} }] })
  mockDb.current = db.client
  return db.tables.opportunities
}
const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const make = async () => (await POST(new NextRequest('http://x.test/api/leads/l1/opportunity', { method: 'POST', headers: { cookie } }), { params: { id: 'l1' } })).json()
const edit = (body: unknown) => PATCH(new NextRequest('http://x.test/api/opportunities/d1', { method: 'PATCH', body: JSON.stringify(body) }), { params: { id: 'd1' } })
const read = async () => (await (await GET(new NextRequest('http://x.test/api/measurements?opportunity_id=d1'))).json()).opportunity
/** What app/tools/roof-measure/page.tsx does with the answer: this pair decides "open on the stored pin" or "look the address up". */
const pageHasStoredLocation = (o: { lat?: unknown; lng?: unknown }) => Number.isFinite(Number(o?.lat)) && Number.isFinite(Number(o?.lng))

beforeEach(() => {
  geocoded = []
  answer = {}
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string) => {
    geocoded.push(new URL(url).searchParams.get('address') ?? '')
    return { ok: true, json: async () => (answer ? { status: 'OK', results: [{ geometry: { location: OWN }, partial_match: answer.partial === true }] } : { status: 'ZERO_RESULTS' }) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

describe('the roof page read', () => {
  it('a deal holding its lead\'s pin for another house gets its address only, so the page looks it up', async () => {
    const rows = seed({})
    const o = await read()
    expect(o).toEqual({ address_text: DEAL.address_text })
    expect(pageHasStoredLocation(o)).toBe(false)
    expect(rows[0]).toMatchObject({ lat: LEAD.lat, lng: LEAD.lng }) // nothing is written
  })
  it('a deal with no pin is not sent to 0,0', async () => {
    seed({ lat: null, lng: null })
    expect(pageHasStoredLocation(await read())).toBe(false)
  })
  it.each([
    ['its own pin at another address', { ...OWN }, {}, OWN],
    ['the lead\'s house, spelled differently', { address_text: '608 Beavers Cove Lane Northwest, Concord NC 28027 USA' }, {}, { lat: LEAD.lat, lng: LEAD.lng }],
    ['a lead with no address (a canvass pin)', {}, { address_text: null }, { lat: LEAD.lat, lng: LEAD.lng }],
    ['no lead', { lead_id: null }, {}, { lat: LEAD.lat, lng: LEAD.lng }],
  ])('keeps the pin: %s', async (_n, deal, lead, pin) => {
    seed(deal, lead)
    expect(await read()).toMatchObject(pin)
  })
})

describe('starting a deal from a lead', () => {
  it('a new deal is at the lead\'s address and takes its pin, with no lookup', async () => {
    const rows = seed(null)
    expect(await make()).toMatchObject({ already_exists: false })
    expect(rows[0]).toMatchObject({ address_text: LEAD.address_text, lat: LEAD.lat, lng: LEAD.lng })
    expect(geocoded).toEqual([])
  })
  it('belongs to the lead\'s closer, never the owner who tapped New quote; with no closer, to the person who tapped', async () => {
    let rows = seed(null, { closer_user_id: 'closer', owner_user_id: 'setter' })
    await make()
    expect(rows[0]).toMatchObject({ owner_user_id: 'closer', setter_user_id: 'setter' })
    rows = seed(null, { closer_user_id: null })
    await make()
    expect(rows[0]).toMatchObject({ owner_user_id: 'u1' })
  })
  it('an existing deal at another address never takes the lead\'s pin', async () => {
    let rows = seed({ ...OWN })
    expect(await make()).toMatchObject({ opportunity_id: 'd1', already_exists: true })
    expect(rows[0]).toMatchObject(OWN)
    expect(geocoded).toEqual([])
    rows = seed({})
    await make()
    expect(rows[0]).toMatchObject(OWN)
    expect(geocoded).toEqual([DEAL.address_text])
  })
  it.each([['not found', null], ['only partly matched', { partial: true }]])('%s = no pin', async (_n, a) => {
    answer = a
    const rows = seed({})
    await make()
    expect(rows[0]).toMatchObject({ lat: null, lng: null })
  })
  it('an existing deal at the lead\'s address still follows the lead\'s pin', async () => {
    const rows = seed({ address_text: LEAD.address_text, lat: null, lng: null })
    await make()
    expect(rows[0]).toMatchObject({ lat: LEAD.lat, lng: LEAD.lng })
  })
})

describe('editing the deal\'s address', () => {
  it('a new address is looked up; back to the lead\'s address takes the lead\'s pin', async () => {
    const rows = seed({ address_text: LEAD.address_text })
    expect((await edit({ address_text: DEAL.address_text })).status).toBe(200)
    expect(rows[0]).toMatchObject({ address_text: DEAL.address_text, ...OWN })
    await edit({ address_text: LEAD.address_text })
    expect(rows[0]).toMatchObject({ lat: LEAD.lat, lng: LEAD.lng })
    expect(geocoded).toEqual([DEAL.address_text])
  })
  it('not found or emptied: the old pin is cleared', async () => {
    answer = null
    const rows = seed({ address_text: LEAD.address_text })
    await edit({ address_text: DEAL.address_text })
    expect(rows[0]).toMatchObject({ lat: null, lng: null })
    const blank = seed({ ...OWN })
    await edit({ address_text: null })
    expect(blank[0]).toMatchObject({ lat: null, lng: null })
  })
  it('the same address keeps its own pin; saving it again repairs a borrowed one; other edits never touch the pin', async () => {
    let rows = seed({ ...OWN })
    await edit({ address_text: '612 beavers cove lane nw, Concord, NC 28027 USA' })
    expect(rows[0]).toMatchObject(OWN)
    expect(geocoded).toEqual([])
    rows = seed({})
    await edit({ notes: 'x' })
    expect(rows[0]).toMatchObject({ lat: LEAD.lat })
    await edit({ address_text: DEAL.address_text })
    expect(rows[0]).toMatchObject(OWN)
  })
})

describe('how exact a map match is (the quote’s automatic photo)', () => {
  const answer = (result: Record<string, unknown>) => {
    process.env.GOOGLE_MAPS_API_KEY = 'k'
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ status: 'OK', results: [{ geometry: { location: { lat: 1, lng: 2 }, location_type: 'GEOMETRIC_CENTER' }, ...result }] }) })) as never
  }
  it('only the building itself is precise', async () => {
    const { geocodeAddress } = await import('@/lib/lead-map-pin')
    const precise = async () => (await geocodeAddress('1 Made Up St'))?.precise
    answer({ types: ['street_address'] })
    expect(await precise()).toBe(true)
    answer({ types: ['premise'] })
    expect(await precise()).toBe(true)
    answer({ types: ['route'] })
    expect(await precise()).toBe(false)
    answer({ types: ['intersection'] })
    expect(await precise()).toBe(false)
    answer({ types: ['street_address'], partial_match: true })
    expect(await precise()).toBe(false)
  })
})
