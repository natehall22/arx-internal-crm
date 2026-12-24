/** @jest-environment node */
/**
 * Roof measure "Generate estimate" makes a DRAFT QUOTE (owner, 2026-12-02): a proposals row + proposal_line_items, status draft,
 * through the builder's own writer (createProposal), on the deal, owned by the rep. Covers: the lines (price book wins over the
 * AI's price; short / ambiguous text and a different unit never link), the drawing saved as a roof_measurements row first
 * (same writer and checks as Save) and linked, squares, sales tax both ways (company rates / original typed rate), a second
 * tap opens the same quote (no duplicate, no second measurement, no second AI call), sales-doc-barred 403, another
 * company's deal 404, an AI refusal still makes the price-book draft, proposal numbers, the builder keeping an existing
 * quote's squares, the estimates tables never written, and the roof page sending the drawing and opening the quote.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG_A = 'aaaaaaaa-0000-4000-8000-0000000000aa'
const ORG_B = 'bbbbbbbb-0000-4000-8000-0000000000bb'
const OPP_A = 'a0000000-0000-4000-8000-0000000000a1'
const OPP_B = 'b0000000-0000-4000-8000-0000000000b1'
const LEAD_A = 'a0000000-0000-4000-8000-0000000000d1'

const s = {
  profile: { id: 'rep-1', org_id: ORG_A, role: 'sales_rep' } as Record<string, unknown>,
  featureOn: true,
  providerText: '',
  prompts: [] as string[],
  capReached: false,
  pricingBarred: false,
}
let db: ReturnType<typeof createFakeDb>

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: s.profile.id }, profile: s.profile }) }))
jest.mock('@/lib/supabase/request-client', () => ({ getRequestAccessToken: () => 'tok', createRequestScopedClient: () => db.client }))
jest.mock('@/lib/org-features-server', () => ({
  isOrgFeatureOn: async (_o: string, f: string) => (f === 'aiTasks' ? s.featureOn : true),
  orgFeatureOffResponse: async () => null,
}))
jest.mock('@/lib/demo-org', () => ({ demoStatusOf: async () => 'not_demo' }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: true }) }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => s.pricingBarred }))
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: async () => ({ fullAccess: true, permissionNames: new Set<string>(), denied: new Set<string>() }),
  resolveIsFieldRole: async () => false,
}))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false }))
jest.mock('@/lib/org-profile', () => ({
  loadOrgProfile: async () => ({ id: 'roofing' }),
  roofingOr: (_p: unknown, roofing: string) => roofing,
  t: () => 'Proposal',
}))
jest.mock('@/lib/ai/providers', () => ({
  getAiProvider: () => ({
    configured: () => true,
    complete: async (req: { messages: Array<{ content: unknown }> }) => {
      s.prompts.push(JSON.stringify(req.messages))
      return { text: s.providerText, usage: { inputTokens: 500, outputTokens: 40 } }
    },
    stream: async () => {
      throw new Error('down')
    },
  }),
}))

import { POST as estimatePost } from '@/app/api/ai/generate-estimate/route'
import { nextProposalNumber } from '@/lib/proposals/create-proposal'
import { builderBaseSquares } from '@/lib/proposals/builder-squares'

const AI_JSON = JSON.stringify({
  matchedLineItems: [
    // The AI says $999 for a price-book item: the price book's $120 wins.
    { pricebook_item_id: 'pb-1', name: 'IKO Cambridge shingles', quantity: 31.36, unit: 'square', unit_price: 999, category: 'Roofing' },
    { pricebook_item_id: 'pb-2', name: 'Synthetic underlayment', quantity: 8, unit: 'each' },
    { name: 'Pipe boot', quantity: 3, unit: 'each', unit_price: 25.5, is_taxable: false, category: 'Add-ons' },
  ],
  aiFlags: ['Check decking'],
  scopeSummary: 'Tear off and replace.',
})
const drawing = (extra: Record<string, unknown> = {}) => ({
  address: '1 Main St',
  lat: 35.4,
  lng: -80.6,
  total_area_sqft: 2800,
  total_squares: 28,
  quote_ready: true,
  facets: [
    { area_sqft: 1400, pitch: '6/12', pitch_source: 'manual', geometry_reviewed: true, points: [] },
    { area_sqft: 1400, pitch: '6/12', pitch_source: 'manual', geometry_reviewed: true, points: [] },
  ],
  ...extra,
})
const body = (extra: Record<string, unknown> = {}) => ({
  opportunityId: OPP_A,
  measurements: drawing(),
  roofSections: [{ type: 'facet', area_sqft: 1400 }, { type: 'facet', area_sqft: 1400 }, { type: 'ridge', length_ft: 40 }, { type: 'valley', length_ft: 20 }],
  config: { roofType: 'shingle', wasteFactor: 12, layers: 1, manufacturer: 'IKO', productLine: 'Cambridge', replaceDecking: 'if_needed' },
  ...extra,
})
const post = (b: unknown) =>
  estimatePost(new Request('http://x/api/ai/generate-estimate', { method: 'POST', body: JSON.stringify(b) }))

function seed(orgSettings: Record<string, unknown> = {}) {
  let n = 0
  db = createFakeDb(
    {
      user_settings: [{ user_id: 'rep-1', ai_enabled: true }],
      orgs: [{ id: ORG_A, settings: orgSettings }],
      leads: [{ id: LEAD_A, org_id: ORG_A, homeowner_name: 'Pat Homeowner', email: 'pat@example.com', phone: '555-0100' }],
      opportunities: [
        { id: OPP_A, org_id: ORG_A, lead_id: LEAD_A, customer_id: null, address_text: '1 Main St', project_type: 'roof', roof_squares: 28, layers: 1, notes: '' },
        { id: OPP_B, org_id: ORG_B, lead_id: null, customer_id: null, address_text: '9 Other Rd', project_type: 'roof', roof_squares: 20, layers: 1, notes: '' },
      ],
      roof_measurements: [],
      roof_facets: [],
      pricebook_items: [
        { id: 'pb-1', org_id: ORG_A, active: true, name: 'IKO Cambridge shingles', description: 'Architectural', category: 'Roofing', unit: 'square', unit_price: 120, is_labor: false, is_taxable: true },
        { id: 'pb-2', org_id: ORG_A, active: true, name: 'IKO Synthetic underlayment', description: 'roll', category: 'Roofing', unit: 'each', unit_price: 95, is_labor: false, is_taxable: true },
      ],
      proposals: [],
      proposal_line_items: [],
    },
    {
      idFactory: () => `a0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      relations: { opportunities: { leads: { table: 'leads', fk: 'lead_id' }, customers: { table: 'customers', fk: 'customer_id' } } },
      unique: { proposals: [{ name: 'proposals_estimate_source_key_uniq', cols: ['org_id', 'estimate_source_key'] }] },
      rpc: {
        ai_spend_reserve: () => (s.capReached ? { ok: false, used_microusd: 1 } : { ok: true, reservation_id: 'res-1' }),
        ai_spend_settle: () => ({ ok: true }),
      },
    }
  )
}

beforeEach(() => {
  Object.assign(s, { profile: { id: 'rep-1', org_id: ORG_A, role: 'sales_rep' }, featureOn: true, providerText: AI_JSON, prompts: [], capReached: false, pricingBarred: false })
  process.env.OPENAI_API_KEY = 'test'
  seed()
})

describe('Generate estimate → draft quote', () => {
  it('makes ONE draft quote on the deal, owned by the rep, with price-book prices, squares and the original typed tax rate', async () => {
    const res = await post(body())
    expect(res.status).toBe(200)
    const out = (await res.json()) as any
    const quotes = db.tables.proposals
    expect(quotes).toHaveLength(1)
    const q = quotes[0]
    expect(q).toMatchObject({
      org_id: ORG_A,
      opportunity_id: OPP_A,
      created_by: 'rep-1',
      status: 'draft',
      customer_name: 'Pat Homeowner',
      customer_address: '1 Main St',
      measured_squares: 28,
      sold_waste_percent: 12,
      sold_squares: 31.36,
      recommended_order_squares: 32,
      scope_of_work: 'Tear off and replace.',
    })
    expect(typeof q.estimate_source_key).toBe('string')
    // The drawing was saved first through the Save button's writer, on the deal, and the quote points at it.
    expect(db.tables.roof_measurements).toHaveLength(1)
    const m = db.tables.roof_measurements[0]
    expect(m).toMatchObject({ org_id: ORG_A, opportunity_id: OPP_A, created_by: 'rep-1', total_squares: 28, status: 'completed' })
    expect(q.roof_measurement_id).toBe(m.id)
    expect(q.proposal_number).toBe('P-00001')
    const lines = db.tables.proposal_line_items
    expect(lines.map((l) => [l.name, l.quantity, l.unit_price, l.line_total])).toEqual([
      ['IKO Cambridge shingles', 31.36, 120, 3763.2],
      ['Synthetic underlayment', 8, 95, 760],
      ['Pipe boot', 3, 25.5, 76.5],
    ])
    // No company rates: the builder's starting 8.25% on every line (computeProposalTotals legacy).
    expect(q.tax_rate).toBe(8.25)
    expect(q.subtotal).toBe(4599.7)
    expect(q.tax_amount).toBe(379.48)
    expect(q.total).toBe(4979.18)
    // The estimates tables are never written.
    expect(db.tables.estimates ?? []).toHaveLength(0)
    expect(db.tables.estimate_lines ?? []).toHaveLength(0)
    // The page gets the quote and where to open it.
    expect(out.proposal_url).toBe(`/proposals/builder?proposal_id=${q.id}&opportunity_id=${OPP_A}&measurement_id=${m.id}&squares=28`)
    expect(out.proposal).toMatchObject({ id: q.id, existing: false })
    expect(out.estimate).toMatchObject({ id: q.id, status: 'draft', total: 4979.18, overhead_amount: 0 })
    expect(out.line_items).toHaveLength(3)
    expect(out.ai_flags).toEqual(['Check decking', 'Some lines are not in your price book. Check their prices before sending.'])
  })

  it('company sales-tax rates: default rates, only taxable lines taxed, snapshot stored', async () => {
    seed({ salesTax: { enabled: true, rates: [{ id: 'nc', name: 'NC', percent: 7, active: true }], defaultRateIds: ['nc'] } })
    expect((await post(body())).status).toBe(200)
    const q = db.tables.proposals[0]
    // 4599.70 subtotal, the pipe boot ($76.50) is not taxable: 7% of 4523.20 = 316.62
    expect(q.tax_amount).toBe(316.62)
    expect(q.total).toBe(4916.32)
    expect(q.tax_lines).toEqual([expect.objectContaining({ id: 'nc', percent: 7, amount_cents: 31662 })])
    expect(db.tables.proposal_line_items.map((l) => l.taxable)).toEqual([true, true, false])
  })

  it('a second tap on the same drawing opens the same quote: no duplicate, nothing sent to the AI again', async () => {
    const first = (await (await post(body())).json()) as any
    const second = (await (await post(body())).json()) as any
    expect(db.tables.proposals).toHaveLength(1)
    expect(db.tables.roof_measurements).toHaveLength(1)
    expect(db.tables.proposal_line_items).toHaveLength(3)
    expect(s.prompts).toHaveLength(1)
    expect(second.proposal).toMatchObject({ id: first.proposal.id, existing: true })
    expect(second.proposal_url).toBe(first.proposal_url)
    // A changed drawing is a new draft.
    await post(body({ roofSections: [{ type: 'facet', area_sqft: 1500 }] }))
    expect(db.tables.proposals).toHaveLength(2)
    expect(db.tables.proposals[1].proposal_number).toBe('P-00002')
  })

  it('someone barred from sales documents is refused and nothing is written', async () => {
    s.pricingBarred = true
    expect((await post(body())).status).toBe(403)
    expect(db.tables.proposals).toHaveLength(0)
    expect(s.prompts).toHaveLength(0)
  })

  it("another company's deal is not found; nothing is written or sent", async () => {
    expect((await post(body({ opportunityId: OPP_B }))).status).toBe(404)
    expect((await post(body({ opportunityId: 'not-a-uuid' }))).status).toBe(404)
    expect(db.tables.proposals).toHaveLength(0)
    expect(db.tables.roof_measurements).toHaveLength(0)
    expect(s.prompts).toHaveLength(0)
  })

  it('an AI refusal (monthly allowance used up) still makes the price-book draft quote, and says why', async () => {
    s.capReached = true
    const out = (await (await post(body())).json()) as any
    expect(db.tables.proposals).toHaveLength(1)
    expect(out.line_items.length).toBeGreaterThan(0)
    expect(out.scope_summary).toBe('')
    // The fallback's lines with no price-book item ($0: drip edge, valley metal) are flagged too.
    expect(out.ai_flags).toEqual([expect.stringMatching(/allowance is used up/), 'Some lines have no price ($0). Add a price before sending.'])
    expect(s.prompts).toHaveLength(0)
  })

  it('company AI switch off: the price-book draft quote, with no AI note (only the $0 lines flag)', async () => {
    s.featureOn = false
    const out = (await (await post(body())).json()) as any
    expect(out.ai_flags).toEqual(['Some lines have no price ($0). Add a price before sending.'])
    expect(db.tables.proposals[0].status).toBe('draft')
  })

  it('a drawing Save would refuse (outline not reviewed) is refused here too: nothing saved, nothing sent', async () => {
    const res = await post(body({ measurements: drawing({ facets: [{ area_sqft: 1400, pitch: '6/12', pitch_source: 'manual', geometry_reviewed: false }] }) }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error).toMatch(/reviewed/)
    expect(db.tables.roof_measurements).toHaveLength(0)
    expect(db.tables.proposals).toHaveLength(0)
    expect(s.prompts).toHaveLength(0)
  })

  it('price-book matching: empty, short or ambiguous text never links; a different unit keeps the AI price and is flagged', async () => {
    s.providerText = JSON.stringify({
      matchedLineItems: [
        { description: '', name: 'Blank text', quantity: 1, unit: 'each', unit_price: 10 },
        { description: 'ip', name: 'Two letters', quantity: 1, unit: 'each', unit_price: 11 },
        { description: 'iko', name: 'Fits both items', quantity: 1, unit: 'each', unit_price: 12 },
        { description: 'underlayment', name: 'Underlayment', quantity: 8, unit: 'each', unit_price: 1 },
        { pricebook_item_id: 'pb-1', name: 'Shingles by the bundle', quantity: 95, unit: 'bundle', unit_price: 40 },
        { name: 'Haul away', quantity: 1, unit: 'job' },
      ],
    })
    const out = (await (await post(body())).json()) as any
    const lines = db.tables.proposal_line_items
    expect(lines.map((l) => [l.name, l.pricebook_item_id, l.unit, l.unit_price])).toEqual([
      ['Blank text', null, 'each', 10],
      ['Two letters', null, 'each', 11],
      ['Fits both items', null, 'each', 12],
      ['Underlayment', 'pb-2', 'each', 95],
      ['Shingles by the bundle', null, 'bundle', 40],
      ['Haul away', null, 'job', 0],
    ])
    expect(out.ai_flags).toEqual(expect.arrayContaining([
      expect.stringMatching(/Shingles by the bundle: the AI counted in bundle but your price book prices square/),
      'Some lines are not in your price book. Check their prices before sending.',
      'Some lines have no price ($0). Add a price before sending.',
    ]))
  })

  it('proposal numbers: the SQL counter when it is there, else the highest P-<n> + 1 (never COUNT + 1)', async () => {
    seed()
    db.tables.proposals.push(
      { id: 'p1', org_id: ORG_A, proposal_number: 'P-00007' },
      { id: 'p2', org_id: ORG_A, proposal_number: 'P-00003' },
      { id: 'p3', org_id: ORG_B, proposal_number: 'P-00099' },
      { id: 'p4', org_id: ORG_A, proposal_number: 'Q-0500' }
    )
    expect(await nextProposalNumber(db.client, ORG_A)).toBe('P-00008')
    // by number, not text: P-100000 sorts before P-99999 as text
    db.tables.proposals.push({ id: 'p5', org_id: ORG_B, proposal_number: 'P-99999' }, { id: 'p6', org_id: ORG_B, proposal_number: 'P-100000' })
    expect(await nextProposalNumber(db.client, ORG_B)).toBe('P-100001')
    const withCounter = { rpc: async () => ({ data: 'P-00042', error: null }) } as never
    expect(await nextProposalNumber(withCounter, ORG_A)).toBe('P-00042')
    const broken = { rpc: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }) } as never
    await expect(nextProposalNumber(broken, ORG_A)).rejects.toThrow(/permission denied/)
  })

  it('the builder keeps an existing quote’s own squares (a newer measurement never changes a re-save)', () => {
    expect(builderBaseSquares({ savedMeasuredSquares: 28, measurementSquares: 33, urlSquares: '40' })).toBe(28)
    expect(builderBaseSquares({ savedMeasuredSquares: null, measurementSquares: 33, urlSquares: '40' })).toBe(33)
    expect(builderBaseSquares({ savedMeasuredSquares: 0, measurementSquares: null, urlSquares: '40' })).toBe(40)
    expect(builderBaseSquares({ savedMeasuredSquares: null, measurementSquares: null, urlSquares: null })).toBe(0)
    const page = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(page).toContain('const baseSquares = builderBaseSquares({ savedMeasuredSquares: savedProposalSquares, measurementSquares: measurementData?.total_squares, urlSquares })')
    expect(page).toContain('setSavedProposalSquares(p.measured_squares == null ? null : Number(p.measured_squares))')
    // ...and the saved squares are what a re-save writes back.
    expect(page).toContain('measured_squares: !withoutRoof && baseSquares > 0 ? Number(baseSquares.toFixed(2)) : null')
  })

  it('the roof measure page sends the drawing and opens the draft quote', () => {
    const src = readFileSync(join(process.cwd(), 'app/tools/roof-measure/page.tsx'), 'utf8')
    const start = src.indexOf('const generateSmartEstimate')
    const handler = src.slice(start, src.indexOf('finally {', start))
    expect(start).toBeGreaterThan(0)
    expect(handler).toMatch(/^\s+measurements,$/m)
    expect(handler).toContain("if (typeof data?.proposal_url === 'string') router.push(data.proposal_url)")
  })
})
