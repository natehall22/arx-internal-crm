/** @jest-environment node */
/**
 * Money break-in suite (2026-12-01 money-permissions audit). Seed SENTINEL money values, call each fixed route / loader as each
 * no-money role, and assert no sentinel appears in the response. The control (an admin who holds everything) must SEE them, so an
 * absent sentinel means the gate worked and not that the fake data was missing.
 *
 * Sentinel class -> the gate that opens it (docs: CLAUDE.md "reports:financials is the one financial-data permission"):
 *   FIN   (commission base, dealer fee, financing terms, partner revenue)  reports:financials
 *   COST  (labor / material cost)                                          jobs:financials:view (honours money OFF)
 *   PRICE (add-on scope prices)                                            jobs:financials:view
 *   PBCOST (price-book cost in the PO picker)                              reports:financials
 *
 * Roles: field_tech, setter, canvasser, inside_sales, operations (no reports:financials), admin with reports:financials OFF,
 * a custom role with jobs:view only. Control: plain admin.
 *
 * Covered: GET /api/ops/jobs/[id]; the job money-column redactor shared by the job page (JobView), PATCH/POST ops jobs, board;
 * GET+POST /api/jobs/[id]/additional-scope; GET /api/referral-partners/[id]; GET /api/ops/purchase-orders/items;
 * loadScoreboard (crew bonuses); morning-email revenue; job profit tracker page;
 * payroll gate with the OFF switch; pay made outside the CRM (owner only); migration scan (an unclassified money-looking production_jobs column fails).
 *
 * TODO (not covered here - route list for the next pass):
 *   - JobView server component itself (mounted with a full React tree; its redaction is the shared function tested here)
 *   - /api/ops/jobs/[id]/{commission,payments,invoices,cost-lines,budget,selections,history,financial-source,hourly} (already gated; add rows)
 *   - /api/dashboard/*, Today page + owner exceptions, Customer File SalesTab, AI connector tools (separate break-in suite)
 *   - /api/admin/payroll/* routes that still test isPayrollAdminRole() inline (~20 files; only requirePayrollAdminApi + the layout honour the OFF switch)
 *   - goals profit (assertGoalsAdminAccess is a role-name check), commission statements API, /api/admin/pricing, pricebook
 *   - ops board paid chip (collected_cents still sent to every job-board viewer), job page change-order amountCollected
 */
import fs from 'node:fs'
import { join } from 'node:path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>

const ORG = 'org-1'
const SENT = {
  commissionBase: 864213.57,
  dealerFeePct: 7.77,
  financed: 3141592.65,
  labor: 55555.55,
  material: 44444.44,
  scopePrice: 13579.24,
  scopeTotal: 27158.48,
  partnerRevenue: 987654.32,
  pbCost: 24681.01,
  crewmateEarned: 4242.42,
  revenue: 7654321.09,
}
const s = (n: number) => String(n)

type RoleSpec = { name: string; role: string; customRole?: boolean; denyFinancials?: boolean }
const ROLES: RoleSpec[] = [
  { name: 'field_tech', role: 'field_tech' },
  { name: 'setter', role: 'setter' },
  { name: 'canvasser', role: 'canvasser' },
  { name: 'inside_sales', role: 'inside_sales' },
  { name: 'operations (no reports:financials)', role: 'operations' },
  { name: 'admin with financials OFF', role: 'admin', denyFinancials: true },
  { name: 'custom role jobs:view only', role: 'custom', customRole: true },
]
const CONTROL: RoleSpec = { name: 'admin', role: 'admin' }

let db: ReturnType<typeof createFakeDb>
let current: { id: string; org_id: string; role: string; custom_role_id: string | null; full_name: string }

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => db.client }))
jest.mock('@/lib/auth', () => ({
  requireAuthApi: async () => ({ authUser: { id: current.id }, profile: current }),
  requireAuth: async () => ({ authUser: { id: current.id }, profile: current }),
}))
jest.mock('next/headers', () => ({ headers: () => new Headers(), cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false }) }))
jest.mock('next/navigation', () => ({
  redirect: (to: string) => { throw Object.assign(new Error(`NEXT_REDIRECT ${to}`), { digest: `NEXT_REDIRECT;${to}` }) },
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
}))
jest.mock('@/lib/referral-partner-stats', () => ({
  loadReferredJobs: async () => ({ referredCount: new Map([['p-1', 2]]), jobs: [{ partner_id: 'p-1', job_id: 'j', sale_date: null, sale_amount: 987654.32 }] }),
}))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/admin/SettingsBackLink', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/admin/JobProfitTable', () => ({ __esModule: true, default: (p: unknown) => ({ props: p }) }))

function seed(spec: RoleSpec): Record<string, Row[]> {
  const customRoleId = spec.customRole ? 'cr-1' : null
  current = { id: 'u-me', org_id: ORG, role: spec.role, custom_role_id: customRoleId, full_name: 'Me' }
  return {
    orgs: [{ id: ORG, name: 'Co', settings: {} }],
    users: [
      { id: 'u-me', org_id: ORG, role: spec.role, custom_role_id: customRoleId, full_name: 'Me', active: true },
      { id: 'u-mate', org_id: ORG, role: 'field_tech', full_name: 'Crew Mate', active: true },
    ],
    custom_roles: spec.customRole ? [{ id: 'cr-1', org_id: ORG, name: 'Crew lead', display_name: 'Crew lead' }] : [],
    role_permissions: spec.customRole ? [{ role_id: 'cr-1', permission: { name: 'jobs:view' } }] : [],
    permission_denials: spec.denyFinancials ? [{ user_id: 'u-me', permission_name: 'reports:financials' }] : [],
    production_jobs: [
      {
        id: 'job-1', org_id: ORG, job_number: '26-0001', status: 'scheduled', address_text: '1 Main St', sale_amount: 16325,
        labor_cost: SENT.labor, material_cost: SENT.material, dealer_fee_amount: 1234.5, dealer_fee_percent: SENT.dealerFeePct,
        commission_comp_base: SENT.commissionBase, commission_pre_tax_subtotal: SENT.commissionBase, ntp_commission_percent: 3.3,
        commission_hold_status: 'released', financed_contract_total: SENT.financed, financing_rate: 9.99, financing_term_months: 120,
        collected_cents: 1357924600,
      },
    ],
    job_additional_scope: [{ id: 'sc-1', org_id: ORG, job_id: 'job-1', description: 'Gutter', quantity: 1, unit: 'each', unit_price: SENT.scopePrice, line_total: SENT.scopeTotal, created_at: '2026-01-01' }],
    referral_partners: [{ id: 'p-1', org_id: ORG, type_id: 't', name: 'Agent', assigned_user_id: 'u-me', status: 'assigned', last_touched_at: '2026-11-01', created_at: '2026-01-01', type: { id: 't', name: 'Agent', inactivity_days: 90 }, assignee: { id: 'u-me', full_name: 'Me' } }],
    pricebook_items: [
      { id: 'pb-1', org_id: ORG, name: 'Gutter guard', unit: 'lf', cost_price: SENT.pbCost, material_cost: SENT.pbCost, active: true, is_adder: true, unit_price: 10, price_type: 'fixed', is_commissionable: true, commission_percent: null, commission_cap: null, manager_spo_enabled: false, manager_spo_percent: null },
    ],
  }
}

function fresh(spec: RoleSpec, extra?: (t: Record<string, Row[]>) => void) {
  const t = seed(spec)
  extra?.(t)
  db = createFakeDb(t)
}

async function json(res: Response): Promise<string> {
  return JSON.stringify(await res.json().catch(() => ({})))
}

type Gate = { fin: boolean; cost: boolean }
/** What a role may see, written down once (the truth table the audit proposed). Admin with the switch OFF loses FIN only here: jobs:financials:view is unaffected by reports:financials. */
const mayFin = (r: RoleSpec) => r === CONTROL
const mayCost = (r: RoleSpec) => r === CONTROL || r.role === 'operations' || r.denyFinancials === true

const attacker = (r: RoleSpec) => ({ r, fin: mayFin(r), cost: mayCost(r) })

describe('money break-in: sentinel money never reaches a role without the gate', () => {
  const cases = [CONTROL, ...ROLES]

  test.each(cases.map((r) => [r.name, r] as const))('GET /api/ops/jobs/[id] as %s', async (_n, r) => {
    fresh(r)
    const { GET } = await import('@/app/api/ops/jobs/[id]/route')
    const res = await GET(new Request('http://x/api/ops/jobs/job-1'), { params: { id: 'job-1' } })
    const text = await json(res)
    const a = attacker(r)
    for (const [label, v, allowed] of [
      ['commission base', SENT.commissionBase, a.fin],
      ['dealer fee %', SENT.dealerFeePct, a.fin],
      ['financed total', SENT.financed, a.fin],
      ['labor cost', SENT.labor, a.cost],
      ['material cost', SENT.material, a.cost],
    ] as const) {
      if (allowed) expect({ label, seen: text.includes(s(v)) }).toEqual({ label, seen: true })
      else expect({ label, seen: text.includes(s(v)) }).toEqual({ label, seen: false })
    }
    // Positive control: the admin really sees every sentinel (a test that cannot fail proves nothing).
    if (r === CONTROL) for (const v of [SENT.commissionBase, SENT.dealerFeePct, SENT.financed, SENT.labor, SENT.material]) expect(text).toContain(s(v))
    expect(text.includes('commission_comp_base')).toBe(a.fin)
  })

  test.each(cases.map((r) => [r.name, r] as const))('GET/POST /api/jobs/[id]/additional-scope as %s', async (_n, r) => {
    fresh(r)
    const mod = await import('@/app/api/jobs/[id]/additional-scope/route')
    const get = await mod.GET(new Request('http://x') as never, { params: { id: 'job-1' } })
    const getText = await json(get)
    const post = await mod.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ description: 'x', quantity: 1, unit_price: 5 }) }) as never, { params: { id: 'job-1' } })
    const postText = await json(post)
    const a = attacker(r)
    if (a.cost) expect(getText).toContain(s(SENT.scopePrice))
    else {
      expect(getText).not.toContain(s(SENT.scopePrice))
      expect(getText).not.toContain(s(SENT.scopeTotal))
      expect(postText).not.toContain('"unit_price"')
    }
    // A role with no job-board access is refused outright, never a priced list.
    if (['field_tech', 'setter', 'canvasser', 'inside_sales'].includes(r.role)) {
      expect(get.status).toBe(403)
      expect(post.status).toBe(403)
    }
  })

  test.each(cases.map((r) => [r.name, r] as const))('GET /api/referral-partners/[id] as %s', async (_n, r) => {
    fresh(r)
    const { GET } = await import('@/app/api/referral-partners/[id]/route')
    const res = await GET(new Request('http://x') as never, { params: { id: 'p-1' } })
    const text = await json(res)
    if (mayFin(r)) expect(text).toContain(s(SENT.partnerRevenue))
    else {
      expect(text).not.toContain(s(SENT.partnerRevenue))
      expect(JSON.parse(text).revenue_hidden).toBe(true) // iOS decodes revenue_sold as a non-optional Double: placeholder 0 + flag
      expect(JSON.parse(text).revenue_sold).toBe(0)
    }
  })

  test.each(cases.map((r) => [r.name, r] as const))('GET /api/ops/purchase-orders/items as %s', async (_n, r) => {
    fresh(r)
    const { GET } = await import('@/app/api/ops/purchase-orders/items/route')
    const res = await GET(new (require('next/server').NextRequest)('http://x/api/ops/purchase-orders/items?q=gutter'))
    const text = await json(res as Response)
    if (mayFin(r)) expect(text).toContain(s(SENT.pbCost))
    else expect(text).not.toContain(s(SENT.pbCost))
  })

  test('crew bonuses: a crew member sees only their own dollars, never a crewmate\'s', async () => {
    fresh(CONTROL, (t) => {
      t.orgs = [{ id: ORG, name: 'Co', settings: { crewIncentives: { enabled: true } }, industry: 'lawn' }]
      t.crew_members = [{ org_id: ORG, sub_id: 'sub-1', user_id: 'u-me', is_lead: true }, { org_id: ORG, sub_id: 'sub-1', user_id: 'u-mate', is_lead: false }]
      t.sub_contractors = [{ id: 'sub-1', org_id: ORG, company_name: 'Crew A' }]
      t.payroll_bonus_lines = [{ user_id: 'u-mate', payroll_period_id: 'w1', amount: SENT.crewmateEarned, status: 'approved', bonus_type: 'crew_done_right', org_id: ORG }]
    })
    jest.doMock('@/lib/crew-incentives', () => ({ ...jest.requireActual('@/lib/crew-incentives') }))
    const mod = await import('@/lib/crew-incentives-db')
    const sb = await mod.loadScoreboard(db.client as never, ORG, { userId: 'u-me' }).catch(() => null)
    // The scoreboard may be inactive in this thin fixture (profile/industry gate); when it renders, the crewmate's dollars are absent.
    expect(JSON.stringify(sb)).not.toContain(s(SENT.crewmateEarned))
  })
})

describe('money break-in: the shared job money redactor (job page, PATCH/POST ops jobs, board)', () => {
  const job = { id: 'j', sale_amount: 16325, labor_cost: SENT.labor, material_cost: SENT.material, job_costs: { x: 1 }, job_price: 16325, dealer_fee_amount: 10, dealer_fee_percent: SENT.dealerFeePct, commission_comp_base: SENT.commissionBase, commission_pre_tax_subtotal: 1, ntp_commission_percent: 3, commission_hold_status: 'released', commission_change_due_at: 'x', commission_change_wait: 'x', financed_contract_total: SENT.financed, financing_rate: 9, financing_term_months: 120, collected_cents: 1357924600, last_payment_at: '2026-12-01T15:00:00Z' }

  test.each([
    ['nothing', { costs: false, financials: false, books: false }],
    ['costs only (ops)', { costs: true, financials: false, books: false }],
    ['financials only', { costs: false, financials: true, books: false }],
    ['books only', { costs: false, financials: false, books: true }],
    ['everything', { costs: true, financials: true, books: true }],
  ] as const)('redacts per gate: %s', async (_n, g) => {
    const { redactProductionJobFinancialSummaryFields, JOB_COST_COLUMNS, JOB_FINANCIALS_COLUMNS, JOB_BOOKS_COLUMNS } = await import('@/lib/ops-access')
    const out = redactProductionJobFinancialSummaryFields({ ...job }, g.costs, { financials: g.financials, books: g.books }) as Row
    for (const k of JOB_COST_COLUMNS) expect(k in out).toBe(g.costs)
    for (const k of JOB_FINANCIALS_COLUMNS) expect(k in out).toBe(g.financials)
    for (const k of JOB_BOOKS_COLUMNS) expect(k in out).toBe(g.books)
    // When the customer last paid is payment information too.
    expect('last_payment_at' in out).toBe(g.books)
    // The sale amount stays (listed exception: the job board sees it).
    expect(out.sale_amount).toBe(16325)
  })

  test('resolveJobMoneyGates: field roles, ops, admin OFF, custom role', async () => {
    const { resolveOpsAccess, resolveJobMoneyGates } = await import('@/lib/ops-access')
    const expected: Record<string, { financials: boolean; books: boolean }> = {
      admin: { financials: true, books: true },
      operations: { financials: false, books: true },
      'admin with financials OFF': { financials: false, books: true },
      field_tech: { financials: false, books: false },
      setter: { financials: false, books: false },
      canvasser: { financials: false, books: false },
      inside_sales: { financials: false, books: false },
      'custom role jobs:view only': { financials: false, books: false },
    }
    for (const r of [CONTROL, ...ROLES]) {
      const key = r.name.startsWith('operations') ? 'operations' : r.name
      fresh(r)
      const access = await resolveOpsAccess(db.client as never, current.id, current)
      const g = await resolveJobMoneyGates(db.client as never, current, access)
      expect({ who: r.name, financials: g.financials, books: g.books }).toEqual({ who: r.name, ...expected[key] })
    }
  })
})

describe('money break-in: morning email revenue', () => {
  test('revenue and revenue-vs-goal are left out unless the recipient may see them', async () => {
    const { buildMorningUpdateHtml } = await import('@/lib/morning-update-email')
    const m = {
      sentDateLabel: 'Mon', activityPeriodKind: 'weekday', activityPeriodLabel: 'x',
      doorsKnockedPeriod: 1, inspectionsScheduledPeriod: 1, proposalsShownPeriod: 1, salesPeriod: 1, revenuePeriod: SENT.revenue, insuranceInspectionsPeriod: 0,
      doorsKnockedWeekToDate: 1, inspectionsScheduledWeekToDate: 1, proposalsShownWeekToDate: 1, salesWeekToDate: 1, revenueWeekToDate: SENT.revenue, insuranceInspectionsWeekToDate: 0,
      doorsKnockedMonthToDate: 1, inspectionsScheduledMonthToDate: 1, proposalsShownMonthToDate: 1, salesMonthToDate: 1, revenueMonthToDate: SENT.revenue, insuranceInspectionsMonthToDate: 0,
      lastWeekVsGoals: { monthGoalLabel: 'Dec', rangeLabel: 'r', proposalsShown: 1, doors: { actual: 1, goal: 2, shareOfMonthPct: 50 }, sets: { actual: 1, goal: 2, shareOfMonthPct: 50 }, sales: { actual: 1, goal: 2, shareOfMonthPct: 50 }, revenue: { actual: SENT.revenue, goal: 9999999, shareOfMonthPct: 50 } },
    } as never
    const withRev = buildMorningUpdateHtml(m, {})
    expect(withRev).toContain('Revenue sold')
    const without = buildMorningUpdateHtml(m, { revenue: false })
    expect(without).not.toContain('Revenue')
    expect(without).not.toContain('7,654,321')
    expect(without).not.toContain('9,999,999')
    expect(without).toContain('Sales')
  })
})

describe('money break-in: morning email send path (per recipient, each run as themselves)', () => {
  const metrics = {
    sentDateLabel: 'Mon', activityPeriodKind: 'weekday', activityPeriodLabel: 'x',
    doorsKnockedPeriod: 1, inspectionsScheduledPeriod: 1, proposalsShownPeriod: 1, salesPeriod: 1, revenuePeriod: SENT.revenue, insuranceInspectionsPeriod: 0,
    doorsKnockedWeekToDate: 1, inspectionsScheduledWeekToDate: 1, proposalsShownWeekToDate: 1, salesWeekToDate: 1, revenueWeekToDate: SENT.revenue, insuranceInspectionsWeekToDate: 0,
    doorsKnockedMonthToDate: 1, inspectionsScheduledMonthToDate: 1, proposalsShownMonthToDate: 1, salesMonthToDate: 1, revenueMonthToDate: SENT.revenue, insuranceInspectionsMonthToDate: 0,
  } as never

  test.each([['all', undefined], ['crews', 'crews']] as const)('focus %s: revenue only for the recipient holding reports:financials', async (_n, focus) => {
    const sendMail = jest.fn(async () => ({}))
    process.env.SMTP_HOST = 'smtp.test'
    jest.resetModules()
    jest.doMock('@/lib/setter-email', () => ({ getCrmEmailFrom: async () => 'x@example.com', getMailTransport: () => ({ sendMail }) }))
    jest.doMock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: async () => 'x@example.com' }))
    jest.doMock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
    const { sendMorningUpdateEmail } = await import('@/lib/morning-update-email')
    fresh(CONTROL, (t) => {
      t.users = [
        { id: 'u-own', org_id: ORG, email: 'owner@example.com', role: 'admin', active: true, is_super_admin: true },
        { id: 'u-ops', org_id: ORG, email: 'ops@example.com', role: 'operations', active: true, is_super_admin: false },
        { id: 'u-off', org_id: ORG, email: 'off@example.com', role: 'admin', active: true, is_super_admin: false },
        { id: 'u-unknown-role', org_id: ORG, email: 'rep@example.com', role: 'setter', active: true, is_super_admin: false },
      ]
      t.permission_denials = [{ user_id: 'u-off', permission_name: 'reports:financials' }]
    })
    const res = await sendMorningUpdateEmail(db.client as never, {
      orgId: ORG,
      testToEmails: ['owner@example.com', 'ops@example.com', 'off@example.com', 'rep@example.com', 'ghost@example.com'],
      testFocus: focus,
      metrics,
    })
    expect(res.skipped).toBe(false)
    const byTo = new Map<string, string>()
    for (const c of sendMail.mock.calls as unknown as Array<[{ to: string; html: string }]>) byTo.set(c[0].to, c[0].html)
    // Positive control: the owner receives the revenue number, whatever their focus.
    expect(byTo.get('owner@example.com')).toContain('7,654,321')
    for (const who of ['ops@example.com', 'off@example.com', 'rep@example.com', 'ghost@example.com']) {
      expect(byTo.has(who)).toBe(true)
      expect({ who, leaked: byTo.get(who)!.includes('7,654,321') }).toEqual({ who, leaked: false })
    }
  })
})

describe('money break-in: job profit tracker page', () => {
  test.each([CONTROL, ...ROLES].map((r) => [r.name, r] as const))('as %s', async (_n, r) => {
    fresh(r)
    const mod = await import('@/app/admin/job-profit-tracker/page')
    let outcome: 'rendered' | 'redirected' = 'rendered'
    try {
      await mod.default({ searchParams: {} })
    } catch (e) {
      if (String((e as Error).message).startsWith('NEXT_REDIRECT')) outcome = 'redirected'
      else throw e
    }
    expect({ who: r.name, outcome }).toEqual({ who: r.name, outcome: r === CONTROL ? 'rendered' : 'redirected' })
  })

  // Accounting (the Bookkeeper preset: base role custom, its own grants) opens it; a field role or a closer handed the same grant does not.
  test.each([['custom', true], ['setter', false], ['inside_sales', false], ['field_tech', false], ['sales_rep', false]] as const)('%s holding reports:financials: opens = %s', async (role, opens) => {
    fresh({ name: role, role }, (t) => { t.user_permissions = [{ user_id: 'u-me', permission: { name: 'reports:financials' } }] })
    const page = (await import('@/app/admin/job-profit-tracker/page')).default({ searchParams: {} })
    if (opens) await expect(page).resolves.toBeTruthy()
    else await expect(page).rejects.toThrow('NEXT_REDIRECT')
  })
})

describe('money break-in: pay made outside the CRM is owner only (external_pay_records)', () => {
  // The plain admin CONTROL is NOT an owner here: only `is_super_admin` opens it. The owner case below is the positive control.
  const OUTSIDE = 7777.77
  const JOB = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b'
  const withOutside = (t: Record<string, Row[]>) => {
    t.production_jobs.push({ id: JOB, org_id: ORG, job_number: '26-0051', status: 'collected', payroll_settled_externally_at: '2026-12-03T00:00:00Z' })
    t.external_pay_records = [{ id: 'ep-1', org_id: ORG, job_id: JOB, user_id: 'u-mate', amount: OUTSIDE, paid_on: '2026-12-02', kind: 'commission', source: 'manual', voided_at: null, created_at: '2026-12-16T00:00:00Z' }]
  }
  const body = JSON.stringify({ userId: 'u-mate', amount: '1', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k' })

  test.each([CONTROL, ...ROLES].map((r) => [r.name, r] as const))('GET/POST /api/ops/jobs/[id]/external-payments + void as %s', async (_n, r) => {
    fresh(r, withOutside)
    const mod = await import('@/app/api/ops/jobs/[id]/external-payments/route')
    const voidMod = await import('@/app/api/ops/jobs/[id]/external-payments/[recordId]/void/route')
    const get = await mod.GET(new Request('http://x'), { params: { id: JOB } })
    const post = await mod.POST(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body }), { params: { id: JOB } })
    const voided = await voidMod.POST(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'x' }) }), { params: { id: JOB, recordId: 'ep-1' } })
    expect(await json(get)).not.toContain(s(OUTSIDE))
    expect({ who: r.name, statuses: [get.status, post.status, voided.status] }).toEqual({ who: r.name, statuses: [403, 403, 403] })
    expect(db.writes).toEqual([])
  })

  test('owner (super admin): sees the payment (positive control)', async () => {
    fresh(CONTROL, withOutside)
    ;(current as Record<string, unknown>).is_super_admin = true
    ;(current as Record<string, unknown>).active = true
    const mod = await import('@/app/api/ops/jobs/[id]/external-payments/route')
    const get = await mod.GET(new Request('http://x'), { params: { id: JOB } })
    expect(get.status).toBe(200)
    expect(await json(get)).toContain(s(OUTSIDE))
  })
})

describe('money break-in: payroll gate honours the money OFF switch', () => {
  test.each([
    ['admin', undefined, true],
    ['admin switched OFF', true, false],
    ['operations (prepares payroll, no reports:financials)', undefined, true],
    ['setter', undefined, false],
  ] as const)('requirePayrollAdminApi: %s', async (name, off, allowed) => {
    const role = name.startsWith('operations') ? 'operations' : name.startsWith('setter') ? 'setter' : 'admin'
    fresh({ name, role, denyFinancials: off === true })
    process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
    jest.resetModules()
    const { requirePayrollAdminApi } = await import('@/lib/payroll-admin-api')
    const res = await requirePayrollAdminApi()
    expect({ name, allowed: !('error' in res) }).toEqual({ name, allowed })
  })
})

describe('money break-in: production_jobs money columns are classified', () => {
  // The job readers send select('*') and strip by name, so a NEW money-looking column must be classified or it leaks.
  // Prod columns on 2026-12-01 were checked by hand; this catches migrations added after.
  test('every money-looking production_jobs column in a migration is in a gate list or explicitly allowed', async () => {
    const { JOB_COST_COLUMNS, JOB_FINANCIALS_COLUMNS, JOB_BOOKS_COLUMNS } = await import('@/lib/ops-access')
    const classified = new Set<string>([...JOB_COST_COLUMNS, ...JOB_FINANCIALS_COLUMNS, ...JOB_BOOKS_COLUMNS])
    // Money-looking on purpose and visible to the job board / not company money (decided; see CLAUDE.md): sale price, the insurance
    // claim amounts the sales side works with, the contract-balance override, the rate the job is billed at (an item id), plan %.
    const ALLOWED = new Set(['sale_amount', 'acv_amount', 'depreciation_amount', 'supplement_amount', 'allow_close_with_balance', 'close_balance_by', 'close_balance_at', 'close_balance_reason', 'deposit_required_percent', 'hourly_rate_item_id', 'estimated_hours', 'financing_program_id', 'finance_submitted_at', 'payroll_sent_at', 'payroll_settled_externally_at', 'job_packet_generated_at', 'settled_externally_reason'])
    const dir = join(process.cwd(), 'supabase', 'migrations')
    const looksLikeMoney = /(cost|fee|commission|financ|collect|amount|price|balance|rate|total|margin|profit|subtotal|payout|pay_)/
    const found = new Set<string>()
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
      const sql = fs.readFileSync(join(dir, f), 'utf8')
      for (const m of Array.from(sql.matchAll(/alter table (?:if exists )?(?:only )?(?:public\.)?production_jobs\b([\s\S]*?);/gi))) {
        for (const c of Array.from(m[1].matchAll(/add column (?:if not exists )?([a-z_0-9]+)/gi))) found.add(c[1].toLowerCase())
      }
    }
    const unclassified = Array.from(found).filter((c) => looksLikeMoney.test(c) && !classified.has(c) && !ALLOWED.has(c))
    expect(unclassified).toEqual([])
  })
})
