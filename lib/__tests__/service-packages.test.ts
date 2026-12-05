/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakeServicePlanRpc } from '@/lib/test-helpers/fake-service-plan-rpc'
import { planContractValue } from '@/lib/dashboard-role-loaders'
import { buildBillingUnits, serviceInvoiceLines, type BillingPlanFacts, type DoneVisit } from '@/lib/service-billing'
import {
  cleanIncludedServices,
  memberMonths,
  readIncludedServices,
  switchIncluded,
  pausePeriodsFromChanges,
  monthsLabel,
  packagePreview,
  serviceCountInMonth,
  servicesDueOn,
  termEndDate,
  type IncludedService,
} from '@/lib/service-packages'
import { INCLUDED_UNREADABLE, applyTemplateToPlans, applyVisitAction, createServicePlan, updateServicePlan, ensureServiceVisits, loadServicePlan, loadTemplate, loadVisits, saveTemplate } from '@/lib/service-plans-db'
import { changePackage } from '@/lib/service-package-change'
import { canManageTemplates } from '@/lib/service-plans-access'
import { cleanTemplateInput, planPriceOn, planVisitDates, ymdInZone, type ServicePlanSchedule } from '@/lib/service-plans'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'

jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

const MOW: IncludedService = { key: 'mow', name: 'Mowing, edging, trimming & blowing', item_id: null, per_year: 32, months: [3, 4, 5, 6, 7, 8, 9, 10, 11] }
const LEAF: IncludedService = { key: 'leaf', name: 'Leaf removal', item_id: null, per_year: 4, months: [1, 2, 11, 12] }
const BEDS: IncludedService = { key: 'beds', name: 'Bed maintenance', item_id: null, per_year: 12, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }
const BRONZE = [MOW, LEAF, BEDS]

const sched = (over: Partial<ServicePlanSchedule> = {}): ServicePlanSchedule => ({
  status: 'active',
  start_date: '2027-01-01',
  end_date: null,
  paused_until: null,
  seasons: [{ from: '01-01', to: '12-31', frequency: 'none' }],
  preferred_weekday: 2, // Tuesday
  ...over,
})

describe('package schedule rule (pure)', () => {
  it('spreads N per year over the ticked months and the months add up to exactly N', () => {
    for (const s of BRONZE) {
      const total = Array.from({ length: 12 }, (_, i) => serviceCountInMonth(s, i + 1)).reduce((a, b) => a + b, 0)
      expect(total).toBe(s.per_year)
    }
    // Even: 32 over 9 months is 3 or 4 a month, none outside Mar-Nov.
    const mow = Array.from({ length: 12 }, (_, i) => serviceCountInMonth(MOW, i + 1))
    expect(mow.slice(0, 2)).toEqual([0, 0])
    expect(mow[11]).toBe(0)
    expect(Math.max(...mow)).toBe(4)
    expect(Math.min(...mow.slice(2, 11))).toBe(3)
  })

  it('a wrapped range (Nov-Feb) still gives N a calendar year', () => {
    const c = Array.from({ length: 12 }, (_, i) => serviceCountInMonth(LEAF, i + 1))
    expect(c).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1])
  })

  it('one year of visits: every date is the plan weekday, services land only in their months, and each service gets its N', () => {
    const dates = planVisitDates(sched({ included_services: BRONZE }), '2027-01-01', '2027-12-31')
    expect(dates.length).toBeGreaterThan(0)
    expect(dates.every((d) => new Date(`${d}T12:00:00Z`).getUTCDay() === 2)).toBe(true)
    const per = (s: IncludedService) => dates.filter((d) => servicesDueOn(BRONZE, d).some((x) => x.key === s.key)).length
    expect(per(MOW)).toBe(32)
    expect(per(LEAF)).toBe(4)
    expect(per(BEDS)).toBe(12)
    // No mowing outside Mar-Nov.
    expect(dates.filter((d) => ['01', '02', '12'].includes(d.slice(5, 7))).every((d) => !servicesDueOn(BRONZE, d).some((x) => x.key === 'mow'))).toBe(true)
  })

  it('is window independent: any slice of the year agrees with the whole year', () => {
    const whole = planVisitDates(sched({ included_services: BRONZE }), '2027-01-01', '2027-12-31')
    const a = planVisitDates(sched({ included_services: BRONZE }), '2027-01-01', '2027-06-15')
    const b = planVisitDates(sched({ included_services: BRONZE }), '2027-06-16', '2027-12-31')
    expect([...a, ...b]).toEqual(whole)
  })

  it('a plan with no included services behaves exactly as before (weekly season)', () => {
    const p = sched({ seasons: [{ from: '04-01', to: '04-30', frequency: 'weekly' }] })
    expect(planVisitDates(p, '2027-04-01', '2027-04-30')).toEqual(['2027-04-06', '2027-04-13', '2027-04-20', '2027-04-27'])
    expect(planVisitDates({ ...p, included_services: [] }, '2027-04-01', '2027-04-30')).toEqual(planVisitDates(p, '2027-04-01', '2027-04-30'))
    expect(planVisitDates({ ...p, included_services: null }, '2027-04-01', '2027-04-30')).toEqual(planVisitDates(p, '2027-04-01', '2027-04-30'))
  })

  it('the editor preview: visits by month, none in months nothing is due', () => {
    const p = packagePreview([MOW])
    expect(p.map((m) => m.label)).toHaveLength(12)
    expect(p[0].visits).toBe(0)
    expect(p[2].visits).toBeGreaterThan(0)
    expect(p.reduce((n, m) => n + m.services, 0)).toBe(32)
  })

  it('validates: counts, months, fit, names', () => {
    expect(cleanIncludedServices([{ name: 'X', per_year: 0, months: [1] }]).ok).toBe(false)
    expect(cleanIncludedServices([{ name: 'X', per_year: 5, months: [] }]).ok).toBe(false)
    expect(cleanIncludedServices([{ name: 'X', per_year: 9, months: [1, 2] }]).ok).toBe(false) // > one a week
    expect(cleanIncludedServices([{ name: '', per_year: 1, months: [1] }]).ok).toBe(false)
    const r = cleanIncludedServices([{ name: 'Gutter cleaning', per_year: 2, months: [2, 11, 2] }, { name: 'Gutter cleaning', per_year: 1, months: [5] }])
    expect(r.ok && r.value.map((s) => [s.key, s.months])).toEqual([['gutter_cleaning', [2, 11]], ['gutter_cleaning_2', [5]]])
    expect(cleanIncludedServices(null)).toEqual({ ok: true, value: [] })
  })

  it('words and term end', () => {
    expect(monthsLabel(MOW.months)).toBe('Mar–Nov')
    expect(monthsLabel(LEAF.months)).toBe('Nov–Feb')
    expect(monthsLabel(BEDS.months)).toBe('Year-round')
    expect(termEndDate('2027-03-15', 12)).toBe('2028-02-29')
    expect(termEndDate('2027-03-01', 12)).toBe('2028-02-29')
    expect(termEndDate('2027-01-31', 1)).toBe('2027-01-31')
    expect(termEndDate('2027-11-20', 3)).toBe('2028-01-31')
  })
})

describe('template input', () => {
  const base = { name: 'Bronze', trade: 'lawn', billing_basis: 'per_month', pricing: { tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }] } }
  it('a package needs no seasons, is forced per month, and carries a term', () => {
    const r = cleanTemplateInput({ ...base, included_services: BRONZE, term_months: 12 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.billing_basis).toBe('per_month')
    expect(r.value.term_months).toBe(12)
    expect(r.value.seasons).toEqual([{ from: '01-01', to: '12-31', frequency: 'none' }])
  })
  it('an ordinary template still needs seasons', () => {
    expect(cleanTemplateInput({ ...base, billing_basis: 'per_visit' }).ok).toBe(false)
  })
  it('a package cannot be billed per visit', () => {
    expect(cleanTemplateInput({ ...base, billing_basis: 'per_visit', included_services: BRONZE }).ok).toBe(false)
  })
})

describe('who edits packages: admins and owners only', () => {
  it('admin and owner yes; operations, office, managers, setters no; feature off = nobody', () => {
    expect(canManageTemplates(true, 'admin', false)).toBe(true)
    expect(canManageTemplates(true, 'sales_manager', true)).toBe(true) // an owner (super admin)
    for (const role of ['operations', 'office', 'regional_manager', 'sales_manager', 'setter', 'canvasser', 'field_tech']) expect(canManageTemplates(true, role, false)).toBe(false)
    expect(canManageTemplates(false, 'admin', true)).toBe(false)
  })
})

const ORG = 'org-a'
// Monday 2027-03-01 10:00 in New York.
const NOW = new Date('2027-03-01T15:00:00Z')

function seed() {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: DEFAULT_TIMEZONE, settings: {} }],
      customers: [{ id: 'c1', org_id: ORG, name: 'Pat' }],
      properties: [{ id: 'p1', org_id: ORG, customer_id: 'c1', address_text: '1 Oak St', address_line1: '1 Oak St', city: 'X', state: 'FL', zip: '32327', active: true }],
      org_trades: [{ org_id: ORG, slug: 'lawn', label: 'Lawn care', sort: 1, active: true, match_keywords: [] }],
      sub_contractors: [],
      users: [{ id: 'u1', org_id: ORG, full_name: 'Office', active: true }],
      service_plans: [],
      work_orders: [],
      photos: [],
      service_plan_templates: [],
      service_plan_changes: [],
      service_visit_charges: [],
    },
    { rpc: fakeServicePlanRpc }
  )
}

const bronzeBody = {
  name: 'Bronze',
  trade: 'lawn',
  description: 'Essential property care',
  billing_basis: 'per_month',
  taxable: false,
  term_months: 12,
  included_services: BRONZE,
  pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
}
const visitsOf = (db: ReturnType<typeof seed>, planId: string) =>
  (db.tables.work_orders as Array<Record<string, unknown>>).filter((w) => w.service_plan_id === planId).sort((a, b) => String(a.service_planned_date).localeCompare(String(b.service_planned_date)))

describe('package template round trip, sale, visits', () => {
  it('saves the package and reads the same list back (editor round trip)', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    if (!t.ok) throw new Error(t.error)
    const back = await loadTemplate(db.client, ORG, t.template.id)
    expect(back?.included_services.map((s) => [s.name, s.per_year, s.months])).toEqual(BRONZE.map((s) => [s.name, s.per_year, s.months]))
    expect(back).toMatchObject({ term_months: 12, billing_basis: 'per_month', description: 'Essential property care' })
    // Editing the list and the price saves both and bumps the version.
    const edited = await saveTemplate(db.client, ORG, 'u1', t.template.id, { included_services: [MOW], pricing: { ...bronzeBody.pricing, tiers: [{ ...bronzeBody.pricing.tiers[0], price: 179 }] } })
    if (!edited.ok) throw new Error(edited.error)
    expect(edited.template.version).toBe(2)
    expect((await loadTemplate(db.client, ORG, t.template.id))?.included_services).toHaveLength(1)
  })

  it('selling it copies the list, records the term end (no end date), makes labelled visits, and never doubles on re-run', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    if (!t.ok) throw new Error(t.error)
    const sold = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: t.template.id, property_id: 'p1', start_date: '2027-03-01', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!sold.ok) throw new Error(sold.error)
    // Renewal (2026-12-05): the plan does not end with the term; it records the term's last day and continues month to month.
    expect(sold.plan).toMatchObject({ billing_basis: 'per_month', price: 169, end_date: null })
    expect((db.tables.service_plans as Array<{ id: string; term_end_date?: string }>).find((r) => r.id === sold.plan.id)?.term_end_date).toBe('2028-02-29')
    expect(sold.plan.included_services.map((s) => s.key)).toEqual(['mow', 'leaf', 'beds'])
    const first = visitsOf(db, sold.plan.id)
    expect(first.length).toBeGreaterThan(0)
    expect(first.every((v) => v.visit_step === 'service')).toBe(true)
    expect(first.every((v) => new Date(`${v.service_planned_date}T12:00:00Z`).getUTCDay() === 2)).toBe(true)
    // Idempotent: nothing new, same ids.
    expect((await ensureServiceVisits(db.client, ORG, { now: NOW })).created).toBe(0)
    expect(visitsOf(db, sold.plan.id).map((v) => v.id)).toEqual(first.map((v) => v.id))
    // Each visit is labelled with what is due that day, and the checklist is those services.
    const views = await loadVisits(db.client, ORG, { from: '2027-03-01', to: '2027-04-30', planId: sold.plan.id, accessNotes: false })
    expect(views.length).toBe(first.length)
    for (const v of views) {
      expect(v.services.length).toBeGreaterThan(0)
      expect(v.checklist.map((c) => c.label)).toEqual(v.services)
    }
    // Later: the horizon moves on and only new days are added.
    await ensureServiceVisits(db.client, ORG, { now: new Date('2027-03-15T15:00:00Z') })
    const dates = visitsOf(db, sold.plan.id).map((v) => v.service_planned_date)
    expect(new Set(dates).size).toBe(dates.length)
  })

  it('an ordinary template and plan never touch the package columns', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, { name: 'Weekly', trade: 'lawn', billing_basis: 'per_visit', seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }], included_services: [], term_months: null })
    if (!t.ok) throw new Error(t.error)
    expect((db.tables.service_plan_templates[0] as Record<string, unknown>).included_services).toBeUndefined()
    const sold = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: t.template.id, property_id: 'p1', start_date: '2027-03-02', preferred_weekday: 2, price: 45, included_services: [] }, NOW)
    if (!sold.ok) throw new Error(sold.error)
    expect((db.tables.service_plans[0] as Record<string, unknown>).included_services).toBeUndefined()
    expect(sold.plan.included_services).toEqual([])
    expect(sold.plan.end_date).toBeNull()
    expect(visitsOf(db, sold.plan.id).map((v) => v.service_planned_date)).toEqual(['2027-03-02', '2027-03-09', '2027-03-16', '2027-03-23', '2027-03-30', '2027-04-06', '2027-04-13'].filter((d) => d <= '2027-04-12'))
  })

  it('a template edit leaves a sold plan alone; Update plans pushes the new list and regenerates future visits', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    if (!t.ok) throw new Error(t.error)
    const sold = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: t.template.id, property_id: 'p1', start_date: '2027-03-01', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!sold.ok) throw new Error(sold.error)
    const before = visitsOf(db, sold.plan.id).map((v) => v.service_planned_date)
    const edited = await saveTemplate(db.client, ORG, 'u1', t.template.id, { included_services: [{ ...MOW, per_year: 12, months: [3, 4, 5, 6] }] })
    if (!edited.ok) throw new Error(edited.error)
    expect((await loadServicePlan(db.client, ORG, sold.plan.id))?.included_services).toHaveLength(3)
    expect(visitsOf(db, sold.plan.id).map((v) => v.service_planned_date)).toEqual(before)
    const pushed = await applyTemplateToPlans(db.client, ORG, 'u1', t.template.id, { preview: false, now: NOW })
    if (!pushed.ok) throw new Error(pushed.error)
    expect(pushed.plans).toBe(1)
    const plan = await loadServicePlan(db.client, ORG, sold.plan.id)
    expect(plan?.included_services.map((s) => s.key)).toEqual(['mow'])
    expect(plan?.billing_basis).toBe('per_month')
    expect(plan?.price).toBe(169)
    const after = visitsOf(db, sold.plan.id)
    expect(after.length).toBeLessThanOrEqual(before.length)
    expect(after.every((v) => String(v.service_planned_date).slice(5, 7) <= '06')).toBe(true)
  })
})

describe('billing: one flat monthly line per plan month, visits at $0', () => {
  const plan: BillingPlanFacts = { id: 'br', name: 'Bronze', billing_basis: 'per_month', price: 169, previous_price: null, price_starts_on: null, taxable: false, customer_id: 'c1', property_id: 'p1' }
  const v = (id: string, d: string): DoneVisit => ({ visitId: id, planId: 'br', customerId: 'c1', propertyId: 'p1', servedOn: d, visitStep: 'service', price: null, taxable: false })
  it('many included visits in a month make ONE $169 month unit; the visits ride on it at $0', () => {
    const { units, notBillable } = buildBillingUnits([v('a', '2027-04-06'), v('b', '2027-04-13'), v('c', '2027-04-20'), v('d', '2027-04-27'), v('e', '2027-05-04')], new Map([['br', plan]]), { visitIds: new Set(), planMonths: new Set() })
    expect(notBillable).toEqual([])
    expect(units.map((u) => [u.key, u.amountCents, u.visits.length])).toEqual([['m:br:2027-04', 16900, 4], ['m:br:2027-05', 16900, 1]])
    const { lines } = serviceInvoiceLines([units[0]], () => null)
    expect(lines.filter((l) => l.unit_price_cents === 16900)).toHaveLength(1)
    expect(lines.filter((l) => l.unit_price_cents === 0)).toHaveLength(4)
  })
})

describe('membership months: the flat fee follows the calendar', () => {
  const pkg = (o: Record<string, unknown> = {}) => ({ start_date: '2027-03-01', end_date: '2028-02-29', status: 'active', included_services: BRONZE, ...o })
  it('a 12-month term bills exactly 12 months wherever in the month it starts', () => {
    expect(memberMonths(pkg(), '2020-01', '2030-01')).toHaveLength(12)
    const mid = memberMonths(pkg({ start_date: '2027-03-15', end_date: termEndDate('2027-03-15', 12) }), '2020-01', '2030-01')
    expect(mid).toHaveLength(12)
    expect([mid[0], mid[11]]).toEqual(['2027-03', '2028-02']) // the start month bills in full
  })
  it('the start month counts as covered from the start date, for the pause rule too', () => {
    const p = pkg({ start_date: '2027-03-15', end_date: '2028-02-29' })
    expect(memberMonths(p, '2027-01', '2027-05', [{ from: '2027-03-20', to: '2027-04-10' }])).toEqual(['2027-03', '2027-05'])
    expect(memberMonths(p, '2027-01', '2027-05', [{ from: '2027-03-15', to: '2027-04-10' }])).toEqual(['2027-05'])
  })
  it('only up to the current month and from the look-back; paused bills none; not a package = visit rule', () => {
    expect(memberMonths(pkg(), '2027-05', '2027-07')).toEqual(['2027-05', '2027-06', '2027-07'])
    expect(memberMonths(pkg({ status: 'paused' }), '2027-01', '2027-12')).toEqual([])
    expect(memberMonths(pkg({ included_services: [] }), '2027-01', '2027-12')).toEqual([])
    expect(memberMonths(pkg({ status: 'ended', end_date: '2027-05-20' }), '2027-01', '2027-12')).toEqual(['2027-03', '2027-04', '2027-05'])
  })
  const plan: BillingPlanFacts = { id: 'br', name: 'Bronze', billing_basis: 'per_month', price: 169, previous_price: null, price_starts_on: null, taxable: false, customer_id: 'c1', property_id: 'p1' }
  const none = { visitIds: new Set<string>(), planMonths: new Set<string>() }
  it('a month with no visit still bills; done visits merge into it; a billed month and a month outside the term do not', () => {
    const members = new Map([['br', new Set(['2027-01', '2027-02', '2027-03'])]])
    const done: DoneVisit = { visitId: 'a', planId: 'br', customerId: 'c1', propertyId: 'p1', servedOn: '2027-03-09', visitStep: 'service', price: null, taxable: false }
    const before: DoneVisit = { ...done, visitId: 'z', servedOn: '2026-12-08' } // outside the member months: free
    const { units } = buildBillingUnits([done, before], new Map([['br', plan]]), { visitIds: new Set(), planMonths: new Set(['br|2027-02-01']) }, members)
    expect(units.map((u) => [u.key, u.amountCents, u.visits.map((v) => v.visitId)])).toEqual([['m:br:2027-01', 16900, []], ['m:br:2027-03', 16900, ['a']]])
    // Without package months nothing changes (visit rule).
    expect(buildBillingUnits([done], new Map([['br', plan]]), none).units.map((u) => u.key)).toEqual(['m:br:2027-03'])
  })
  it('contracted revenue counts every covered month for a package, visits or not', () => {
    const p = { ...(({} as unknown) as object), billing_basis: 'per_month', price: 169, previous_price: null, price_starts_on: null, status: 'active', start_date: '2027-01-01', end_date: null, paused_until: null, seasons: [], preferred_weekday: 2, included_services: [MOW], steps: [] } as never
    expect(planContractValue(p, '2027-01-01', '2027-12-31')).toEqual({ value: 169 * 12, counted: true })
  })
})

describe('fails closed when the package services cannot be read', () => {
  const errChain: unknown = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (res: (v: unknown) => void) => res({ data: null, error: { message: 'boom', code: 'XX000' } }) : () => errChain) })
  const broken = (db: ReturnType<typeof seed>) =>
    ({
      ...(db.client as object),
      from: (t: string) => {
        const b = (db.client as any).from(t)
        return t === 'service_plans' ? new Proxy(b, { get: (target, prop) => (prop === 'select' ? (cols: string, ...a: unknown[]) => (String(cols).startsWith('id, included_services') ? errChain : target.select(cols, ...a)) : target[prop]) }) : b
      },
    }) as never
  it('the generator skips the plan, edits and done refuse (never "no services")', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    if (!t.ok) throw new Error(t.error)
    const sold = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: t.template.id, property_id: 'p1', start_date: '2027-03-01', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!sold.ok) throw new Error(sold.error)
    const count = visitsOf(db, sold.plan.id).length
    ;(db.tables.work_orders as Array<Record<string, unknown>>).length = 0
    expect((await ensureServiceVisits(broken(db), ORG, { now: NOW })).created).toBe(0)
    expect(visitsOf(db, sold.plan.id)).toHaveLength(0) // not regenerated as an ordinary plan
    const r = await updateServicePlan(broken(db), ORG, 'u1', sold.plan.id, { name: 'New name' }, null, NOW)
    expect(r).toMatchObject({ ok: false, status: 503, error: INCLUDED_UNREADABLE })
    // And when it can be read again everything is back.
    expect((await ensureServiceVisits(db.client, ORG, { now: NOW })).created).toBe(count)
  })
})

describe('a finished package visit keeps its services', () => {
  it('after a template push changes the list, a done visit still shows what it was', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    if (!t.ok) throw new Error(t.error)
    const sold = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: t.template.id, property_id: 'p1', start_date: '2027-03-01', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!sold.ok) throw new Error(sold.error)
    const first = visitsOf(db, sold.plan.id)[0]
    const before = (await loadVisits(db.client, ORG, { from: String(first.service_planned_date), to: String(first.service_planned_date), planId: sold.plan.id, accessNotes: false }))[0]
    expect((await applyVisitAction(db.client, ORG, String(first.id), { action: 'done' } as never, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    const e = await saveTemplate(db.client, ORG, 'u1', t.template.id, { included_services: [{ ...BEDS, per_year: 4, months: [6, 7, 8, 9] }] })
    if (!e.ok) throw new Error(e.error)
    await applyTemplateToPlans(db.client, ORG, 'u1', t.template.id, { preview: false, now: NOW })
    const after = (await loadVisits(db.client, ORG, { from: String(first.service_planned_date), to: String(first.service_planned_date), planId: sold.plan.id, accessNotes: false }))[0]
    expect(after.services).toEqual(before.services)
  })
})

describe('package rules also come from the stored template', () => {
  it('an edit of a stored package cannot switch it to per visit', () => {
    expect(cleanTemplateInput({ billing_basis: 'per_visit' }, true, { included_services: BRONZE }).ok).toBe(false)
    expect(cleanTemplateInput({ name: 'Renamed' }, true, { included_services: BRONZE })).toMatchObject({ ok: true, value: { billing_basis: 'per_month' } })
  })
})

describe('pauses remove only the paused months', () => {
  const TZ = (iso: string) => iso.slice(0, 10)
  const base = { start_date: '2027-01-01', end_date: '2027-12-31', included_services: BRONZE }
  const hist = [{ action: 'paused', changed_at: '2027-06-01T14:00:00Z' }, { action: 'resumed', changed_at: '2027-08-01T14:00:00Z' }]
  it('paused Jun 1 to Aug 1 then resumed: Jun and Jul are never billed, May and Aug are', () => {
    const pauses = pausePeriodsFromChanges(hist, TZ)
    expect(pauses).toEqual([{ from: '2027-06-01', to: '2027-08-01' }])
    const m = memberMonths({ ...base, status: 'active' }, '2027-01', '2027-12', pauses)
    expect(m).not.toContain('2027-06')
    expect(m).not.toContain('2027-07')
    expect(m).toContain('2027-05')
    expect(m).toContain('2027-08')
    expect(m).toHaveLength(10)
  })
  it('still paused: May stays billed, every month from the pause on drops', () => {
    const pauses = pausePeriodsFromChanges([hist[0]], TZ)
    const m = memberMonths({ ...base, status: 'paused' }, '2027-01', '2027-12', pauses)
    expect(m).toEqual(['2027-01', '2027-02', '2027-03', '2027-04', '2027-05'])
  })
  it('auto-resume closes a pause; a mid-month pause skips only the 1sts it covers; no open pause on a paused plan bills nothing', () => {
    const pauses = pausePeriodsFromChanges([{ action: 'paused', changed_at: '2027-06-10T00:00:00Z' }, { action: 'auto_resumed', changed_at: '2027-07-01T00:00:00Z' }], TZ)
    const m = memberMonths({ ...base, status: 'active' }, '2027-05', '2027-08', pauses)
    expect(m).toEqual(['2027-05', '2027-06', '2027-07', '2027-08']) // Jul 1 is the resume day: billed
    expect(memberMonths({ ...base, status: 'paused' }, '2027-01', '2027-12', [])).toEqual([])
  })
  it('contracted value skips the paused months too', () => {
    const p = { billing_basis: 'per_month', price: 100, previous_price: null, price_starts_on: null, status: 'active', start_date: '2027-01-01', end_date: null, paused_until: null, seasons: [], preferred_weekday: 2, included_services: [MOW], steps: [] } as never
    expect(planContractValue(p, '2027-01-01', '2027-12-31', pausePeriodsFromChanges(hist, TZ)).value).toBe(1000)
  })
  it('uses the company day: paused 11pm local on May 31 skips June; resumed 11pm Jul 31 local bills Aug', () => {
    const ny = (iso: string) => ymdInZone(new Date(iso), 'America/New_York') // EDT, UTC-4
    const pauses = pausePeriodsFromChanges([{ action: 'paused', changed_at: '2027-06-01T03:00:00Z' }, { action: 'resumed', changed_at: '2027-08-01T03:00:00Z' }], ny)
    expect(pauses).toEqual([{ from: '2027-05-31', to: '2027-07-31' }])
    expect(memberMonths({ ...base, status: 'active' }, '2027-04', '2027-09', pauses)).toEqual(['2027-04', '2027-05', '2027-08', '2027-09'])
    // Paused 11pm Jun 30 local (Jul 1 in UTC): July is already paused, June is not.
    const late = pausePeriodsFromChanges([{ action: 'paused', changed_at: '2027-07-01T03:00:00Z' }], ny)
    expect(late).toEqual([{ from: '2027-06-30', to: null }])
    expect(memberMonths({ ...base, status: 'paused' }, '2027-05', '2027-09', late)).toEqual(['2027-05', '2027-06'])
  })
})

describe('change package: upgrade mid-term', () => {
  const GUTTER: IncludedService = { key: 'gutter', name: 'Gutter cleaning', item_id: null, per_year: 2, months: [4, 10] }
  const goldBody = { ...bronzeBody, name: 'Gold', included_services: [{ ...MOW, per_year: 36 }, GUTTER, BEDS], pricing: { ...bronzeBody.pricing, tiers: [{ ...bronzeBody.pricing.tiers[0], price: 249 }] } }
  async function sold() {
    const db = seed()
    const b = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    const g = await saveTemplate(db.client, ORG, 'u1', null, goldBody)
    if (!b.ok || !g.ok) throw new Error('template')
    // An office-named end date (the old behaviour, still reachable per plan): change package must keep it.
    const p = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: b.template.id, property_id: 'p1', start_date: '2027-03-01', end_date: '2028-02-29', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!p.ok) throw new Error(p.error)
    return { db, bronze: b.template, gold: g.template, plan: p.plan }
  }

  it('keeps the term end, old price before the month and new from it, services switch on the 1st, earlier visits untouched, history says so', async () => {
    const { db, gold, plan } = await sold()
    const before = visitsOf(db, plan.id).map((v) => [v.id, v.service_planned_date])
    const r = await changePackage(db.client, ORG, 'u1', plan.id, { templateId: gold.id }, NOW) // default: next month = Apr 2027
    if (!r.ok || 'preview' in r) throw new Error(JSON.stringify(r))
    const p = (await loadServicePlan(db.client, ORG, plan.id))!
    expect(p.end_date).toBe('2028-02-29') // the term does not restart
    expect(p.template_id).toBe(gold.id)
    expect(p.name).toBe('Gold')
    expect(planPriceOn(p, '2027-03-01')).toBe(169)
    expect(planPriceOn(p, '2027-04-01')).toBe(249)
    // Services: Mar still the old list, April on the new one (gutter cleaning only exists from the effective day).
    expect(servicesDueOn(p.included_services, '2027-03-30').some((x) => x.key === 'gutter')).toBe(false)
    const apr = planVisitDates(p, '2027-04-01', '2027-04-30').filter((d) => servicesDueOn(p.included_services, d).some((x) => x.key === 'gutter'))
    expect(apr.length).toBeGreaterThan(0)
    // Visits before April are exactly the ones that were there.
    const after = visitsOf(db, plan.id).filter((v) => String(v.service_planned_date) < '2027-04-01').map((v) => [v.id, v.service_planned_date])
    expect(after).toEqual(before.filter((x) => String(x[1]) < '2027-04-01'))
    // Billing: the member months bill old price, then new price; every month 12 payments Mar..Feb.
    const months = memberMonths(p, '2027-01', '2028-12')
    expect(months).toHaveLength(12)
    const facts: BillingPlanFacts = { id: p.id, name: p.name, billing_basis: 'per_month', price: p.price, previous_price: p.previous_price, price_starts_on: p.price_starts_on, taxable: false, customer_id: 'c1', property_id: 'p1' }
    const { units } = buildBillingUnits([], new Map([[p.id, facts]]), { visitIds: new Set(), planMonths: new Set() }, new Map([[p.id, new Set(months)]]))
    expect(units.map((u) => [u.key.split(':')[2], u.amountCents]).slice(0, 3)).toEqual([['2027-03', 16900], ['2027-04', 24900], ['2027-05', 24900]])
    // History row.
    const rows = db.tables.service_plan_changes as Array<{ changes: Array<{ label: string; old: unknown; new: unknown }> }>
    const line = rows.flatMap((x) => x.changes).find((c) => c.label === 'Package changed')
    expect(line).toMatchObject({ old: 'Bronze', new: 'Gold from Apr 2027' })
  })

  it('preview writes nothing and says old vs new price and months', async () => {
    const { db, gold, plan } = await sold()
    const copy = JSON.stringify(db.tables.service_plans)
    const r = await changePackage(db.client, ORG, 'u1', plan.id, { templateId: gold.id, effectiveMonth: '2027-06', preview: true }, NOW)
    if (!r.ok || !('preview' in r)) throw new Error(JSON.stringify(r))
    expect(r).toMatchObject({ oldPrice: 169, newPrice: 249, effectiveMonth: '2027-06', monthsAtNewPrice: 9, oldName: 'Bronze', newName: 'Gold' })
    expect(JSON.stringify(db.tables.service_plans)).toBe(copy)
  })

  it('refuses: a past month, the same package, a later change already scheduled, a plain plan', async () => {
    const { db, bronze, gold, plan } = await sold()
    expect(await changePackage(db.client, ORG, 'u1', plan.id, { templateId: gold.id, effectiveMonth: '2027-02' }, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(await changePackage(db.client, ORG, 'u1', plan.id, { templateId: bronze.id }, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(await changePackage(db.client, ORG, 'u1', plan.id, { templateId: gold.id, effectiveMonth: '2029-01' }, NOW)).toMatchObject({ ok: false, status: 400 }) // after the term
    const ok = await changePackage(db.client, ORG, 'u1', plan.id, { templateId: gold.id, effectiveMonth: '2027-08' }, NOW)
    expect(ok.ok).toBe(true)
    expect(await changePackage(db.client, ORG, 'u1', plan.id, { templateId: bronze.id, effectiveMonth: '2027-05' }, NOW)).toMatchObject({ ok: false, status: 409 })
  })

  it('a downgrade is the same flow; switchIncluded ends old entries and starts new ones on the same day', () => {
    const out = switchIncluded([MOW], [LEAF], '2027-06-01')
    expect(out).toEqual([{ ...MOW, until: '2027-06-01' }, { ...LEAF, from: '2027-06-01' }])
    expect(servicesDueOn(out, '2027-05-25').map((x) => x.key)).toEqual(['mow']) // before the day: only the old entry
    expect(servicesDueOn(out, '2027-06-08').some((x) => x.key === 'mow')).toBe(false) // from it: only the new
    expect(planPriceOn({ price: 149, previous_price: 249, price_starts_on: '2027-06-01', billing_basis: 'per_month' }, '2027-05-01')).toBe(249)
  })
})

describe('the stored list: cap on entries in force, pruning, never silently empty', () => {
  const mk = (n: number, extra: Partial<IncludedService> = {}): IncludedService[] => Array.from({ length: n }, (_, i) => ({ key: `s${i}`, name: `S${i}`, item_id: null, per_year: 1, months: [3], ...extra }))
  it('30 in force plus stopped ones is valid; 31 in force is not; a list that fails is null (unreadable), never []', () => {
    expect(readIncludedServices([...mk(30), ...mk(20, { until: '2027-04-01' }).map((s, i) => ({ ...s, key: `old${i}` }))])).toHaveLength(50)
    expect(readIncludedServices(mk(31))).toBeNull()
    expect(readIncludedServices([{ name: '', per_year: 1, months: [1] }])).toBeNull()
    expect(readIncludedServices('nope')).toBeNull()
    expect(readIncludedServices(null)).toEqual([])
    expect(readIncludedServices([])).toEqual([])
    expect(readIncludedServices(mk(130, { until: '2027-04-01' }))).toBeNull() // hard ceiling
  })
  it('repeated changes stay bounded: entries stopped on/before today are pruned, later ones stay', () => {
    let list: IncludedService[] = BRONZE
    for (let m = 1; m <= 12; m++) {
      const day = `2027-${String(m).padStart(2, '0')}-01`
      list = switchIncluded(list, m % 2 ? [MOW, LEAF, BEDS] : [BEDS], day, `2027-${String(m).padStart(2, '0')}-15`)
      expect(readIncludedServices(list)).not.toBeNull()
    }
    expect(list.length).toBeLessThanOrEqual(8)
    const out = switchIncluded([{ ...MOW, until: '2027-05-01' }, { ...LEAF, until: '2027-07-01' }], [BEDS], '2027-09-01', '2027-06-01')
    expect(out.map((s) => s.key)).toEqual(['leaf', 'beds'])
  })
  it('a plan whose stored list fails the rule is flagged unreadable: no visits are made from it and a change refuses', async () => {
    const db = seed()
    const t = await saveTemplate(db.client, ORG, 'u1', null, bronzeBody)
    if (!t.ok) throw new Error(t.error)
    const sold = await createServicePlan(db.client, ORG, 'u1', 'c1', { template_id: t.template.id, property_id: 'p1', start_date: '2027-03-01', preferred_weekday: 2, tier_key: 'monthly' }, NOW)
    if (!sold.ok) throw new Error(sold.error)
    ;(db.tables.service_plans as Array<Record<string, unknown>>)[0].included_services = mk(31)
    ;(db.tables.work_orders as Array<Record<string, unknown>>).length = 0
    expect((await loadServicePlan(db.client, ORG, sold.plan.id))?.included_unreadable).toBe(true)
    expect((await ensureServiceVisits(db.client, ORG, { now: NOW })).created).toBe(0)
    expect(await changePackage(db.client, ORG, 'u1', sold.plan.id, { templateId: t.template.id }, NOW)).toMatchObject({ ok: false, status: 503 })
  })
})
