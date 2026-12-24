/** @jest-environment node */
/**
 * Package flow (Precision Maintenance's Bronze / Silver / Gold): a package-only quote can be approved (term x monthly price, the
 * billing rule), /q shows what is included with counts and the term, the start default, the schedule line, and renewal (a package
 * continues month to month after its term; nothing that ended restarts).
 */
const signContract = jest.fn()
jest.mock('@/app/api/contracts/sign/route', () => ({ POST: (...a: unknown[]) => signContract(...a) }))
jest.mock('@/lib/admin-sale-email', () => ({ buildOrderFormContractSaleDescription: () => 'sold', notifyOrgAdminsOfSale: jest.fn() }))
jest.mock('@/lib/threads/post-message', () => ({ postMessage: async () => ({ ok: true }) }))
jest.mock('@/lib/invoices', () => ({ addInvoiceItem: jest.fn(), finalizeAndSendInvoice: jest.fn(), computeInvoiceBalance: jest.fn() }))
jest.mock('@/lib/quotes/pdf', () => ({ storeApprovalPdf: async () => 'org/org-1/quotes/a.pdf' }))
const sendApprovalConfirmation = jest.fn().mockResolvedValue(true)
jest.mock('@/lib/quotes/send', () => ({ sendApprovalConfirmation: (...a: unknown[]) => sendApprovalConfirmation(...a) }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://crm.example.test', tryOrgAppUrl: async () => 'https://crm.example.test' }))
jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: jest.fn() }))
jest.mock('@/lib/online-payments/links', () => ({ createPaymentLink: jest.fn(), tooManyLinks: jest.fn() }))
jest.mock('@/lib/online-payments/cards', () => ({ loadCardOnFile: jest.fn() }))
jest.mock('@/lib/sales-tax-server', () => ({ loadCustomerTaxExemption: async () => ({ exempt: false }), loadOrgSalesTax: async () => null }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({}) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/customers', () => ({ upsertCustomer: async () => ({ customer_id: 'c1', created: false }) }))
jest.mock('@/lib/org-features', () => {
  const actual = jest.requireActual('@/lib/org-features')
  return { ...actual, loadOrgFeatures: async () => ({ ...actual.DEFAULT_ORG_FEATURES, servicePlans: true, quoteApproval: true, squaresPricing: false }) }
})
jest.mock('@/lib/service-plans-db', () => ({ ...jest.requireActual('@/lib/service-plans-db'), findOrCreateProperty: async () => ({ ok: true, propertyId: 'p1' }) }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakeServicePlanRpc } from '@/lib/test-helpers/fake-service-plan-rpc'
import { approveQuote } from '@/lib/quotes/approve'
import { buildQuoteView, fingerprintOf, loadQuoteContext } from '@/lib/quotes/load'
import { recurringFacts } from '@/lib/quotes/recurring'
import { packageQuoteLine, startDefaultFor, startingPlan } from '@/lib/quotes/package-quote'
import { loadServicePlan, saveTemplate } from '@/lib/service-plans-db'
import { includedCountsLine, memberMonths, monthToMonthSince, packageStartDefault, packageTermsLine, termEndDate, type IncludedService } from '@/lib/service-packages'
import { planScheduleText, planVisitDates, ymdInZone, type ServicePlanSchedule } from '@/lib/service-plans'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'

const ORG = 'org-1'
const MOW: IncludedService = { key: 'mow', name: 'Mowing', item_id: null, per_year: 28, months: [3, 4, 5, 6, 7, 8, 9, 10, 11] }
const AER: IncludedService = { key: 'aer', name: 'Aeration', item_id: null, per_year: 1, months: [9] }
const GOLD = [MOW, AER]
const pkgTemplate = (over: Record<string, unknown> = {}) => ({ billing_basis: 'per_month' as const, seasons: [{ from: '01-01', to: '12-31', frequency: 'none' as const }], included_services: GOLD, term_months: 12, taxable: false, ...over })
const TERMS = '12-month membership, billed monthly. Continues month to month after that until cancelled.'

describe('package line on a quote (recurringFacts)', () => {
  it('estimate = term member months x monthly price (memberMonths), detail lists counts and the term, terms line has no "Cancel anytime"', () => {
    const f = recurringFacts(pkgTemplate(), { unit_price: 169, plan_start_date: '2027-01-01', plan_weekday: 2 })
    expect(f.months).toBe(12)
    expect(f.firstSeasonCents).toBe(12 * 16900)
    expect(f.visits).toBeGreaterThan(0)
    expect(f.detail).toBe('$169 per month · Mowing 28× · Aeration 1× · 12 months, Jan 2027 – Dec 2027')
    expect(f.termsLine).toBe(TERMS)
    expect(f.termsLine).not.toMatch(/cancel anytime/i)
    expect(f.detail).not.toMatch(/early/i)
  })
  it('a mid-month start bills its start month in full, so 12 payments still (Mar 15 -> Mar 2027 – Feb 2028), same as memberMonths', () => {
    const f = recurringFacts(pkgTemplate(), { unit_price: 169, plan_start_date: '2027-03-15', plan_weekday: 2 })
    const months = memberMonths({ start_date: '2027-03-15', end_date: termEndDate('2027-03-15', 12), status: 'active', included_services: GOLD }, '2027-03', '2028-02')
    expect(f.months).toBe(months.length)
    expect(f.firstSeasonCents).toBe(months.length * 16900)
    expect(f.detail).toContain('12 months, Mar 2027 – Feb 2028')
  })
  it('taxable package reads "+ tax"; no term on the template = 12 months', () => {
    expect(recurringFacts(pkgTemplate({ taxable: true }), { unit_price: 169, plan_start_date: '2027-01-01', plan_weekday: 2 }).detail).toMatch(/^\$169 per month \+ tax · /)
    expect(recurringFacts(pkgTemplate({ term_months: null }), { unit_price: 169, plan_start_date: '2027-01-01', plan_weekday: 2 }).firstSeasonCents).toBe(12 * 16900)
  })
  it('a start date already past counts from today (same as the plan the approval makes)', () => {
    const f = recurringFacts(pkgTemplate(), { unit_price: 100, plan_start_date: '2027-01-01', plan_weekday: 2 }, '2027-02-10')
    expect(f.detail).toContain('Feb 2027 – Jan 2028')
    expect(f.firstSeasonCents).toBe(12 * 10000)
  })
  it('an ordinary plan template is unchanged', () => {
    const t = { billing_basis: 'per_month' as const, seasons: [{ from: '04-01', to: '10-31', frequency: 'weekly' as const }] }
    expect(recurringFacts(t, { unit_price: 50, plan_start_date: '2027-04-01', plan_weekday: null }).termsLine).toBe('Billed monthly. Cancel anytime.')
  })
  it('includedCountsLine leaves out a service with no visits in the term', () => {
    expect(includedCountsLine(GOLD, new Map([['mow', 3]]))).toBe('Mowing 3×')
    expect(packageTermsLine(24)).toBe('24-month membership, billed monthly. Continues month to month after that until cancelled.')
  })
})

describe('package start default (1st of the month at least 7 days out, company day)', () => {
  it.each([
    ['2026-12-04', '2027-01-01'],
    ['2026-12-25', '2027-01-01'], // exactly 7 days
    ['2026-12-26', '2027-02-01'],
    ['2027-02-22', '2027-03-01'], // Feb 22 + 7 = Mar 1
    ['2027-02-23', '2027-04-01'],
    ['2028-02-22', '2028-03-01'], // leap year: Feb 22 + 7 = Feb 29 -> Mar 1
    ['2027-03-10', '2027-04-01'], // around spring-forward
    ['2027-10-31', '2027-12-01'], // around fall-back
  ])('%s -> %s', (today, want) => expect(packageStartDefault(today)).toBe(want))
  it('late evening Eastern (already tomorrow in UTC) uses the company day', () => {
    // Fri Dec 24 2027 23:30 EST = Dec 25 04:30Z: the company day is Dec 24 -> Dec 31 is 7 days out -> Jan 1.
    expect(packageStartDefault(ymdInZone(new Date('2027-12-25T04:30:00Z'), 'America/New_York'))).toBe('2028-01-01')
    // Sat Mar 13 2027 22:00 EST (spring-forward night) = Mar 14 03:00Z -> company day Mar 13 -> Apr 1.
    expect(packageStartDefault(ymdInZone(new Date('2027-03-14T03:00:00Z'), 'America/New_York'))).toBe('2027-04-01')
  })
  it('the builder and the picker pick the package default for a package, the week-out default for a plan', () => {
    const d = { startDefault: '2026-12-11', packageStartDefault: '2027-01-01' }
    expect(startDefaultFor({ package: { id: 'g' } }, d)).toBe('2027-01-01')
    expect(startDefaultFor({ package: null }, d)).toBe('2026-12-11')
    expect(startingPlan({ wanted: 'g', proposalId: null, offered: [{ id: 'g', name: 'Gold', description: 'Full care', defaultPrice: 169, package: { id: 'g' } }], ...d })).toEqual({ kind: 'line', template: { id: 'g', name: 'Gold', description: 'Full care' }, price: 169, start: '2027-01-01' })
  })
  it('the package description is copied onto the quote line', () => {
    expect(packageQuoteLine({ id: 'g', name: 'Gold', description: '  Full care  ' }, 169, '2027-01-01', 'l1').description).toBe('Full care')
  })
})

describe('schedule line (builder + portal) for packages', () => {
  it('a package says what is included, not "No visits scheduled"; a plain plan keeps its seasons', () => {
    expect(planScheduleText([{ from: '01-01', to: '12-31', frequency: 'none' }], GOLD)).toBe('Mowing · Aeration')
    expect(planScheduleText([{ from: '01-01', to: '12-31', frequency: 'weekly' }], [])).toBe('Weekly all year')
  })
  it('a sold plan shows only the services in force today', () => {
    expect(planScheduleText([], [{ ...MOW, until: '2027-06-01' }, { ...AER, from: '2027-06-01' }], '2027-07-01')).toBe('Aeration')
  })
})

describe('renewal: a package continues month to month after its term', () => {
  const plan = (over: Partial<ServicePlanSchedule & { status: string }> = {}) => ({ status: 'active' as const, start_date: '2027-01-01', end_date: null, paused_until: null, seasons: [{ from: '01-01', to: '12-31', frequency: 'none' as const }], preferred_weekday: 2, included_services: GOLD, ...over })

  it('a plan reaching its term end keeps billing (each month once) and keeps getting visits', () => {
    const p = plan()
    const months = memberMonths(p, '2027-01', '2028-06')
    expect(months).toHaveLength(18)
    expect(new Set(months).size).toBe(months.length) // no month twice, the term-end month included
    expect(months.filter((m) => m === '2027-12')).toEqual(['2027-12'])
    expect(months).toContain('2028-01')
    // Visits after the term end (Mowing Mar–Nov 2028), on the plan's Tuesday across the March DST change.
    const after = planVisitDates(p, '2028-01-01', '2028-12-31')
    expect(after.length).toBeGreaterThan(0)
    expect(after.some((d) => d.startsWith('2028-03'))).toBe(true)
    expect(after.every((d) => new Date(`${d}T12:00:00Z`).getUTCDay() === 2)).toBe(true)
  })
  it('billing does not double up in the month the term ends (window split at the term end adds up to the whole)', () => {
    const p = plan({ start_date: '2027-03-15' })
    const a = memberMonths(p, '2027-03', '2028-02')
    const b = memberMonths(p, '2028-02', '2028-04')
    const whole = memberMonths(p, '2027-03', '2028-04')
    expect(whole).toEqual(Array.from(new Set([...a, ...b])).sort())
    expect(whole.filter((m) => m === '2028-02')).toHaveLength(1)
  })
  it('a plan that ended before this change (end date set / status ended) stays ended: no months, no visits after it', () => {
    const ended = plan({ status: 'ended', end_date: '2027-12-31' })
    expect(memberMonths(ended, '2027-01', '2028-12').filter((m) => m > '2027-12')).toEqual([])
    expect(planVisitDates(ended, '2028-01-01', '2028-12-31')).toEqual([])
    // A plan sold before the change carries end_date = its term end: it still ends there.
    const old = plan({ end_date: termEndDate('2027-01-01', 12) })
    expect(memberMonths(old, '2027-01', '2028-12').at(-1)).toBe('2027-12')
    expect(planVisitDates(old, '2028-01-01', '2028-12-31')).toEqual([])
  })
  it('portal: "month to month since" only once the company day is past the term (New Year evening in Eastern)', () => {
    expect(monthToMonthSince('2027-12-31', '2027-12-31')).toBeNull()
    expect(monthToMonthSince('2027-12-31', ymdInZone(new Date('2028-01-01T04:30:00Z'), 'America/New_York'))).toBeNull() // Dec 31 23:30 EST
    expect(monthToMonthSince('2027-12-31', ymdInZone(new Date('2028-01-01T05:30:00Z'), 'America/New_York'))).toBe('2028-01-01')
    expect(monthToMonthSince('2028-02-29', '2028-03-01')).toBe('2028-03-01')
    expect(monthToMonthSince(null, '2030-01-01')).toBeNull()
  })
})

describe('package-only quote: load -> approve -> plan', () => {
  const NOW = new Date('2026-12-10T15:00:00Z')
  async function setup(price = 169) {
    const db = createFakeDb(
      {
        orgs: [{ id: ORG, timezone: DEFAULT_TIMEZONE, settings: {} }],
        customers: [{ id: 'c1', org_id: ORG, name: 'Pat' }],
        properties: [{ id: 'p1', org_id: ORG, customer_id: 'c1', address_text: '12 Maple Ct', address_line1: '12 Maple Ct', active: true }],
        org_trades: [{ org_id: ORG, slug: 'lawn', label: 'Lawn care', sort: 1, active: true, match_keywords: [] }],
        sub_contractors: [],
        users: [{ id: 'closer1', org_id: ORG, full_name: 'Casey', active: true }, { id: 'u1', org_id: ORG, full_name: 'Sender', role: 'admin', active: true }],
        service_plans: [],
        work_orders: [],
        photos: [],
        service_plan_templates: [],
        service_plan_changes: [],
        service_visit_charges: [],
        proposals: [{ id: 'p1', org_id: ORG, status: 'sent', opportunity_id: 'o1', proposal_number: 'P-1', title: 'Gold', customer_name: 'Pat Doe', customer_email: 'pat@x.test', customer_phone: null, customer_address: '12 Maple Ct', discount_percent: 0, discount_amount: 0, tax_rate: 0, total: 0, created_by: 'u1' }],
        proposal_line_items: [],
        opportunities: [{ id: 'o1', org_id: ORG, owner_user_id: 'closer1', setter_user_id: null, customer_id: 'c1', status: 'open' }],
        activities: [],
        quote_links: [{ id: 'ql1', org_id: ORG, created_by: 'u1' }],
      },
      { rpc: fakeServicePlanRpc, unique: { service_plans: [['quote_line_id']] } }
    )
    const t = await saveTemplate(db.client, ORG, 'u1', null, {
      name: 'Gold',
      trade: 'lawn',
      description: 'Full property care',
      billing_basis: 'per_month',
      taxable: false,
      term_months: 12,
      included_services: GOLD,
      pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
    })
    if (!t.ok) throw new Error(t.error)
    const line = packageQuoteLine({ id: t.template.id, name: 'Gold', description: 'Full property care' }, price, '2027-01-01', 'r1')
    db.tables.proposal_line_items.push({ ...line, org_id: ORG, proposal_id: 'p1', taxable: null, sort_order: 0, is_optional: false, optional_default_on: false })
    return { db, templateId: t.template.id }
  }

  it('the quote shows what is included and the term, approves for term x price, and makes the plan with the right price / start / term end', async () => {
    const { db, templateId } = await setup()
    const ctx = await loadQuoteContext(db.client, ORG, 'p1')
    if (!ctx) throw new Error('no ctx')
    expect(ctx.recurring.r1.facts.firstSeasonCents).toBe(12 * 16900)
    const view = buildQuoteView({ ctx, state: 'open', company: { name: 'Co', phone: '', email: '', logoHref: null }, approval: null })
    expect(view.state).toBe('open')
    expect(view.recurring[0]).toMatchObject({ name: 'Gold', description: 'Full property care', detail: '$169 per month · Mowing 28× · Aeration 1× · 12 months, Jan 2027 – Dec 2027' })
    expect(view.recurringTerms).toEqual([TERMS])

    const res = await approveQuote(db.client, { id: 'ql1', org_id: ORG, proposal_id: 'p1' } as never, { typedName: 'Pat Doe', selectedIds: [], fingerprint: fingerprintOf(ctx), agreed: true, ip: '1.2.3.4', userAgent: null, pageUrl: 'https://crm.example.test/q/t' }, NOW)
    expect(res).toMatchObject({ ok: true })
    const a = db.tables.quote_approvals[0] as { recurring_estimate_cents: number; snapshot: { recurring: Array<Record<string, unknown>> } }
    expect(a.recurring_estimate_cents).toBe(12 * 16900)
    // The approval PDF and confirmation email read the snapshot: the same detail, description and terms line.
    expect(a.snapshot.recurring[0].package).toEqual({ termMonths: 12, months: 12, taxable: false }) // the PDF / staff card print a term total
    expect(a.snapshot.recurring[0]).toMatchObject({ description: 'Full property care', detail: '$169 per month · Mowing 28× · Aeration 1× · 12 months, Jan 2027 – Dec 2027', termsLine: TERMS, chosen: true })
    const plans = db.tables.service_plans as Array<Record<string, unknown>>
    expect(plans).toHaveLength(1)
    expect(plans[0]).toMatchObject({ template_id: templateId, quote_line_id: 'r1', price: 169, billing_basis: 'per_month', start_date: '2027-01-01', end_date: null, term_end_date: '2027-12-31' })
    const p = await loadServicePlan(db.client, ORG, String(plans[0].id))
    expect(p?.included_services.map((s) => s.key)).toEqual(['mow', 'aer'])
    expect(signContract).not.toHaveBeenCalled() // plan-only: no installation agreement
  })

  it('the approval records the name the company gave its agreement; settings that cannot be read stop it (503), nothing recorded', async () => {
    const { db } = await setup()
    const orgs = (db.tables.orgs ??= []) as Array<Record<string, unknown>>
    if (orgs.length === 0) orgs.push({ id: ORG })
    orgs[0].settings = { terms: { agreement: 'Contractor Agreement' } }
    const ctx = await loadQuoteContext(db.client, ORG, 'p1')
    const send = (client: unknown) => approveQuote(client as never, { id: 'ql1', org_id: ORG, proposal_id: 'p1' } as never, { typedName: 'Pat Doe', selectedIds: [], fingerprint: fingerprintOf(ctx!), agreed: true, ip: '1.2.3.4', userAgent: null, pageUrl: null }, NOW)
    const real = db.client as unknown as { from: (t: string) => unknown }
    const down = { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) }
    expect(await send({ ...(real as object), from: (t: string) => (t === 'orgs' ? down : real.from(t)) })).toMatchObject({ ok: false, status: 503 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
    expect(await send(db.client)).toMatchObject({ ok: true })
    expect((db.tables.quote_approvals[0] as { snapshot: { agreementName?: string } }).snapshot.agreementName).toBe('Contractor Agreement')
  })

  it('before migration 202612050040 (no term_end_date column) the package still sells, with no end date', async () => {
    const { db, templateId } = await setup()
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const wrapped = {
      ...(client as object),
      from: (t: string) => {
        const b = client.from(t)
        if (t !== 'service_plans') return b
        return new Proxy(b, { get: (target, prop) => (prop === 'insert' ? (row: Record<string, unknown>) => ('term_end_date' in row ? { select: () => ({ single: async () => ({ data: null, error: { code: '42703', message: 'column "term_end_date" does not exist' } }) }) } : (target.insert as (r: unknown) => unknown)(row)) : (target as Record<string | symbol, unknown>)[prop]) })
      },
    } as never
    const { createServicePlan } = jest.requireActual('@/lib/service-plans-db') as typeof import('@/lib/service-plans-db')
    const r = await createServicePlan(wrapped, ORG, 'u1', 'c1', { template_id: templateId, property_id: 'p1', start_date: '2027-01-01', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.end_date).toBeNull()
    expect((db.tables.service_plans as Array<Record<string, unknown>>)[0].term_end_date).toBeUndefined()
  })

  it('a $0 package line still refuses (never approved for nothing)', async () => {
    const { db } = await setup(0)
    const ctx = await loadQuoteContext(db.client, ORG, 'p1')
    const res = await approveQuote(db.client, { id: 'ql1', org_id: ORG, proposal_id: 'p1' } as never, { typedName: 'Pat Doe', selectedIds: [], fingerprint: fingerprintOf(ctx!), agreed: true, ip: '1.2.3.4', userAgent: null, pageUrl: null }, NOW)
    expect(res).toMatchObject({ ok: false })
    expect(db.tables.service_plans).toHaveLength(0)
  })
})
