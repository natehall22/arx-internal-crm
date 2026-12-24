/**
 * @jest-environment node
 *
 * Pipeline tabs (Nathan, 2026-12-02): Lead = no quote yet, Opportunity = a quote saved (presented or not, 2026-12-24), Customer = signed. VIEW ONLY.
 * Proves: the one rule, nothing dropped and nothing listed twice, the per-role scope the lists already apply, field roles unchanged.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import {
  OPEN_DEAL_STATUSES,
  canViewInboundList,
  dealIsQuoted,
  dealIsOpen,
  dealStage,
  leadShownInList,
  parseStage,
  partitionPipeline,
  usesPipelineTabs,
  type StageDeal,
} from '@/lib/pipeline-stage'
import { loadQuotedDealIds, loadViewerStageDeals, stageTabsFor, wonGoesToCustomers } from '@/lib/pipeline-stage-db'
import { dealInViewerScope, loadDealScope, pageNeedsDealScopeCheck } from '@/lib/deal-scope'

type R = Record<string, unknown>
/** JS mirror of public.deal_scope_ids (the SQL runs for real in supabase/tests/deal_scope_team.test.sql). */
function scopeRpc(args: Record<string, unknown>, t: Record<string, R[]>) {
  const users = (t.users ?? []).filter((u) => u.org_id === args.p_org)
  let ids = new Set<string>([String(args.p_user)])
  if (args.p_team) {
    for (let again = true; again; ) {
      again = false
      for (const u of users) if (u.manager_user_id && ids.has(String(u.manager_user_id)) && !ids.has(String(u.id))) { ids.add(String(u.id)); again = true }
    }
  }
  const want = args.p_ids as string[] | null
  return (t.opportunities ?? [])
    .filter((o) => o.org_id === args.p_org && (!want || want.includes(String(o.id))))
    .filter((o) => [o.owner_user_id, o.setter_user_id, o.assigned_user_id].some((x) => x && ids.has(String(x))) ||
      (t.leads ?? []).some((l) => l.id === o.lead_id && l.closer_user_id && ids.has(String(l.closer_user_id))) ||
      (t.scheduled_appointments ?? []).some((a) => a.opportunity_id === o.id && a.closer_user_id && ids.has(String(a.closer_user_id))))
    .map((o) => o.id)
}

const listedKeys = (items: Array<{ kind: string; id: string }>) => items.map((i) => `${i.kind}:${i.id}`)

describe('open deals: ONE list (forecast, Open pipeline, Deals by stage)', () => {
  it('open and moving to close (in_progress) are open; won and lost are not', () => {
    expect([...OPEN_DEAL_STATUSES]).toEqual(['open', 'in_progress'])
    expect(['open', 'in_progress', 'IN_PROGRESS', 'won', 'lost', null].map(dealIsOpen)).toEqual([true, true, true, false, false, false])
  })
  it('no reader restates the list by hand', () => {
    const fs = require('fs') as typeof import('fs')
    for (const f of ['lib/forecast-rows.ts', 'lib/dashboard-role-loaders.ts']) {
      const src = fs.readFileSync(require('path').join(process.cwd(), f), 'utf8')
      expect(src).not.toMatch(/status\)?\s*===\s*'open'|'open',\s*'in_progress'/)
    }
  })
})

describe('stage rule', () => {
  it('won is a customer (in no pipeline tab); a sent quote is an opportunity (lost included); no quote is a lead', () => {
    expect(dealStage({ status: 'won' }, false, true)).toBe('won')
    expect(dealStage({ status: 'won' }, true, true)).toBe('won')
    expect(dealStage({ status: 'open' }, true, true)).toBe('opportunity')
    expect(dealStage({ status: 'in_progress' }, true, true)).toBe('opportunity')
    expect(dealStage({ status: 'lost' }, true, true)).toBe('opportunity')
    expect(dealStage({ status: 'lost' }, false, true)).toBe('lead')
    expect(dealStage({ status: 'open' }, false, true)).toBe('lead')
    expect(dealStage({ status: null }, false, true)).toBe('lead')
  })
  it('any saved quote counts, a draft too; declined-only does not; a lost deal keeps the rule it was filed under', () => {
    for (const q of ['draft', 'sent', 'viewed', 'accepted', 'expired']) for (const d of ['open', 'in_progress', null]) expect([q, d, dealIsQuoted(d, [q])]).toEqual([q, d, true])
    expect(dealIsQuoted('open', [])).toBe(false)
    expect(dealIsQuoted('open', ['declined', 'declined'])).toBe(false)
    expect(dealIsQuoted('open', ['declined', 'draft'])).toBe(true)
    expect(dealIsQuoted('lost', ['draft'])).toBe(false)
    expect(dealIsQuoted('lost', ['declined'])).toBe(true)
  })
  it('parses stage values', () => {
    expect(parseStage('lead')).toBe('lead')
    expect(parseStage('OPPORTUNITY')).toBe('opportunity')
    expect(parseStage('customer')).toBeNull() // the old Customers tab is gone
    expect(parseStage('won')).toBeNull()
    expect(parseStage(null)).toBeNull()
  })
})

describe('partition: nothing dropped, nothing duplicated', () => {
  // Deterministic pseudo-random so a failure reproduces.
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)

  it('every lead row and every deal that is not won is represented exactly once, across 300 random worlds', () => {
    for (let w = 0; w < 300; w++) {
      const leads = Array.from({ length: Math.floor(rnd() * 12) }, (_, i) => ({ id: `l${i}` }))
      const deals: StageDeal[] = Array.from({ length: Math.floor(rnd() * 14) }, (_, i) => ({
        id: `d${i}`,
        lead_id: rnd() < 0.2 ? null : `l${Math.floor(rnd() * 14)}`, // may point at a lead this viewer does not see
        status: ['open', 'in_progress', 'won', 'lost'][Math.floor(rnd() * 4)],
        quoted: rnd() < 0.4,
      }))
      const tabs = partitionPipeline(leads, deals, true)
      const all = [...tabs.lead, ...tabs.opportunity]
      // no item listed twice
      const keys = all.map((i) => `${i.kind}:${i.id}`)
      expect(new Set(keys).size).toBe(keys.length)
      // the opportunity tab holds only deals of that stage; a won deal is in neither tab (the Customers page has it)
      for (const i of tabs.opportunity) expect(i.kind === 'deal' && dealStage(deals.find((d) => d.id === i.id)!, deals.find((d) => d.id === i.id)!.quoted, true)).toBe('opportunity')
      for (const d of deals) if (d.status === 'won') expect(listedKeys(all)).not.toContain(`deal:${d.id}`)
      // nothing dropped: every deal that is not won has its own row, or its lead row is listed in the Leads tab
      const listedLeads = new Set(tabs.lead.filter((i) => i.kind === 'lead').map((i) => i.id))
      const listedDeals = new Set(all.filter((i) => i.kind === 'deal').map((i) => i.id))
      for (const d of deals.filter((x) => x.status !== 'won')) {
        const own = listedDeals.has(d.id)
        const viaLead = d.lead_id !== null && listedLeads.has(d.lead_id) && dealStage(d, d.quoted, true) === 'lead'
        expect(own || viaLead).toBe(true)
        expect(own && viaLead).toBe(false) // a deal is never both its own row and its lead's row
      }
      // every lead row is listed, or all of its deals moved on (so it is represented by them)
      for (const l of leads) {
        if (listedLeads.has(l.id)) continue
        const its = deals.filter((d) => d.lead_id === l.id)
        expect(its.length).toBeGreaterThan(0)
        for (const d of its) expect(d.status === 'won' || (listedDeals.has(d.id) && dealStage(d, d.quoted, true) !== 'lead')).toBe(true)
      }
    }
  })

  it("matches today's union: today lists every lead row and every deal; the tabs list the same records once", () => {
    const leads = [{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }, { id: 'l4' }]
    const deals: StageDeal[] = [
      { id: 'd1', lead_id: 'l1', status: 'open', quoted: false }, // lead stage: l1 row stands for it
      { id: 'd2', lead_id: 'l2', status: 'open', quoted: true }, // opportunity: l2 row leaves, d2 shows
      { id: 'd3', lead_id: 'l3', status: 'won', quoted: true }, // customer
      { id: 'd4', lead_id: null, status: 'open', quoted: false }, // no lead: its own row in Leads
      { id: 'd5', lead_id: 'someone-elses-lead', status: 'open', quoted: false }, // closer's deal on a setter's lead
      { id: 'd6', lead_id: 'l4', status: 'lost', quoted: false }, // lost, no quote: a lead
    ]
    const t = partitionPipeline(leads, deals, true)
    expect(t.lead.map((i) => `${i.kind}:${i.id}`).sort()).toEqual(['deal:d4', 'deal:d5', 'lead:l1', 'lead:l4'])
    expect(t.opportunity.map((i) => i.id)).toEqual(['d2'])
    // d3 is won: a customer, in no pipeline tab (its lead row l3 is gone from Leads too)
    expect([...t.lead, ...t.opportunity].map((i) => i.id)).not.toContain('d3')
    expect(t.lead.map((i) => i.id)).not.toContain('l3')
  })

  it('a lead with one quoted deal and one unquoted deal keeps its row (the unquoted deal still has a home)', () => {
    const t = partitionPipeline([{ id: 'l1' }], [
      { id: 'a', lead_id: 'l1', status: 'open', quoted: true },
      { id: 'b', lead_id: 'l1', status: 'open', quoted: false },
    ], true)
    expect(t.lead.map((i) => i.id)).toEqual(['l1'])
    expect(t.opportunity.map((i) => i.id)).toEqual(['a'])
  })

  it("a viewer with no deals sees every lead row, as today", () => {
    const t = partitionPipeline([{ id: 'l1' }, { id: 'l2' }], [], true)
    expect(t.lead).toHaveLength(2)
    expect(t.opportunity).toHaveLength(0)
  })
})

describe('won deals: Customers page only for whole-company scope that can open it', () => {
  const customersAccess = { fullAccess: false, permissionNames: ['customers:view'] }
  it('a sales rep keeps won deals in Opportunities (their Customers page lists only owned projects)', () => {
    expect(wonGoesToCustomers({ role: 'sales_rep' }, customersAccess)).toBe(false)
    expect(wonGoesToCustomers({ role: 'closer' }, { fullAccess: false, permissionNames: [] })).toBe(false)
  })
  it('a manager (team scope) keeps them, with or without customers access', () => {
    expect(wonGoesToCustomers({ role: 'sales_manager' }, customersAccess)).toBe(false)
    expect(wonGoesToCustomers({ role: 'sales_manager' }, { fullAccess: false, permissionNames: [] })).toBe(false)
  })
  it('a whole-company viewer who can open Customers (admin, owner) sends them to Customers', () => {
    expect(wonGoesToCustomers({ role: 'admin' }, { fullAccess: true, permissionNames: [] })).toBe(true)
    expect(wonGoesToCustomers({ role: 'operations' }, customersAccess)).toBe(true)
    expect(wonGoesToCustomers({ role: 'owner', is_super_admin: true }, { fullAccess: true, permissionNames: new Set() })).toBe(true)
    // a rep-like role is never sent there, even as super admin: its Customers page lists only owned projects
    expect(wonGoesToCustomers({ role: 'sales_rep', is_super_admin: true }, { fullAccess: true, permissionNames: new Set() })).toBe(false)
  })
  it('a whole-company viewer WITHOUT customers access keeps them in Opportunities', () => {
    expect(wonGoesToCustomers({ role: 'operations' }, { fullAccess: false, permissionNames: ['opportunities:view'] })).toBe(false)
  })
  it('when won deals stay, a won deal is an opportunity (its lead row leaves Leads, the deal has a home)', () => {
    expect(dealStage({ status: 'won' }, false, false)).toBe('opportunity')
    const t = partitionPipeline([{ id: 'l1' }], [{ id: 'd1', lead_id: 'l1', status: 'won', quoted: false }], false)
    expect(t.opportunity.map((i) => i.id)).toEqual(['d1'])
    expect(t.lead).toHaveLength(0)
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
        { id: 'p3', org_id: OTHER, opportunity_id: 'd-set-by-me', status: 'sent' },
      ],
    }, { rpc: { deal_scope_ids: scopeRpc } }).client
  const ids = (deals: StageDeal[]) => deals.map((d) => d.id).sort()

  it('a rep sees only the deals they own or set; the quote flag follows this company\'s quotes', async () => {
    const deals = await loadViewerStageDeals(world(), { id: 'rep1', org_id: ORG, role: 'sales_rep' })
    expect(ids(deals)).toEqual(['d-mine', 'd-set-by-me'])
    expect(deals.find((d) => d.id === 'd-mine')!.quoted).toBe(true)
  })
  it('an owner / admin / operations / super admin sees the whole company, never another company', async () => {
    for (const role of ['admin', 'owner', 'operations']) {
      const deals = await loadViewerStageDeals(world(), { id: 'boss', org_id: ORG, role })
      expect(ids(deals)).toEqual(['d-mine', 'd-set-by-me', 'd-theirs'])
      expect(deals.find((d) => d.id === 'd-theirs')!.quoted).toBe(true) // a draft counts
      expect(deals.find((d) => d.id === 'd-set-by-me')!.quoted).toBe(false) // another company's quote on this id never counts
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
    }, { rpc: { deal_scope_ids: scopeRpc } }).client
    const deals = await loadViewerStageDeals(db, { id: 'u', org_id: ORG, role: 'sales_manager', category_limit: ['residential'] })
    expect(ids(deals)).toEqual(['d1'])
  })
  it('loadQuotedDealIds: a draft moves an open deal, a deleted or declined-only quote does not, lost deals stay put', async () => {
    const st = ['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired']
    const db = createFakeDb({
      proposals: [...st.map((s, i) => ({ id: `p${i}`, org_id: ORG, opportunity_id: `d${i}`, status: s })), { id: 'pl', org_id: ORG, opportunity_id: 'lost-draft', status: 'draft' }, { id: 'pm', org_id: ORG, opportunity_id: 'lost-declined', status: 'declined' }],
    }).client
    const deals = [...st.map((_, i) => ({ id: `d${i}`, status: 'open' })), { id: 'none', status: 'open' }, { id: 'lost-draft', status: 'lost' }, { id: 'lost-declined', status: 'lost' }]
    expect(Array.from(await loadQuotedDealIds(db, ORG, deals)).sort()).toEqual(['d0', 'd1', 'd2', 'd3', 'd5', 'lost-declined'])
  })
  it('a failed read throws (callers then show every record)', async () => {
    const boom = { from: () => { const c: any = { select: () => c, eq: () => c, in: () => c, order: () => c, range: () => Promise.resolve({ data: null, error: { message: 'down' } }) }; return c } } as never
    await expect(loadQuotedDealIds(boom, ORG, [{ id: 'd1' }])).rejects.toThrow('down')
  })
})

describe('one deal scope for both lists and the detail routes (lib/deal-scope.ts)', () => {
  const ORG = 'aaaaaaaa-0000-4000-8000-000000000001'
  const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002'
  const seed = {
    users: [
      { id: 'boss', org_id: ORG, manager_user_id: null, active: true },
      { id: 'mid', org_id: ORG, manager_user_id: 'boss', active: true },
      { id: 'rep', org_id: ORG, manager_user_id: 'mid', active: true },
      { id: 'ex', org_id: ORG, manager_user_id: 'rep', active: false },
      { id: 'x1', org_id: ORG, manager_user_id: 'x2', active: true },
      { id: 'x2', org_id: ORG, manager_user_id: 'x1', active: true },
      { id: 'stranger', org_id: ORG, manager_user_id: null, active: true },
      { id: 'foreign', org_id: OTHER, manager_user_id: 'boss', active: true },
    ],
    leads: [{ id: 'l-ex', org_id: ORG, closer_user_id: 'ex' }],
    scheduled_appointments: [{ id: 'a1', opportunity_id: 'd-appt', closer_user_id: 'rep' }],
    opportunities: [
      { id: 'd-rep', org_id: ORG, lead_id: null, owner_user_id: 'rep', setter_user_id: null, assigned_user_id: null, status: 'open' },
      { id: 'd-ex', org_id: ORG, lead_id: 'l-ex', owner_user_id: null, setter_user_id: null, assigned_user_id: null, status: 'open' },
      { id: 'd-appt', org_id: ORG, lead_id: null, owner_user_id: 'stranger', setter_user_id: null, assigned_user_id: null, status: 'open' },
      { id: 'd-assigned', org_id: ORG, lead_id: null, owner_user_id: null, setter_user_id: null, assigned_user_id: 'mid', status: 'open' },
      { id: 'd-stranger', org_id: ORG, lead_id: null, owner_user_id: 'stranger', setter_user_id: null, assigned_user_id: null, status: 'open' },
      { id: 'd-loop', org_id: ORG, lead_id: null, owner_user_id: 'x1', setter_user_id: null, assigned_user_id: null, status: 'open' },
      { id: 'd-foreign', org_id: OTHER, lead_id: null, owner_user_id: 'foreign', setter_user_id: null, assigned_user_id: null, status: 'open' },
    ],
    proposals: [],
  }
  const db = () => createFakeDb(seed, { rpc: { deal_scope_ids: scopeRpc } }).client
  const idsOf = (s: Awaited<ReturnType<typeof loadDealScope>>) => (s.kind === 'ids' ? Array.from(s.ids).sort() : s.kind)

  it('a rep sees deals they own, are assigned, or close (lead closer or appointment closer)', async () => {
    expect(idsOf(await loadDealScope(db(), { id: 'rep', org_id: ORG, role: 'sales_rep' }))).toEqual(['d-appt', 'd-rep'])
  })
  it('sales / regional / setter managers see themselves plus everyone under them, any depth, inactive kept, loop safe, other company out', async () => {
    for (const role of ['sales_manager', 'regional_manager', 'setter_manager']) {
      expect(idsOf(await loadDealScope(db(), { id: 'boss', org_id: ORG, role }))).toEqual(['d-appt', 'd-assigned', 'd-ex', 'd-rep'])
    }
    expect(idsOf(await loadDealScope(db(), { id: 'x1', org_id: ORG, role: 'sales_manager' }))).toEqual(['d-loop'])
  })
  it('owners, admins, operations and a super admin see everything (no list is built)', async () => {
    for (const role of ['admin', 'owner', 'operations']) expect(await loadDealScope(db(), { id: 'boss', org_id: ORG, role })).toEqual({ kind: 'all' })
    expect(await loadDealScope(db(), { id: 'rep', org_id: ORG, role: 'sales_rep', is_super_admin: true })).toEqual({ kind: 'all' })
  })
  it('the detail routes use the same rule', async () => {
    const v = { id: 'rep', org_id: ORG, role: 'sales_rep' }
    expect(await dealInViewerScope(db(), v, { id: 'd-appt' })).toBe(true)
    expect(await dealInViewerScope(db(), v, { id: 'd-stranger' })).toBe(false)
    expect(await dealInViewerScope(db(), { id: 'boss', org_id: ORG, role: 'sales_manager' }, { id: 'd-ex' })).toBe(true)
    expect(await dealInViewerScope(db(), { id: 'boss', org_id: ORG, role: 'sales_manager' }, { id: 'd-stranger' })).toBe(false)
    expect(await dealInViewerScope(db(), { id: 'boss', org_id: ORG, role: 'admin' }, { id: 'd-stranger' })).toBe(true)
  })
  it('migration not applied: managers keep everyone, reps keep the old owner / setter / lead-closer rule, with a logged warning', async () => {
    jest.resetModules()
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { loadDealScope: load, dealInViewerScope: inScope } = await import('@/lib/deal-scope')
    const missing = createFakeDb(seed, { rpc: { deal_scope_ids: () => { throw Object.assign(new Error('Could not find the function public.deal_scope_ids'), { code: 'PGRST202' }) } } }).client
    expect(await load(missing, { id: 'boss', org_id: ORG, role: 'sales_manager' })).toEqual({ kind: 'all' })
    const rep = await load(missing, { id: 'rep', org_id: ORG, role: 'sales_rep' })
    expect(rep.kind).toBe('legacy')
    expect(await inScope(missing, { id: 'rep', org_id: ORG, role: 'sales_rep' }, { id: 'd-rep', owner_user_id: 'rep' })).toBe(true)
    expect(await inScope(missing, { id: 'rep', org_id: ORG, role: 'sales_rep' }, { id: 'd-stranger', owner_user_id: 'stranger' })).toBe(false)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
  it('a real database error is never "see everything"', async () => {
    const broken = createFakeDb(seed, { rpc: { deal_scope_ids: () => { throw new Error('connection lost') } } }).client
    await expect(loadDealScope(broken, { id: 'rep', org_id: ORG, role: 'sales_rep' })).rejects.toThrow('connection lost')
  })
})

describe('stage tabs need both Leads and Opportunities (the menu rules) and a pipeline worker', () => {
  const eff = (names: string[], fullAccess = false) => ({ fullAccess, permissionNames: names })
  it('on only when the person can see both', () => {
    expect(stageTabsFor(eff([], true), 'admin', false)).toBe(true)
    expect(stageTabsFor(eff(['opportunities:view']), 'sales_rep', false)).toBe(false) // no leads permission: Opportunities keeps showing everything
    expect(stageTabsFor(eff(['leads:view']), 'sales_rep', false)).toBe(false)
    expect(stageTabsFor(eff([], true), 'setter', false)).toBe(false)
    expect(stageTabsFor(eff([], true), 'canvasser', false)).toBe(false)
    expect(stageTabsFor(eff([], true), 'sales_rep', true)).toBe(false)
  })
})

describe('the opportunity page inside a Customer File', () => {
  it('standalone: always checked; embedded: managers and whole-company roles ride on the file, closer-scoped reps are always checked', () => {
    expect(pageNeedsDealScopeCheck(false, { role: 'admin' })).toBe(true)
    expect(pageNeedsDealScopeCheck(true, { role: 'sales_manager' })).toBe(false)
    expect(pageNeedsDealScopeCheck(true, { role: 'admin' })).toBe(false)
    for (const role of ['rep', 'sales_rep', 'closer']) expect(pageNeedsDealScopeCheck(true, { role })).toBe(true)
    expect(pageNeedsDealScopeCheck(true, { role: 'sales_rep', is_super_admin: true })).toBe(false)
  })
  it('a rep with job-board access still gets only their own deals from the scope the page runs', async () => {
    const db = createFakeDb({ opportunities: [{ id: 'd1', org_id: 'o', owner_user_id: 'other', setter_user_id: null, assigned_user_id: null, lead_id: null }] }, { rpc: { deal_scope_ids: scopeRpc } }).client
    expect(await dealInViewerScope(db, { id: 'rep', org_id: 'o', role: 'sales_rep' }, { id: 'd1' })).toBe(false)
  })
})
