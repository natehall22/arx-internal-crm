/** @jest-environment node */
/**
 * An existing quote shows ONE drawing (review 2026-12-02): its own measurement (stored link, else the deal measurement whose
 * squares match the quote's, else — for a quote saved without squares — the newest, as before), its own squares in every
 * figure, and a newer measurement is only OFFERED ("Use it"). Tapping re-bases squares + cap lines and the save stores
 * the new link (this company's measurement on this deal only); not tapping keeps every number.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

import { readFileSync } from 'fs'
import { join } from 'path'

const mockDb = { current: null as unknown }
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, proposalHiddenFrom: async () => false, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
// The builder gate (mayQuote) reads the one viewer resolver: this suite is about pricing, so the caller is a plain salesperson.
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async (_a: unknown, p: { id: string; org_id: string }) => ({ userId: p.id, orgId: p.org_id, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: true, setterLike: false, pricingBarred: false, insideSales: false, fieldRoleLike: false }) }))
jest.mock('@/lib/quotes/recurring-lines', () => ({ builderPlanTemplates: async () => [], cleanRecurringLines: async (_a: unknown, _o: unknown, lines: unknown[]) => ({ ok: true, lines }) }))
jest.mock('@/lib/sales-tax-server', () => {
  const actual = jest.requireActual('@/lib/sales-tax-server')
  return { ...actual, proposalSalesTaxFields: async () => null }
})
jest.mock('@/lib/org-profile', () => {
  const actual = jest.requireActual('@/lib/org-profile')
  return { ...actual, loadOrgProfile: async () => actual.resolveOrgProfile({}) }
})
jest.mock('@/lib/financials-access', () => ({ canSeeFinancials: async () => true }))

import { NextRequest } from 'next/server'
import { GET, PUT } from '@/app/api/proposals/builder/route'
import { loadQuoteMeasurements } from '@/lib/proposal-builder-measurement'
import { builderBaseSquares, rebaseCapLines, capLineDescription } from '@/lib/proposals/builder-squares'
import { ridgeHipCapOrderSummary } from '@/lib/hip-ridge-cap-squares'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const OPP = 'opp-1'
const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`

const seed = (proposal: Record<string, unknown>) => ({
  users: [{ id: 'u1', org_id: O, role: 'admin' }],
  opportunities: [{ id: OPP, org_id: O, address_text: '1 Main St', roof_squares: 40 }],
  roof_measurements: [
    { id: 'm-old', org_id: O, opportunity_id: OPP, status: 'completed', total_squares: 28, ridges_lf: 40, hips_lf: 0, created_at: '2026-11-01T10:00:00Z' },
    { id: 'm-new', org_id: O, opportunity_id: OPP, status: 'completed', total_squares: 33, ridges_lf: 66, hips_lf: 30, created_at: '2026-12-01T10:00:00Z' },
    { id: 'm-b', org_id: 'org-b', opportunity_id: null, status: 'completed', total_squares: 50, created_at: '2026-12-02T10:00:00Z' },
  ],
  proposals: [{ id: 'q1', org_id: O, opportunity_id: OPP, status: 'draft', proposal_number: 'P-00001', customer_name: 'Pat', customer_address: '1 Main St', ...proposal }],
  proposal_line_items: [],
})

describe('the quote’s own drawing (lib/proposal-builder-measurement.ts)', () => {
  it('the stored link wins; a newer measurement is only offered', async () => {
    const db = createFakeDb(seed({ roof_measurement_id: 'm-old', measured_squares: 28 }))
    const r = await loadQuoteMeasurements(db.client, O, { proposal: db.tables.proposals[0], measurementId: null, opportunityId: OPP })
    expect(r.measurement?.id).toBe('m-old')
    expect(r.newer?.id).toBe('m-new')
  })
  it('an older quote with no link: the measurement whose squares match the quote', async () => {
    const db = createFakeDb(seed({ measured_squares: 28 }))
    const r = await loadQuoteMeasurements(db.client, O, { proposal: db.tables.proposals[0], measurementId: null, opportunityId: OPP })
    expect(r.measurement?.id).toBe('m-old')
    expect(r.newer?.id).toBe('m-new')
  })
  it('no matching measurement: none shown (never a different drawing), the newest offered', async () => {
    const db = createFakeDb(seed({ measured_squares: 30 }))
    const r = await loadQuoteMeasurements(db.client, O, { proposal: db.tables.proposals[0], measurementId: null, opportunityId: OPP })
    expect(r.measurement).toBeNull()
    expect(r.newer?.id).toBe('m-new')
  })
  it('a quote saved without squares keeps the old behaviour (newest), nothing offered', async () => {
    const db = createFakeDb(seed({ measured_squares: null }))
    const r = await loadQuoteMeasurements(db.client, O, { proposal: db.tables.proposals[0], measurementId: null, opportunityId: OPP })
    expect(r.measurement?.id).toBe('m-new')
    expect(r.newer).toBeNull()
  })
  it('a link to another company’s measurement is ignored', async () => {
    const db = createFakeDb(seed({ roof_measurement_id: 'm-b', measured_squares: 28 }))
    const r = await loadQuoteMeasurements(db.client, O, { proposal: db.tables.proposals[0], measurementId: null, opportunityId: OPP })
    expect(r.measurement?.id).toBe('m-old') // fell back to the squares match, never org-b's row
  })
})

describe('GET /api/proposals/builder?proposal_id: a reopened quote shows one consistent drawing', () => {
  it('returns the quote’s own measurement and offers the newer one', async () => {
    const db = createFakeDb(seed({ roof_measurement_id: 'm-old', measured_squares: 28 }))
    mockDb.current = db.client
    const res = await GET(new NextRequest('http://localhost/api/proposals/builder?proposal_id=q1', { headers: { cookie } }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.measurement.id).toBe('m-old')
    expect(body.newerMeasurement.id).toBe('m-new')
  })
  it('a new quote (no proposal_id) is unchanged: newest completed measurement, nothing offered', async () => {
    const db = createFakeDb(seed({}))
    mockDb.current = db.client
    const res = await GET(new NextRequest(`http://localhost/api/proposals/builder?opportunity_id=${OPP}`, { headers: { cookie } }))
    const body = (await res.json()) as any
    expect(body.measurement.id).toBe('m-new')
    expect(body.newerMeasurement).toBeNull()
  })
})

describe('PUT: "Use it" stores the new drawing; only this company’s measurement on this deal', () => {
  const put = (proposal: Record<string, unknown>) =>
    PUT(new NextRequest('http://localhost/api/proposals/builder', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ proposal_id: 'q1', proposal, lineItems: [] }) }))
  const base = { customer_name: 'Pat', customer_address: '1 Main St', opportunity_id: OPP, measured_squares: 33 }
  it('saves the link when the rep tapped Use it', async () => {
    const db = createFakeDb(seed({ roof_measurement_id: 'm-old', measured_squares: 28 }))
    mockDb.current = db.client
    expect((await put({ ...base, roof_measurement_id: 'm-new' })).status).toBe(200)
    expect(db.tables.proposals[0]).toMatchObject({ roof_measurement_id: 'm-new', measured_squares: 33 })
  })
  it('a save without it leaves the link alone', async () => {
    const db = createFakeDb(seed({ roof_measurement_id: 'm-old', measured_squares: 28 }))
    mockDb.current = db.client
    expect((await put({ ...base, measured_squares: 28 })).status).toBe(200)
    expect(db.tables.proposals[0]).toMatchObject({ roof_measurement_id: 'm-old', measured_squares: 28 })
  })
  it('another company’s measurement is refused and nothing is saved', async () => {
    const db = createFakeDb(seed({ roof_measurement_id: 'm-old', measured_squares: 28 }))
    mockDb.current = db.client
    expect((await put({ ...base, roof_measurement_id: 'm-b' })).status).toBe(404)
    expect(db.tables.proposals[0]).toMatchObject({ roof_measurement_id: 'm-old', measured_squares: 28 })
  })
})

describe('the builder screen', () => {
  const capInput = (m: { ridges_lf: number; hips_lf: number }) => ({
    cap: ridgeHipCapOrderSummary(m),
    ridgesLf: m.ridges_lf,
    hipsLf: m.hips_lf,
    ridgeName: 'Ridge Cap Shingles',
    hipName: 'Hip Cap Shingles',
    ridgeLfPerBundle: 33,
    hipLfPerBundle: 33,
  })
  const lines = [
    { id: 'l1', name: 'Shingles', quantity: 31.36, unit_price: 120, line_total: 3763.2 },
    { id: 'l2', name: 'Ridge Cap Shingles', quantity: 0.4, unit_price: 100, line_total: 40, description: 'old' },
  ]

  it('not tapping keeps the quote’s numbers: its own squares win over any measurement', () => {
    expect(builderBaseSquares({ savedMeasuredSquares: 28, measurementSquares: 33, urlSquares: null })).toBe(28)
  })

  it('tapping Use it re-bases squares and the cap lines from the new drawing; other lines untouched', () => {
    expect(builderBaseSquares({ savedMeasuredSquares: null, measurementSquares: 33, urlSquares: null })).toBe(33)
    const m = { ridges_lf: 66, hips_lf: 30 }
    const cap = ridgeHipCapOrderSummary(m)!
    const out = rebaseCapLines(lines, capInput(m))
    expect(out[0]).toEqual(lines[0])
    expect(out[1]).toMatchObject({ quantity: cap.ridgeCapSq, line_total: cap.ridgeCapSq * 100, description: capLineDescription(cap.ridgeCapSq, 66, 33) })
    // a drawing with no ridge / hip lengths leaves the cap lines as they are
    expect(rebaseCapLines(lines, capInput({ ridges_lf: 0, hips_lf: 0 }))).toEqual(lines)
  })

  it('every figure reads the quote’s squares, and Use it is a 44px tap that changes nothing until tapped', () => {
    const page = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(page).not.toContain('measurementData.total_squares?.toFixed(1)') // banner + "Based on" used the measurement before
    expect(page).toContain("bannerSquaresDisplay(baseSquares, effectiveWastePercent,")
    expect(page).toContain('<>Based on {baseSquares.toFixed(1)}')
    const card = page.slice(page.indexOf('data-testid="newer-measurement"'), page.indexOf('{/* Measurement Summary Banner */}'))
    expect(card).toContain('min-h-[44px]')
    expect(card).toContain('Nothing changes unless you tap Use it.')
    for (const step of ['rebaseCapLines(prev', 'setMeasurementData(newerMeasurement)', 'setSavedProposalSquares(null)', 'setChosenMeasurementId(String(newerMeasurement.id))']) {
      expect(card).toContain(step)
    }
    expect(page).toContain('...(chosenMeasurementId ? { roof_measurement_id: chosenMeasurementId } : {}),')
    // the auto cap line and a re-base share one wording
    expect(page).toContain('description: capLineDescription(capOrder.ridgeCapSq, ridgesLf, RIDGE_CAP_LF_PER_BUNDLE),')
  })
})
