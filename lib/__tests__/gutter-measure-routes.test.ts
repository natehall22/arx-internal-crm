/** @jest-environment node */
/**
 * Measure gutters against the in-memory fake DB: switch, company fence, who may save, a gutter row never counting as a yard
 * row (or the other way), the quote reading only this deal's (or its dealless lead's) measurement, owner-only settings, and
 * what a crew is shown.
 */
import { NextResponse } from 'next/server'

import { loadAreaMeasurements, loadDealGutter, latestHouseFromRows } from '@/lib/area-measure-db'
import { polygonAreaSqft } from '@/lib/area-measure'
import { loadCrewGutters } from '@/lib/gutter-crew'
import { mergeSettingsAt } from '@/lib/org-settings'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import type { ThreadViewer } from '@/lib/threads/visibility'

const ORG = 'org-1'
let viewer: ThreadViewer
let superAdmin = false
let featureOn = true
let db: ReturnType<typeof createFakeDb>

const baseViewer = (over: Partial<ThreadViewer> = {}): ThreadViewer => ({
  userId: 'u-me', orgId: ORG, ownerLike: true, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false,
  closerLike: false, setterLike: false, pricingBarred: false, insideSales: false, ...over,
})

const item = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, name: 'Seamless Gutters', unit: 'lf', unit_price: 12.8, active: true, price_options: null, ...over })

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  db = createFakeDb(
    {
      orgs: [{ id: ORG, settings: { features: { gutterMeasure: true }, gutterMeasure: { priceItemId: 'gut' } } }, { id: 'org-2', settings: {} }],
      customers: [{ id: 'c1', org_id: ORG, name: 'Ann', address_text: '5 Elm St' }, { id: 'cx', org_id: 'org-2', name: 'Theirs' }],
      leads: [{ id: 'l-1', org_id: ORG, owner_user_id: 'u-me', customer_id: 'c1', address_text: '5 Elm St' }],
      opportunities: [
        { id: 'd1', org_id: ORG, customer_id: 'c1', lead_id: 'l-1', owner_user_id: 'u-me', address_text: '5 Elm St', status: 'open' },
        { id: 'd2', org_id: ORG, customer_id: 'c1', lead_id: 'l-1', owner_user_id: 'u-me', address_text: '9 Oak St', status: 'open' },
        { id: 'dx', org_id: 'org-2', customer_id: 'cx', lead_id: null, owner_user_id: 'u-x' },
      ],
      properties: [],
      scheduled_appointments: [],
      area_measurements: [],
      pricebook_items: [item('gut'), item('sized', { price_options: [{ key: 'a', label: 'A', price: 1 }] }), item('free', { unit_price: 0 }), item('each', { unit: 'each' }), item('theirs', { org_id: 'org-2' })],
      proposals: [],
      proposal_line_items: [],
      ...extra,
    },
    {
      rpc: {
        merge_org_settings: (args, tables) => {
          const row = tables.orgs.find((o) => o.id === args.p_org_id)
          if (row) row.settings = mergeSettingsAt(row.settings, args.p_path as string[], args.p_set as Record<string, unknown>, (args.p_remove as string[]) ?? [])
          return null
        },
      },
    }
  )
}

jest.mock('@/lib/threads/api', () => {
  const actual = jest.requireActual('@/lib/threads/api')
  return { ...actual, threadAuth: async () => ({ admin: db.client, profile: { id: viewer.userId, org_id: viewer.orgId, role: viewer.setterLike ? 'setter' : 'sales_rep' }, viewer }) }
})
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u-me', org_id: ORG, role: 'admin', is_super_admin: superAdmin } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/org-features-server', () => ({
  orgFeatureOffResponse: async () => (featureOn ? null : NextResponse.json({ error: 'off', code: 'feature_off' }, { status: 403 })),
  isOrgFeatureOn: async () => featureOn,
}))

import * as route from '@/app/api/gutter-measure/route'
import * as quoteRoute from '@/app/api/gutter-measure/quote/route'
import * as settingsRoute from '@/app/api/gutter-measure/settings/route'

const req = (method: string, path: string, body?: unknown) => new Request(`https://crm.test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const save = (body: unknown) => route.POST(req('POST', '/api/gutter-measure', body))
const quote = async (deal: string) => (await quoteRoute.GET(req('GET', `/api/gutter-measure/quote?opportunity_id=${deal}`))).json()
const run = (feet: number) => ({ typed: true, feet })
const rows = () => db.tables.area_measurements
const stamp = (i: number, day: number) => { rows()[i].created_at = `2026-12-${String(day).padStart(2, '0')}T12:00:00Z` }

beforeEach(() => {
  viewer = baseViewer()
  superAdmin = false
  featureOn = true
  seed()
})

describe('switch, company fence, roles', () => {
  it('off: nothing is read or written', async () => {
    featureOn = false
    expect((await save({ opportunityId: 'd1', runs: [run(40)] })).status).toBe(403)
    expect((await quoteRoute.GET(req('GET', '/api/gutter-measure/quote?opportunity_id=d1'))).status).toBe(403)
    superAdmin = true
    expect((await settingsRoute.PATCH(req('PATCH', '/api/gutter-measure/settings', { priceItemId: 'gut' }))).status).toBe(404)
    expect(rows()).toHaveLength(0)
  })
  it("another company's deal or customer is not found", async () => {
    expect((await save({ opportunityId: 'dx', runs: [run(40)] })).status).toBe(404)
    expect((await save({ customerId: 'cx', runs: [run(40)] })).status).toBe(404)
    expect((await quoteRoute.GET(req('GET', '/api/gutter-measure/quote?opportunity_id=dx'))).status).toBe(404)
    expect(rows()).toHaveLength(0)
  })
  it('a field role looks but cannot save', async () => {
    viewer = baseViewer({ ownerLike: false, setterLike: true })
    expect((await save({ opportunityId: 'd1', runs: [run(40)] })).status).toBe(403)
    expect(rows()).toHaveLength(0)
  })
  it('a field role on their own deal measures but is told nothing about its quotes', async () => {
    seed({ proposals: [{ id: 'p1', org_id: ORG, opportunity_id: 'd1', status: 'draft', proposal_number: 'P-00192', total: 6478.96, measured_squares: 20, updated_at: '2026-12-08' }] })
    await save({ opportunityId: 'd1', runs: [run(40)] })
    viewer = baseViewer({ ownerLike: false, setterLike: true })
    const res = await quoteRoute.GET(req('GET', '/api/gutter-measure/quote?opportunity_id=d1'))
    expect(res.status).toBe(403)
    expect(await res.text()).not.toMatch(/P-00192|6478/)
  })
  it('a save is a new row with the company stamped and the totals computed here', async () => {
    expect((await save({ opportunityId: 'd1', runs: [run(40), run(80)], corners: 2, totals: { feet: 1 } })).status).toBe(201)
    expect(rows()[0]).toMatchObject({ org_id: ORG, customer_id: 'c1', lead_id: 'l-1', opportunity_id: 'd1', created_by: 'u-me' })
    expect(rows()[0].totals).toEqual({ gutter: expect.objectContaining({ feet: 120, corners: 2, cornersSet: 2, cornersCounted: 0, downspouts: 5 }) })
  })
})

describe('gutter and yard rows never count as each other', () => {
  const square = [{ lat: 35, lng: -80 }, { lat: 35, lng: -80.001 }, { lat: 35.001, lng: -80.001 }, { lat: 35.001, lng: -80 }]
  const yard = { id: 'y1', org_id: ORG, customer_id: 'c1', property_id: 'p1', created_at: '2026-12-01T00:00:00Z', shapes: [{ id: 's', type: 'lawn', points: square, sqft: polygonAreaSqft(square) }], totals: { lawnSqft: 100, house: { count: 1, wallSqft: 10, eavesFt: 5, perimeterFt: 5, stories: [1] } } }
  it('a newer gutter row changes nothing in the yard list, latest, latestHouse or a one-row read', async () => {
    seed({ area_measurements: [yard] })
    await save({ customerId: 'c1', runs: [run(40)] })
    Object.assign(rows()[1], { property_id: 'p1', created_at: '2026-12-20T00:00:00Z' })
    for (const where of [{ customerId: 'c1' }, { propertyId: 'p1' }]) {
      const got = await loadAreaMeasurements(db.client, ORG, where, 1)
      expect(got.rows.map((r) => r.id)).toEqual(['y1'])
      expect(latestHouseFromRows(got.rows)?.wallSqft).toBe(10)
    }
    const gutters = await loadAreaMeasurements(db.client, ORG, { propertyId: 'p1' }, 1, 'gutter')
    expect(gutters.rows).toHaveLength(1)
    expect(gutters.rows[0].id).not.toBe('y1')
  })
  it('a yard row is never a gutter measurement', async () => {
    seed({ area_measurements: [{ ...yard, opportunity_id: 'd1' }] })
    expect(await loadDealGutter(db.client, ORG, 'd1')).toBeNull()
  })
})

describe('put on quote: only this deal', () => {
  it("never another deal's row, even one sharing the lead and customer", async () => {
    await save({ opportunityId: 'd2', runs: [run(400)] })
    expect((await quote('d1')).measurement).toBeNull()
  })
  it("a deal's own measurement beats a newer one on its lead", async () => {
    await save({ opportunityId: 'd1', runs: [run(159)] })
    stamp(0, 1)
    await save({ leadId: 'l-1', runs: [run(90)] })
    stamp(1, 9)
    expect((await quote('d1')).measurement.feet).toBe(159)
  })
  it('a lead row measured at another address never fills the deal', async () => {
    await save({ leadId: 'l-1', runs: [run(90)] })
    expect((await quote('d2')).measurement).toBeNull()
    rows()[0].address_text = '5 Elm Street.'
    expect((await quote('d1')).measurement.feet).toBe(90)
    rows()[0].address_text = '7 Elm St'
    expect((await quote('d1')).measurement).toBeNull()
  })
  it('a lead row saved before the deal is used; the deal row wins when newer', async () => {
    await save({ leadId: 'l-1', runs: [run(90)] })
    stamp(0, 1)
    expect((await quote('d1')).measurement.feet).toBe(90)
    await save({ opportunityId: 'd1', runs: [run(159)] })
    stamp(1, 2)
    await save({ opportunityId: 'd2', runs: [run(400)] })
    stamp(2, 3)
    expect((await quote('d1')).measurement.feet).toBe(159)
  })
  it('names the chosen item without a price; none chosen = null; a $0, sized or per-each item never counts', async () => {
    await save({ opportunityId: 'd1', runs: [run(159)] })
    expect((await quote('d1')).item).toEqual({ id: 'gut', name: 'Seamless Gutters' })
    for (const id of [null, 'free', 'sized', 'each', 'theirs']) {
      db.tables.orgs[0].settings = { features: { gutterMeasure: true }, gutterMeasure: { priceItemId: id } }
      expect((await quote('d1')).item).toBeNull()
    }
  })
  const draftRow = (id: string, day: number, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, opportunity_id: 'd1', status: 'draft', proposal_number: `P-${id}`, total: 100, measured_squares: null, updated_at: `2026-12-${String(day).padStart(2, '0')}`, ...over })
  const line = (proposal_id: string, over: Record<string, unknown> = {}) => ({ id: `${proposal_id}-${String(over.name ?? 'g')}`, proposal_id, unit: 'lf', name: 'Seamless Gutters', pricebook_item_id: 'gut', auto_kind: null, ...over })
  it('names the draft each choice would update; sent quotes and other deals are never offered', async () => {
    seed({
      proposals: [
        draftRow('sent', 9, { status: 'sent', measured_squares: 20 }),
        draftRow('roof', 8, { measured_squares: 20, total: 6478.96, proposal_number: 'P-00192' }),
        draftRow('gutters', 7),
        draftRow('other-deal', 10, { opportunity_id: 'd2' }),
      ],
      proposal_line_items: [line('gutters'), line('gutters', { name: 'Gutter guard', pricebook_item_id: null }), line('gutters', { name: 'Small order fee', pricebook_item_id: null, auto_kind: 'small_order' }), line('other-deal')],
    })
    expect((await quote('d1')).draft).toEqual({ withOther: { id: 'roof', number: 'P-00192', total: 6478.96 }, gutterOnly: { id: 'gutters', number: 'P-gutters', total: 100 } })
  })
  it('"Gutters only" never takes a siding draft, a flat-price draft with no lines, or a mixed one', async () => {
    seed({
      proposals: [draftRow('siding', 9), draftRow('flat', 8), draftRow('mixed', 7)],
      proposal_line_items: [line('siding', { name: 'Vinyl siding', unit: 'sq ft', pricebook_item_id: 'sid' }), line('mixed'), line('mixed', { name: 'Fascia wrap', pricebook_item_id: 'fas' })],
    })
    expect((await quote('d1')).draft).toEqual({ withOther: null, gutterOnly: null })
  })
})

describe('settings', () => {
  const patch = (body: unknown) => settingsRoute.PATCH(req('PATCH', '/api/gutter-measure/settings', body))
  it('owners only, per key, and only a by-the-foot item of this company', async () => {
    expect((await patch({ priceItemId: 'gut' })).status).toBe(403)
    superAdmin = true
    for (const id of ['free', 'sized', 'each', 'theirs', 7]) expect((await patch({ priceItemId: id })).status).toBe(400)
    expect((await patch({ downspoutSpacingFt: 3 })).status).toBe(400)
    db.tables.orgs[0].settings = { brand: { shortName: 'Keep' } }
    expect((await patch({ priceItemId: 'gut' })).status).toBe(200)
    expect((await patch({ downspoutSpacingFt: 40 })).status).toBe(200)
    expect(db.tables.orgs[0].settings).toEqual({ brand: { shortName: 'Keep' }, gutterMeasure: { priceItemId: 'gut', downspoutSpacingFt: 40 } })
  })
})

describe('what a crew is shown', () => {
  const sold = [{ pricebook_item_id: 'gut', name: 'Seamless Gutters', quantity: 150 }]
  const crew = (over: Partial<Parameters<typeof loadCrewGutters>[2]> = {}) => loadCrewGutters(db.client, ORG, { proposalId: null, projectOpportunityId: 'd1', soldLines: sold, changeOrderTexts: [], ...over })
  beforeEach(async () => {
    await save({ opportunityId: 'd1', runs: [{ ...run(159), note: 'back left corner' }] })
  })
  it('runs, counts and the sold feet; no price anywhere', async () => {
    const got = await crew()
    expect(got).toMatchObject({ soldFeet: 150, totals: { feet: 159, downspouts: 5 }, runs: [{ feet: 159, typed: true, note: 'back left corner' }] })
    expect(JSON.stringify(got)).not.toMatch(/12\.8|price/i)
  })
  it('nothing when gutters were not sold, unless a change order says gutter', async () => {
    expect(await crew({ soldLines: [] })).toBeNull()
    expect((await crew({ soldLines: [], changeOrderTexts: ['Add black gutters'] }))?.soldFeet).toBeNull()
  })
  it('signed change orders count in the sold feet', async () => {
    expect((await crew({ changeOrderTexts: ['Add 9 ft of gutter on the porch'] }))?.soldFeet).toBe(159)
    expect((await crew({ changeOrderTexts: ['Remove 50 lf of gutter. Add 2 squares of shingles'] }))?.soldFeet).toBe(100)
    expect((await crew({ soldLines: [], changeOrderTexts: ['Add 40 feet of 6 inch gutter'] }))?.soldFeet).toBe(40)
    expect((await crew({ changeOrderTexts: ['Replace 20 ft of damaged gutter board and gutter'] }))?.soldFeet).toBe(150)
    expect((await crew({ changeOrderTexts: ['Add gutter guards, 150 ft'] }))?.soldFeet).toBe(150)
  })
  it('taking a part off, or taking the run down to put it back, keeps the crew block', async () => {
    for (const text of ['Remove and reinstall gutters', 'Remove and re-hang the gutters', 'Remove one downspout', 'Remove one downspout from the gutter', 'Remove one gutter downspout', 'Delete gutter guards', 'Take off gutters for fascia work and put them back']) {
      expect([text, (await crew({ changeOrderTexts: [text] }))?.soldFeet]).toEqual([text, 150])
    }
    expect(await crew({ changeOrderTexts: ['Remove gutters and downspouts'] })).toBeNull()
  })
  it('a change order that takes the gutters off shows the crew nothing', async () => {
    expect(await crew({ changeOrderTexts: ['Remove gutters from contract'] })).toBeNull()
    expect(await crew({ changeOrderTexts: ['Customer declined the gutters'] })).toBeNull()
    expect(await crew({ soldLines: [], changeOrderTexts: ['Delete 150 ft of gutter'] })).toBeNull()
  })
  it("the proposal's deal wins; nothing for a deal with no measurement, or with the switch off", async () => {
    db.tables.proposals.push({ id: 'p9', org_id: ORG, opportunity_id: 'd2' })
    expect(await crew({ proposalId: 'p9' })).toBeNull()
    db.tables.orgs[0].settings = { features: { gutterMeasure: false } }
    expect(await crew()).toBeNull()
  })
})
