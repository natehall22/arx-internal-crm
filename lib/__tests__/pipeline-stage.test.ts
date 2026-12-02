/**
 * @jest-environment node
 *
 * Pipeline tabs (Nathan, 2026-12-02): Lead = no quote yet, Opportunity = quote sent, Customer = signed. VIEW ONLY.
 * Proves: the one rule, nothing dropped and nothing listed twice, the per-role scope the lists already apply, field roles unchanged.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import {
  canViewInboundList,
  dealStage,
  leadShownInList,
  parseStage,
  partitionPipeline,
  proposalCountsAsSent,
  usesPipelineTabs,
  type StageDeal,
} from '@/lib/pipeline-stage'
import { loadQuoteSentDealIds, loadViewerStageDeals } from '@/lib/pipeline-stage-db'

describe('stage rule', () => {
  it('won is a customer; a sent quote is an opportunity (lost included); no quote is a lead', () => {
    expect(dealStage({ status: 'won' }, false)).toBe('customer')
    expect(dealStage({ status: 'won' }, true)).toBe('customer')
    expect(dealStage({ status: 'open' }, true)).toBe('opportunity')
    expect(dealStage({ status: 'in_progress' }, true)).toBe('opportunity')
    expect(dealStage({ status: 'lost' }, true)).toBe('opportunity')
    expect(dealStage({ status: 'lost' }, false)).toBe('lead')
    expect(dealStage({ status: 'open' }, false)).toBe('lead')
    expect(dealStage({ status: null }, false)).toBe('lead')
  })
  it('a quote is sent once its proposal left draft', () => {
    for (const s of ['sent', 'viewed', 'accepted', 'declined', 'expired']) expect(proposalCountsAsSent(s)).toBe(true)
    expect(proposalCountsAsSent('draft')).toBe(false)
    expect(proposalCountsAsSent(null)).toBe(false)
  })
  it('parses stage values', () => {
    expect(parseStage('lead')).toBe('lead')
    expect(parseStage('CUSTOMER')).toBe('customer')
    expect(parseStage('won')).toBeNull()
    expect(parseStage(null)).toBeNull()
  })
})

describe('partition: nothing dropped, nothing duplicated', () => {
  // Deterministic pseudo-random so a failure reproduces.
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)

  it('every lead row and every deal is represented exactly once, across 300 random worlds', () => {
    for (let w = 0; w < 300; w++) {
      const leads = Array.from({ length: Math.floor(rnd() * 12) }, (_, i) => ({ id: `l${i}` }))
      const deals: StageDeal[] = Array.from({ length: Math.floor(rnd() * 14) }, (_, i) => ({
        id: `d${i}`,
        lead_id: rnd() < 0.2 ? null : `l${Math.floor(rnd() * 14)}`, // may point at a lead this viewer does not see
        status: ['open', 'in_progress', 'won', 'lost'][Math.floor(rnd() * 4)],
        quoteSent: rnd() < 0.4,
      }))
      const tabs = partitionPipeline(leads, deals)
      const all = [...tabs.lead, ...tabs.opportunity, ...tabs.customer]
      // no item listed twice
      const keys = all.map((i) => `${i.kind}:${i.id}`)
      expect(new Set(keys).size).toBe(keys.length)
      // opportunity / customer tabs hold only deals of that stage
      for (const i of tabs.opportunity) expect(i.kind === 'deal' && dealStage(deals.find((d) => d.id === i.id)!, deals.find((d) => d.id === i.id)!.quoteSent)).toBe('opportunity')
      for (const i of tabs.customer) expect(i.kind === 'deal' && deals.find((d) => d.id === i.id)!.status).toBe('won')
      // nothing dropped: every deal has its own row, or its lead row is listed in the Leads tab
      const listedLeads = new Set(tabs.lead.filter((i) => i.kind === 'lead').map((i) => i.id))
      const listedDeals = new Set(all.filter((i) => i.kind === 'deal').map((i) => i.id))
      for (const d of deals) {
        const own = listedDeals.has(d.id)
        const viaLead = d.lead_id !== null && listedLeads.has(d.lead_id) && dealStage(d, d.quoteSent) === 'lead'
        expect(own || viaLead).toBe(true)
        expect(own && viaLead).toBe(false) // a deal is never both its own row and its lead's row
      }
      // every lead row is listed, or all of its deals moved on (so it is represented by them)
      for (const l of leads) {
        if (listedLeads.has(l.id)) continue
        const its = deals.filter((d) => d.lead_id === l.id)
        expect(its.length).toBeGreaterThan(0)
        for (const d of its) expect(listedDeals.has(d.id) && dealStage(d, d.quoteSent) !== 'lead').toBe(true)
      }
    }
  })

  it("matches today's union: today lists every lead row and every deal; the tabs list the same records once", () => {
    const leads = [{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }, { id: 'l4' }]
    const deals: StageDeal[] = [
      { id: 'd1', lead_id: 'l1', status: 'open', quoteSent: false }, // lead stage: l1 row stands for it
      { id: 'd2', lead_id: 'l2', status: 'open', quoteSent: true }, // opportunity: l2 row leaves, d2 shows
      { id: 'd3', lead_id: 'l3', status: 'won', quoteSent: true }, // customer
      { id: 'd4', lead_id: null, status: 'open', quoteSent: false }, // no lead: its own row in Leads
      { id: 'd5', lead_id: 'someone-elses-lead', status: 'open', quoteSent: false }, // closer's deal on a setter's lead
      { id: 'd6', lead_id: 'l4', status: 'lost', quoteSent: false }, // lost, no quote: a lead
    ]
    const t = partitionPipeline(leads, deals)
    expect(t.lead.map((i) => `${i.kind}:${i.id}`).sort()).toEqual(['deal:d4', 'deal:d5', 'lead:l1', 'lead:l4'])
    expect(t.opportunity.map((i) => i.id)).toEqual(['d2'])
    expect(t.customer.map((i) => i.id)).toEqual(['d3'])
  })

  it('a lead with one quoted deal and one unquoted deal keeps its row (the unquoted deal still has a home)', () => {
    const t = partitionPipeline([{ id: 'l1' }], [
      { id: 'a', lead_id: 'l1', status: 'open', quoteSent: true },
      { id: 'b', lead_id: 'l1', status: 'open', quoteSent: false },
    ])
    expect(t.lead.map((i) => i.id)).toEqual(['l1'])
    expect(t.opportunity.map((i) => i.id)).toEqual(['a'])
  })

  it("a viewer with no deals sees every lead row, as today", () => {
    const t = partitionPipeline([{ id: 'l1' }, { id: 'l2' }], [])
    expect(t.lead).toHaveLength(2)
    expect(t.opportunity).toHaveLength(0)
    expect(t.customer).toHaveLength(0)
  })
})

describe('who gets stage tabs', () => {
  const on = (role: string, extra: Partial<{ canViewOpportunities: boolean; insideSalesScoped: boolean }> = {}) =>
    usesPipelineTabs({ role, canViewOpportunities: true, insideSalesScoped: false, ...extra })
  it('owners, admins, managers, closers and sales reps work the pipeline', () => {
    for (const r of ['admin', 'owner', 'regional_manager', 'sales_manager', 'closer', 'sales_rep', 'rep', 'operations']) expect(on(r)).toBe(true)
  })
  it('field roles and inside sales keep exactly what they see today', () => {
    for (const r of ['setter', 'canvasser', 'setter_manager']) expect(on(r)).toBe(false)
    expect(on('inside_sales', { insideSalesScoped: true })).toBe(false)
  })
  it('someone who cannot open Opportunities keeps every lead row', () => {
    expect(on('sales_rep', { canViewOpportunities: false })).toBe(false)
  })
  it('inbound visibility rule is the list\'s own', () => {
    expect(canViewInboundList({ role: 'sales_rep', fullAccess: false, hasInboundPermission: false })).toBe(false)
    expect(canViewInboundList({ role: 'admin', fullAccess: false, hasInboundPermission: false })).toBe(true)
    expect(leadShownInList({ channel: 'inbound', owner_user_id: 'u2' }, 'u1', false)).toBe(false)
    expect(leadShownInList({ channel: 'inbound', owner_user_id: 'u1' }, 'u1', false)).toBe(true)
    expect(leadShownInList({ channel: null, owner_user_id: 'u2' }, 'u1', false)).toBe(true)
  })
})

describe('deals each role sees (the Opportunities list scope, reused)', () => {
  const ORG = 'aaaaaaaa-0000-4000-8000-000000000001'
  const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002'
  const world = () =>
    createFakeDb({
      leads: [],
      opportunities: [
        { id: 'd-mine', org_id: ORG, lead_id: 'l1', customer_id: null, owner_user_id: 'rep1', setter_user_id: null, status: 'open' },
        { id: 'd-set-by-me', org_id: ORG, lead_id: 'l2', customer_id: null, owner_user_id: 'rep2', setter_user_id: 'rep1', status: 'won' },
        { id: 'd-theirs', org_id: ORG, lead_id: 'l3', customer_id: null, owner_user_id: 'rep2', setter_user_id: null, status: 'open' },
        { id: 'd-other-co', org_id: OTHER, lead_id: 'x', customer_id: null, owner_user_id: 'rep1', setter_user_id: null, status: 'open' },
      ],
      proposals: [
        { id: 'p1', org_id: ORG, opportunity_id: 'd-mine', status: 'sent' },
        { id: 'p2', org_id: ORG, opportunity_id: 'd-theirs', status: 'draft' },
        { id: 'p3', org_id: OTHER, opportunity_id: 'd-theirs', status: 'sent' },
      ],
    }).client
  const ids = (deals: StageDeal[]) => deals.map((d) => d.id).sort()

  it('a rep sees only the deals they own or set; the quote flag follows non-draft proposals of this company', async () => {
    const deals = await loadViewerStageDeals(world(), { id: 'rep1', org_id: ORG, role: 'sales_rep' })
    expect(ids(deals)).toEqual(['d-mine', 'd-set-by-me'])
    expect(deals.find((d) => d.id === 'd-mine')!.quoteSent).toBe(true)
  })
  it('a manager / owner sees the whole company, never another company', async () => {
    for (const role of ['admin', 'sales_manager', 'regional_manager']) {
      const deals = await loadViewerStageDeals(world(), { id: 'boss', org_id: ORG, role })
      expect(ids(deals)).toEqual(['d-mine', 'd-set-by-me', 'd-theirs'])
      expect(deals.find((d) => d.id === 'd-theirs')!.quoteSent).toBe(false) // draft only; another company's sent proposal never counts
    }
  })
  it('a work-category limited person only gets deals in their categories', async () => {
    const db = createFakeDb({
      opportunities: [
        { id: 'd1', org_id: ORG, lead_id: 'l1', customer_id: 'c1', owner_user_id: 'u', setter_user_id: null, status: 'open' },
        { id: 'd2', org_id: ORG, lead_id: 'l2', customer_id: 'c2', owner_user_id: 'u', setter_user_id: null, status: 'open' },
      ],
      customers: [
        { id: 'c1', org_id: ORG, category: 'residential' },
        { id: 'c2', org_id: ORG, category: 'commercial' },
      ],
      proposals: [],
    }).client
    const deals = await loadViewerStageDeals(db, { id: 'u', org_id: ORG, role: 'sales_manager', category_limit: ['residential'] })
    expect(ids(deals)).toEqual(['d1'])
  })
  it('loadQuoteSentDealIds counts every non-draft status', async () => {
    const db = createFakeDb({
      proposals: ['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired'].map((s, i) => ({ id: `p${i}`, org_id: ORG, opportunity_id: `d${i}`, status: s })),
    }).client
    const sent = await loadQuoteSentDealIds(db, ORG, ['d0', 'd1', 'd2', 'd3', 'd4', 'd5'])
    expect(Array.from(sent).sort()).toEqual(['d1', 'd2', 'd3', 'd4', 'd5'])
  })
  it('a failed read throws (callers then show every record)', async () => {
    const boom = { from: () => { const c: any = { select: () => c, eq: () => c, in: () => c, order: () => c, range: () => Promise.resolve({ data: null, error: { message: 'down' } }) }; return c } } as never
    await expect(loadQuoteSentDealIds(boom, ORG, ['d1'])).rejects.toThrow('down')
  })
})
