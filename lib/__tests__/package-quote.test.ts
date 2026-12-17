/** @jest-environment node */
import { packageQuotable, packageQuoteLine, quoteBuilderHref, startingPlan, withOnlyPackage, withStartingLine } from '@/lib/quotes/package-quote'

const on = { servicePlans: true, quoteApproval: true, squaresPricing: false }
const tpl = (over: Record<string, unknown> = {}) => ({ active: true, billing_basis: 'per_month' as const, pricing: { allowCustom: true, tiers: [{ price: 169 }] }, ...over })
const offered = [{ id: 'gold', name: 'Gold', defaultPrice: 169 }, { id: 'noprice', name: 'Free', defaultPrice: null }]

describe('quoteBuilderHref', () => {
  it('always carries the deal, and the package only when given', () => {
    expect(quoteBuilderHref({ opportunityId: 'o1', customerName: 'Pat Lee', customerAddress: '1 Oak St' })).toBe('/proposals/builder?opportunity_id=o1&customer_name=Pat%20Lee&customer_address=1%20Oak%20St')
    expect(quoteBuilderHref({ opportunityId: 'o1', planTemplate: 'gold' })).toContain('&plan_template=gold')
  })
})

describe('packageQuotable (the builder filter + the switches + a price)', () => {
  it('yes for an offered priced package', () => expect(packageQuotable(tpl(), on)).toBe(true))
  it.each([
    ['not offered', tpl({ active: false }), on],
    ['hourly', tpl({ billing_basis: 'per_hour' }), on],
    ['no typed price allowed', tpl({ pricing: { allowCustom: false, tiers: [{ price: 169 }] } }), on],
    ['no price', tpl({ pricing: { allowCustom: true, tiers: [{ price: null }] } }), on],
    ['plans off', tpl(), { ...on, servicePlans: false }],
    ['quote approval off', tpl(), { ...on, quoteApproval: false }],
    ['a company priced from a roof', tpl(), { ...on, squaresPricing: true }],
  ])('no: %s', (_n, t, f) => expect(packageQuotable(t as never, f)).toBe(false))
})

describe('startingPlan (?plan_template=)', () => {
  const run = (over: Record<string, unknown> = {}) => startingPlan({ wanted: 'gold', proposalId: null, offered, startDefault: '2026-12-11', ...over } as never)
  it('no parameter: nothing happens (every other company and ARX unchanged)', () => expect(run({ wanted: null })).toBeNull())
  it('a junk id, or another company’s id (not in the offered list): nothing', () => {
    expect(run({ wanted: 'zzz' })).toBeNull()
    expect(run({ wanted: '../../etc' })).toBeNull()
  })
  it('an existing quote (proposal_id) together with plan_template: nothing', () => expect(run({ proposalId: 'p1' })).toBeNull())
  it('an offered priced plan becomes a line at once with the default start date', () => expect(run()).toEqual({ kind: 'line', template: { id: 'gold', name: 'Gold', description: '' }, price: 169, start: '2026-12-11' }))
  it('no price or no start date: the picker is preselected instead', () => {
    expect(run({ wanted: 'noprice' })).toEqual({ kind: 'picker', templateId: 'noprice', price: '', start: '2026-12-11' })
    expect(run({ startDefault: null })).toEqual({ kind: 'picker', templateId: 'gold', price: '169', start: '' })
  })
  it('the line is added exactly once, however many times the load runs', () => {
    const plan = run() as Extract<ReturnType<typeof startingPlan>, { kind: 'line' }>
    const once = withStartingLine([], plan, 'l1')
    const twice = withStartingLine(once, plan, 'l2')
    expect(twice).toHaveLength(1)
    expect(twice[0]).toMatchObject(packageQuoteLine({ id: 'gold', name: 'Gold' }, 169, '2026-12-11', 'l1'))
    expect(twice[0]).toMatchObject({ line_total: 0, unit_price: 169, plan_start_date: '2026-12-11' })
  })
})

describe('withOnlyPackage (one package per quote)', () => {
  const isPkg = (id: string) => id === 'gold' || id === 'silver'
  it('replaces another package, keeps ordinary plans', () => {
    const out = withOnlyPackage([{ id: 'a', service_plan_template_id: 'silver' }, { id: 'b', service_plan_template_id: 'mow' }], isPkg, { id: 'c', service_plan_template_id: 'gold' })
    expect(out.map((l) => l.id)).toEqual(['b', 'c'])
  })
  it('adds when no package is on the quote', () => {
    expect(withOnlyPackage([], isPkg, { id: 'c', service_plan_template_id: 'gold' })).toHaveLength(1)
  })
})
