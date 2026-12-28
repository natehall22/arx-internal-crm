/** @jest-environment node */
/**
 * Door soft wash, the rep's side: `sellSoftWashAtPin` (the one tool behind the web canvass app and the iPhone app). Company scope,
 * who may sell (canvassers yes, crew no), the double tap, the price floor, the switch, and the open-day rule. The writers it chains
 * (customer, deal, proposal, link) are stubbed at their own doors; the gate, the scope and the order are the real code.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG_A = 'org-a'
const ORG_B = 'org-b'
const TEMPLATE = '11111111-1111-4111-8111-111111111111'
const SUB = '22222222-2222-4222-8222-222222222222'
const PIN_A = '33333333-3333-4333-8333-333333333333'
const PIN_B = '44444444-4444-4444-8444-444444444444'

let features: Record<string, Record<string, boolean>> = {}
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async (_c: unknown, orgId: string) => features[orgId] ?? { softWash: false, canvassing: true, servicePlans: false, quoteApproval: false } }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: () => null, leadInScope: async () => true }))
jest.mock('@/lib/effective-permissions', () => ({ resolveIsCrewFieldRole: async (_a: unknown, p: { role: string }) => p.role === 'field_tech' }))
jest.mock('@/lib/service-plans-db', () => ({ loadTemplate: async (_a: unknown, orgId: string, id: string) => (id === TEMPLATE && orgId === ORG_A ? { id: TEMPLATE, name: 'Siding soft wash', active: true } : null) }))
const customerIdForLead = jest.fn(async () => 'cust-1')
jest.mock('@/lib/customer-file/ensure-customer', () => ({ customerIdForLead: (...a: unknown[]) => (customerIdForLead as (...x: unknown[]) => unknown)(...a) }))
let cardAtSigning = false
jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: async () => ({ ready: true, account: { account_id: 'acct_1' }, settings: { autopay: true, cardAtSigning } }) }))
let fake: ReturnType<typeof createFakeDb>
jest.mock('@/lib/new-deal', () => ({
  insertOpportunityRow: async (_c: unknown, _o: string, row: Record<string, unknown>) => {
    const r = { id: `opp-${fake.tables.opportunities.length + 1}`, created_at: new Date().toISOString(), ...row }
    fake.tables.opportunities.push(r)
    return { data: { id: r.id }, error: null }
  },
}))
const createProposal = jest.fn()
jest.mock('@/lib/proposals/create-proposal', () => ({ createProposal: (...a: unknown[]) => createProposal(...a) }))
let linkSeq = 0
const linkExpiries: string[] = []
const links: Array<{ id: string; proposal_id: string; created_by: string; url: string; live: boolean }> = []
jest.mock('@/lib/quotes/links', () => ({
  createQuoteLink: async (_a: unknown, _o: string, proposalId: string, createdBy: string, _d: number, _n: Date, opts: { keepToken?: boolean; expiresAt?: string }) => {
    expect(opts?.keepToken).toBe(true)
    linkExpiries.push(opts.expiresAt ?? '')
    for (const l of links) if (l.proposal_id === proposalId) l.live = false
    const l = { id: `l${++linkSeq}`, proposal_id: proposalId, created_by: createdBy, url: `https://crm.example.test/q/tok${linkSeq}`, live: true }
    links.push(l)
    return { id: l.id, url: l.url, expiresAt: '2027-05-01T00:00:00Z' }
  },
  reopenQuoteLink: async (_a: unknown, _o: string, proposalId: string, createdBy: string) => {
    const l = links.filter((x) => x.proposal_id === proposalId && x.created_by === createdBy && x.live).pop()
    return l ? { id: l.id, url: l.url, expiresAt: '2027-05-01T00:00:00Z' } : null
  },
}))

// eslint-disable-next-line import/first
import { assignUnassignedSoftWashVisits, loadSoftWashOpenDays, loadUnassignedSoftWashVisits, moveUpcomingSoftWashVisits, sellSoftWashAtPin, softWashBookedCounts } from '@/lib/soft-wash-db'
// eslint-disable-next-line import/first
import { readSoftWashSaleInput, readSoftWashSettings, softWashOpenDays, softWashReady } from '@/lib/soft-wash'
// eslint-disable-next-line import/first
import { isFieldRoleLike } from '@/lib/permissions'

const NOW = new Date('2027-03-22T15:00:00Z') // Monday in the company zone
const softWash = { templateId: TEMPLATE, subId: SUB, weekdays: [2, 4], maxPerDay: 2, priceCents: 30000 }
const ON = { softWash: true, canvassing: true, servicePlans: true, quoteApproval: false }
const canvasser = { id: 'rep-1', org_id: ORG_A, role: 'canvasser' }

function seed(opts: { settings?: Record<string, unknown>; visits?: Array<Record<string, unknown>> } = {}) {
  features = { [ORG_A]: ON, [ORG_B]: ON }
  links.length = 0
  linkSeq = 0
  linkExpiries.length = 0
  fake = createFakeDb({
    orgs: [{ id: ORG_A, settings: opts.settings ?? { softWash } }, { id: ORG_B, settings: { softWash } }],
    leads: [
      { id: PIN_A, org_id: ORG_A, homeowner_name: null, phone: null, email: null, address_text: '12 Maple Ct, Concord', lat: 35.4, lng: -80.6, customer_id: null },
      { id: PIN_B, org_id: ORG_B, homeowner_name: 'Other Co', phone: null, email: null, address_text: '9 Elm', lat: 35.1, lng: -80.1, customer_id: null },
    ],
    opportunities: [],
    proposals: [],
    proposal_line_items: [],
    work_orders: opts.visits ?? [],
    activities: [],
  })
  createProposal.mockReset()
  createProposal.mockImplementation(async (_c: unknown, caller: { orgId: string; userId: string }, input: { proposal: Record<string, unknown>; lineItems: Array<Record<string, unknown>>; sourceKey: string }) => {
    if (fake.tables.proposals.some((p) => p.org_id === caller.orgId && p.estimate_source_key === input.sourceKey)) return { ok: false, status: 409, error: 'duplicate_source_key' }
    const p = { id: `prop-${fake.tables.proposals.length + 1}`, org_id: caller.orgId, proposal_number: `P-${fake.tables.proposals.length + 1}`, status: 'draft', created_by: caller.userId, created_at: NOW.toISOString(), estimate_source_key: input.sourceKey, opportunity_id: input.proposal.opportunity_id }
    fake.tables.proposals.push(p)
    for (const l of input.lineItems) fake.tables.proposal_line_items.push({ ...l, org_id: caller.orgId, proposal_id: p.id })
    return { ok: true, proposal: p }
  })
}

const body = (over: Record<string, unknown> = {}) => ({ leadId: PIN_A, name: 'Pat Doe', phone: '704-555-0100', email: 'Pat@Example.com', date: '2027-03-23', requestKey: 'key-abcdef12', ...over })
async function sell(actor: Record<string, unknown>, over: Record<string, unknown> = {}) {
  const input = readSoftWashSaleInput(body(over))
  if ('error' in input) return { ok: false as const, status: 400, error: input.error }
  return sellSoftWashAtPin(fake.client, actor as never, input, NOW)
}

describe('door soft wash sale', () => {
  beforeEach(() => seed())

  it('a canvasser sells from the pin: one deal (rep = closer), one quote on the soft wash template at $300, a kept link, an audit row with no price', async () => {
    expect(isFieldRoleLike({ role: 'canvasser' })).toBe(true) // a field role, and still allowed to sell this
    const r = await sell(canvasser)
    expect(r).toMatchObject({ ok: true, date: '2027-03-23', priceCents: 30000, reused: false })
    expect(fake.tables.opportunities).toHaveLength(1)
    expect(fake.tables.opportunities[0]).toMatchObject({ org_id: ORG_A, lead_id: PIN_A, customer_id: 'cust-1', owner_user_id: 'rep-1', setter_user_id: null, status: 'open' })
    expect(createProposal).toHaveBeenCalledTimes(1)
    const [, caller, input] = createProposal.mock.calls[0]
    expect(caller).toMatchObject({ orgId: ORG_A, userId: 'rep-1' })
    expect(input).toMatchObject({ softWashTemplateId: TEMPLATE, sourceKey: 'softwash:key-abcdef12', proposal: { customer_name: 'Pat Doe', customer_email: 'pat@example.com', customer_address: '12 Maple Ct, Concord' } })
    expect(input.lineItems).toEqual([expect.objectContaining({ service_plan_template_id: TEMPLATE, plan_start_date: '2027-03-23', plan_weekday: 2, unit_price: 300 })])
    expect(fake.tables.proposals[0]).toMatchObject({ status: 'sent', terms_conditions: readSoftWashSettings({ softWash }).terms })
    const audit = fake.tables.activities[0]
    expect(audit).toMatchObject({ org_id: ORG_A, opportunity_id: 'opp-1', user_id: 'rep-1' })
    expect(String(audit.body)).not.toMatch(/\$/)
    // The customer typed at the door goes through the canvass deal's customer rule.
    expect(customerIdForLead).toHaveBeenCalledWith(fake.client, ORG_A, expect.objectContaining({ id: PIN_A, homeowner_name: 'Pat Doe', email: 'pat@example.com' }))
  })

  it('"Ask customers to save a card when they sign": off = the agreement word for word as set; on = one more way to pay', async () => {
    await sell(canvasser)
    const off = String(fake.tables.proposals[0].terms_conditions)
    expect(off).toBe(readSoftWashSettings({ softWash }).terms)
    expect(off).not.toMatch(/saved/)
    seed()
    cardAtSigning = true
    await sell(canvasser)
    cardAtSigning = false
    expect(fake.tables.proposals[0].terms_conditions).toBe(off.replace('by card or bank', 'by card or bank, or charge the card you saved for it, once, after the work is done'))
  })

  it('double tap / retry with the same key: the same quote and the SAME link (never a second sale, never a new link)', async () => {
    const a = await sell(canvasser)
    const b = await sell(canvasser)
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(b.reused).toBe(true)
    expect(b.url).toBe(a.url)
    expect(fake.tables.proposals).toHaveLength(1)
    expect(fake.tables.opportunities).toHaveLength(1)
    expect(links.filter((l) => l.live)).toHaveLength(1)
  })

  it('the quote and its link end when the 24-hour hold ends', async () => {
    await sell(canvasser)
    expect(fake.tables.proposals[0].expires_at).toBe('2027-03-23T15:00:00.000Z')
    expect(linkExpiries).toEqual(['2027-03-23T15:00:00.000Z'])
  })

  it('a retry whose first request died before its link: 503 "try again" while it may still be running, a link only once it is surely gone', async () => {
    fake.tables.proposals.push({ id: 'prop-x', org_id: ORG_A, proposal_number: 'P-x', status: 'draft', created_by: 'rep-1', created_at: new Date(NOW.getTime() - 5_000).toISOString(), estimate_source_key: 'softwash:key-abcdef12' })
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 503 })
    expect(links).toHaveLength(0)
    fake.tables.proposals[0].created_at = new Date(NOW.getTime() - 120_000).toISOString()
    expect(await sell(canvasser)).toMatchObject({ ok: true, reused: true })
    expect(links).toHaveLength(1)
    // ...and never once the hold has ended.
    links.length = 0
    fake.tables.proposals[0].created_at = new Date(NOW.getTime() - 25 * 3_600_000).toISOString()
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 409 })
    expect(links).toHaveLength(0)
  }, 20_000)

  it('two taps at the same instant: the loser of the key race answers with the winner’s link', async () => {
    const both = await Promise.all([sell(canvasser), sell(canvasser)])
    expect(both.every((r) => r.ok)).toBe(true)
    expect(fake.tables.proposals).toHaveLength(1)
    const urls = new Set(both.map((r) => (r.ok ? r.url : '')))
    expect(urls.size).toBe(1)
    expect(links.filter((l) => l.live)).toHaveLength(1)
  })

  it('a custom price under $300 is refused before anything is written; a bigger one is used', async () => {
    expect(await sell(canvasser, { priceCents: 29999 })).toMatchObject({ ok: false, status: 400 })
    expect(fake.writes).toHaveLength(0)
    const r = await sell(canvasser, { priceCents: 45000, requestKey: 'key-big00001' })
    expect(r).toMatchObject({ ok: true, priceCents: 45000 })
    expect(createProposal.mock.calls[0][2].lineItems[0].unit_price).toBe(450)
  })

  it('switch off (or service plans off): refused, nothing written', async () => {
    features[ORG_A] = { ...ON, softWash: false }
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 404 })
    features[ORG_A] = { ...ON, canvassing: false }
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 404 })
    expect(fake.writes).toHaveLength(0)
  })

  it('not set up (no plan type): a plain "ask the office", nothing written', async () => {
    seed({ settings: { softWash: { ...softWash, templateId: null } } })
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 409 })
    expect(fake.writes).toHaveLength(0)
  })

  it('a plan type with NO sub is ready (owner 2026-12-20): the sale goes through', async () => {
    expect(softWashReady(readSoftWashSettings({ softWash: { ...softWash, subId: null } }))).toBe(true)
    expect(softWashReady(readSoftWashSettings({ softWash: { ...softWash, templateId: null } }))).toBe(false)
    seed({ settings: { softWash: { ...softWash, subId: null } } })
    expect(await sell(canvasser)).toMatchObject({ ok: true, date: '2027-03-23' })
  })

  it('no sub: the day limit counts every live soft wash visit that day (assigned or not), never other visits', async () => {
    const noSub = { ...softWash, subId: null }
    seed({
      settings: { softWash: noSub },
      visits: [
        { id: 'v1', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: null, scheduled_date: '2027-03-23', status: 'scheduled' },
        { id: 'v2', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw2', assigned_sub_id: SUB, scheduled_date: '2027-03-23', status: 'scheduled' },
        { id: 'v3', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw3', assigned_sub_id: null, scheduled_date: '2027-03-25', status: 'cancelled' },
        { id: 'v4', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-mow', assigned_sub_id: null, scheduled_date: '2027-03-25', status: 'scheduled' },
        { id: 'v5', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: null, assigned_sub_id: SUB, scheduled_date: '2027-03-25', status: 'scheduled' },
      ],
    })
    const old = new Date(NOW.getTime() - 20 * 86_400_000).toISOString()
    for (const n of [1, 2, 3]) {
      fake.tables.proposals.push({ id: `sold-${n}`, org_id: ORG_A, status: 'accepted', created_at: old, estimate_source_key: `softwash:sold-${n}` })
      fake.tables.proposal_line_items.push({ id: `sold-line-${n}`, org_id: ORG_A, proposal_id: `sold-${n}`, service_plan_template_id: TEMPLATE, plan_start_date: '2027-03-10' })
    }
    fake.tables.proposals.push({ id: 'mow-q', org_id: ORG_A, status: 'accepted', created_at: old, estimate_source_key: null })
    fake.tables.proposal_line_items.push({ id: 'mow-line', org_id: ORG_A, proposal_id: 'mow-q', service_plan_template_id: TEMPLATE, plan_start_date: '2027-03-10' })
    fake.tables.service_plans = [
      { id: 'plan-sw1', org_id: ORG_A, quote_line_id: 'sold-line-1' },
      { id: 'plan-sw2', org_id: ORG_A, quote_line_id: 'sold-line-2' },
      { id: 'plan-sw3', org_id: ORG_A, quote_line_id: 'sold-line-3' },
      { id: 'plan-mow', org_id: ORG_A, quote_line_id: 'mow-line' },
    ]
    const s = readSoftWashSettings({ softWash: noSub })
    const counts = await softWashBookedCounts(fake.client, ORG_A, s, '2027-03-23', '2027-05-02', NOW)
    expect(counts.get('2027-03-23')).toBe(2) // unassigned + assigned soft wash visits
    expect(counts.get('2027-03-25') ?? 0).toBe(0) // cancelled soft wash, a mowing visit, a visit with no plan
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 409 }) // Tuesday full at 2
    expect((await sell(canvasser, { date: '2027-03-25', requestKey: 'key-thursday1' })).ok).toBe(true)
  })

  it('with a sub picked: the sub\u2019s visits PLUS soft wash visits still on no crew count; soft wash visits on another crew do not', async () => {
    seed({ visits: [
      { id: 'v1', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: null, scheduled_date: '2027-03-23', status: 'scheduled' },
      { id: 'v2', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw2', assigned_sub_id: 'other-crew', scheduled_date: '2027-03-23', status: 'scheduled' },
      { id: 'v3', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: null, assigned_sub_id: SUB, scheduled_date: '2027-03-23', status: 'scheduled' },
    ] })
    for (const n of [1, 2]) {
      fake.tables.proposals.push({ id: `sold-${n}`, org_id: ORG_A, status: 'accepted', created_at: NOW.toISOString(), estimate_source_key: `softwash:sold-${n}` })
      fake.tables.proposal_line_items.push({ id: `sold-line-${n}`, org_id: ORG_A, proposal_id: `sold-${n}`, service_plan_template_id: TEMPLATE, plan_start_date: '2027-03-01' })
    }
    fake.tables.service_plans = [{ id: 'plan-sw1', org_id: ORG_A, quote_line_id: 'sold-line-1' }, { id: 'plan-sw2', org_id: ORG_A, quote_line_id: 'sold-line-2' }]
    const counts = await softWashBookedCounts(fake.client, ORG_A, readSoftWashSettings({ softWash }), '2027-03-23', '2027-03-23', NOW)
    expect(counts.get('2027-03-23')).toBe(2) // the sub's own visit + the unassigned soft wash
  })

  it('sub changed A \u2192 B: A\u2019s upcoming washes count on B only once moved (kept on A they are A\u2019s work, not B\u2019s load)', async () => {
    const OLD = '55555555-5555-4555-8555-555555555555'
    seed({ settings: { softWash: { ...softWash, subId: SUB } }, visits: [
      { id: 'a1', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: OLD, scheduled_date: '2027-03-25', status: 'scheduled' },
      { id: 'a2', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: OLD, scheduled_date: '2027-03-25', status: 'completed' },
      { id: 'mow', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-mow', assigned_sub_id: OLD, scheduled_date: '2027-03-25', status: 'scheduled' },
    ] })
    fake.tables.proposals.push({ id: 'sold-1', org_id: ORG_A, status: 'accepted', created_at: NOW.toISOString(), estimate_source_key: 'softwash:sold-1' })
    fake.tables.proposal_line_items.push({ id: 'sold-line-1', org_id: ORG_A, proposal_id: 'sold-1', service_plan_template_id: TEMPLATE, plan_start_date: '2027-03-25' })
    fake.tables.service_plans = [{ id: 'plan-sw1', org_id: ORG_A, quote_line_id: 'sold-line-1' }, { id: 'plan-mow', org_id: ORG_A, quote_line_id: null }]
    fake.tables.ai_audit_log = []
    const load = async () => (await softWashBookedCounts(fake.client, ORG_A, readSoftWashSettings({ softWash: { ...softWash, subId: SUB } }), '2027-03-25', '2027-03-25', NOW)).get('2027-03-25') ?? 0
    expect(await load()).toBe(0) // kept on A
    expect(await moveUpcomingSoftWashVisits(fake.client, ORG_A, SUB, 'owner-1', OLD, NOW)).toBe(1)
    const crewOf = (id: string) => fake.tables.work_orders.find((w) => w.id === id)!.assigned_sub_id
    expect([crewOf('a1'), crewOf('a2'), crewOf('mow')]).toEqual([SUB, OLD, OLD]) // only the upcoming scheduled soft wash moves
    expect(await load()).toBe(1) // moved: now B's load
    expect(await moveUpcomingSoftWashVisits(fake.client, ORG_A, SUB, 'owner-1', SUB, NOW)).toBe(0) // same sub = no-op
  })

  it('picking a sub hands it every UPCOMING soft wash visit still on no crew (one write + audit); assigned, past, cancelled and other visits stay', async () => {
    seed({ settings: { softWash: { ...softWash, subId: null } }, visits: [
      { id: 'up1', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: null, scheduled_date: '2027-03-25', status: 'scheduled' },
      { id: 'up2', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: 'other-crew', scheduled_date: '2027-03-25', status: 'scheduled' },
      { id: 'past', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: null, scheduled_date: '2027-03-20', status: 'scheduled' },
      { id: 'gone', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-sw1', assigned_sub_id: null, scheduled_date: '2027-03-26', status: 'cancelled' },
      { id: 'mow', org_id: ORG_A, work_order_type: 'service_visit', service_plan_id: 'plan-mow', assigned_sub_id: null, scheduled_date: '2027-03-25', status: 'scheduled' },
    ] })
    fake.tables.proposals.push({ id: 'sold-1', org_id: ORG_A, status: 'accepted', created_at: NOW.toISOString(), estimate_source_key: 'softwash:sold-1' })
    fake.tables.proposal_line_items.push({ id: 'sold-line-1', org_id: ORG_A, proposal_id: 'sold-1', service_plan_template_id: TEMPLATE, plan_start_date: '2027-03-25' })
    fake.tables.service_plans = [{ id: 'plan-sw1', org_id: ORG_A, quote_line_id: 'sold-line-1' }, { id: 'plan-mow', org_id: ORG_A, quote_line_id: null }]
    fake.tables.ai_audit_log = []
    expect((await loadUnassignedSoftWashVisits(fake.client, ORG_A, NOW)).map((v) => v.id)).toEqual(['up1'])
    expect(await assignUnassignedSoftWashVisits(fake.client, ORG_A, SUB, 'owner-1', NOW)).toBe(1)
    const crewOf = (id: string) => fake.tables.work_orders.find((w) => w.id === id)!.assigned_sub_id
    expect([crewOf('up1'), crewOf('up2'), crewOf('past'), crewOf('gone'), crewOf('mow')]).toEqual([SUB, 'other-crew', null, null, null])
    expect(fake.tables.ai_audit_log).toEqual([expect.objectContaining({ tool: 'soft_wash.assign_to_sub', record_ids: ['up1'] })])
    expect(await assignUnassignedSoftWashVisits(fake.client, ORG_A, SUB, 'owner-1', NOW)).toBe(0) // a second save moves nothing
  })

  it('crew (field tech) cannot sell', async () => {
    expect(await sell({ ...canvasser, role: 'field_tech' })).toMatchObject({ ok: false, status: 403 })
    expect(fake.writes).toHaveLength(0)
  })

  it('company B cannot use company A’s pin (same answer as not found), nor A’s request key', async () => {
    expect(await sell({ id: 'rep-b', org_id: ORG_B, role: 'canvasser' })).toMatchObject({ ok: false, status: 404 })
    expect(fake.writes).toHaveLength(0)
    // A sale in A, then B replays A's key on its own pin: B's own company has no such quote, and B's template does not exist → refused.
    await sell(canvasser)
    const r = await sell({ id: 'rep-b', org_id: ORG_B, role: 'canvasser' }, { leadId: PIN_B })
    expect(r).toMatchObject({ ok: false })
    expect(fake.tables.proposals.filter((p) => p.org_id === ORG_B)).toHaveLength(0)
  })

  it('another rep replaying the same key gets "not found", never the first rep’s link', async () => {
    await sell(canvasser)
    expect(await sell({ id: 'rep-2', org_id: ORG_A, role: 'canvasser' })).toMatchObject({ ok: false, status: 404 })
  })

  it('a day that is not a wash day, today, past the window or full is refused', async () => {
    expect(await sell(canvasser, { date: '2027-03-24' })).toMatchObject({ ok: false, status: 409 }) // Wednesday: not a wash day
    expect(await sell(canvasser, { date: '2027-03-22' })).toMatchObject({ ok: false, status: 409 }) // today
    expect(await sell(canvasser, { date: '2027-05-04' })).toMatchObject({ ok: false, status: 409 }) // past the 42-day window
    seed({ visits: [
      { id: 'v1', org_id: ORG_A, work_order_type: 'service_visit', assigned_sub_id: SUB, scheduled_date: '2027-03-23', status: 'scheduled' },
      { id: 'v2', org_id: ORG_A, work_order_type: 'service_visit', assigned_sub_id: SUB, scheduled_date: '2027-03-23', status: 'completed' },
    ] })
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 409 })
    expect(fake.writes).toHaveLength(0)
  })

  it('open days: the sub’s work days with room, counting booked visits and soft wash quotes still waiting to be signed', async () => {
    seed({ visits: [
      { id: 'v1', org_id: ORG_A, work_order_type: 'service_visit', assigned_sub_id: SUB, scheduled_date: '2027-03-25', status: 'scheduled' },
      { id: 'v2', org_id: ORG_A, work_order_type: 'service_visit', assigned_sub_id: SUB, scheduled_date: '2027-03-25', status: 'cancelled' },
      { id: 'v3', org_id: ORG_B, work_order_type: 'service_visit', assigned_sub_id: SUB, scheduled_date: '2027-03-25', status: 'scheduled' },
    ] })
    await sell(canvasser, { date: '2027-03-25' }) // a held quote on Thursday: 1 visit + 1 hold = full at 2
    const s = readSoftWashSettings({ softWash })
    const counts = await softWashBookedCounts(fake.client, ORG_A, s, '2027-03-23', '2027-05-02', NOW)
    expect(counts.get('2027-03-25')).toBe(2)
    const days = softWashOpenDays('2027-03-22', s, counts)
    expect(days[0]).toBe('2027-03-23')
    expect(days).not.toContain('2027-03-25')
    expect(days.every((d) => [2, 4].includes(new Date(`${d}T12:00:00Z`).getUTCDay()))).toBe(true)
  })

  it('a pin with no address on the map cannot be sold from', async () => {
    fake.tables.leads[0].lat = null
    expect(await sell(canvasser)).toMatchObject({ ok: false, status: 409 })
  })
})

describe('open days across daylight saving (company zone)', () => {
  beforeEach(() => seed())
  const s = readSoftWashSettings({ softWash: { ...softWash, weekdays: [0, 1, 2, 3, 4, 5, 6], maxPerDay: 2 } })

  it('March: 11:30 pm the night before the clocks go forward is still that day; the days run on with none skipped or doubled', async () => {
    const { today, days } = await loadSoftWashOpenDays(fake.client, ORG_A, s, new Date('2027-03-14T04:30:00Z')) // Sat Mar 13, 11:30 pm EST
    expect(today).toBe('2027-03-13')
    expect(days[0]).toBe('2027-03-14')
    expect(days).toHaveLength(41)
    expect(days.slice(0, 3)).toEqual(['2027-03-14', '2027-03-15', '2027-03-16'])
    expect(new Set(days).size).toBe(days.length)
    const { today: after } = await loadSoftWashOpenDays(fake.client, ORG_A, s, new Date('2027-03-14T07:30:00Z')) // 3:30 am EDT
    expect(after).toBe('2027-03-14')
  })

  it('November: the repeated 1 am hour is still the same day; midnight local starts the next one', async () => {
    const { today, days } = await loadSoftWashOpenDays(fake.client, ORG_A, s, new Date('2027-11-07T06:30:00Z')) // 1:30 am EST (second pass)
    expect(today).toBe('2027-11-07')
    expect(days.slice(0, 2)).toEqual(['2027-11-08', '2027-11-09'])
    expect(new Set(days).size).toBe(41)
    const { today: before } = await loadSoftWashOpenDays(fake.client, ORG_A, s, new Date('2027-11-07T03:59:00Z')) // Nov 6, 11:59 pm EDT
    expect(before).toBe('2027-11-06')
  })
})

describe('sale input', () => {
  it('needs a name, an email (the pay link goes there), a day and a request key', () => {
    expect(readSoftWashSaleInput(body({ email: '' }))).toMatchObject({ error: expect.stringMatching(/email/) })
    expect(readSoftWashSaleInput(body({ name: ' ' }))).toMatchObject({ error: expect.any(String) })
    expect(readSoftWashSaleInput(body({ date: '2027-02-30' }))).toMatchObject({ error: expect.any(String) })
    expect(readSoftWashSaleInput(body({ requestKey: 'x' }))).toMatchObject({ error: expect.any(String) })
    expect(readSoftWashSaleInput(body({ priceCents: 300.5 }))).toMatchObject({ error: expect.any(String) })
  })
})
