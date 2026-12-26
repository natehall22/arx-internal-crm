/** @jest-environment node */
/** The pay calculator's maths. Every dollar is compared with payroll's own functions, never with a second formula typed here. */
import { buildAdditiveParticipantsForJob, type DerivedCommissionContext } from '@/lib/job-derived-commission-lines'
import { commissionPoolCap } from '@/lib/commission-payroll'
import { computePeriodUnitEarningsFromCounts, extractPeriodUnitComponents } from '@/lib/comp-plan-period-unit-earnings'
import { asksFor, calculatePay, countForGoal, parseTyped, startingInputs, tierStatuses, withCount, PAY_CALC_MAX, type PayCalcInputs, type PayCalcPlan, type PayCalcSetup } from '@/lib/pay-calculator'
import { computeRawCommissionForParticipant, poolKey, resolveAdditiveParticipantAmount, scaleCommissionsToPool } from '@/lib/payroll-export'
import { computeHourlyEarnings } from '@/lib/weekly-payroll/hourly-earnings'

const setup = (plan: Partial<PayCalcPlan> | null, extra: Partial<PayCalcSetup> = {}): PayCalcSetup => ({
  plan: plan ? { id: 'p', plan_type: 'percentage', ...plan } : null,
  overridePercentage: null, hourlyRate: null, overtimeAfterHours: 40, selfGenRatePercent: 0, side: 'closer', recent: null, ...extra,
})
const inp = (x: Partial<PayCalcInputs> = {}): PayCalcInputs => ({ jobs: 4, price: 16500, found: 0, sits: 0, hours: 40, units: {}, ...x })
const closer = setup({ base_percentage: 7 }, { selfGenRatePercent: 6 })

/** What payroll writes for one person's own lines on one job (lib/payroll-period-materialization.ts, step by step). */
function payrollJob(s: PayCalcSetup, base: number, found: boolean, sits = 0, rate: number | null = null) {
  const raw = new Map<string, number>()
  const calc = computeRawCommissionForParticipant({ plan: s.plan!, commissionableAmount: base, periodSits: sits, periodClosingRatePct: rate, overridePercentage: s.overridePercentage })
  raw.set(poolKey('u1', 'sales_rep'), calc.countsTowardPoolCap ? calc.totalAmount : 0)
  const context: DerivedCommissionContext = {
    rateHistory: [{ inspectionRatePercent: 0, managerOverrideRatePercent: 0, selfGenRatePercent: s.selfGenRatePercent, effectiveFrom: '2026-01-01' }],
    inspectorByOpportunity: new Map(), managerAssignments: [], userActiveHistory: [], managementOverlayAssignments: [], managementOverlayPlanVersions: [],
    compAssignments: [{ userId: 'u1', effectiveFrom: '2026-01-01', effectiveTo: null, isManagerPlan: false }],
    selfGenByOpportunity: new Map([['o1', { isSelfGenerated: found, source: 'manual', ownerUserId: 'u1', setterUserId: null }]]),
  }
  const { participants } = buildAdditiveParticipantsForJob({ explicit: [], context, opportunityId: 'o1', setterUserId: null, salespersonId: 'u1', opportunityOwnerUserId: 'u1', saleDate: '2026-12-01' })
  for (const p of participants) raw.set(poolKey(p.userId, p.role), resolveAdditiveParticipantAmount(p, base).amount)
  return Array.from(scaleCommissionsToPool(raw, commissionPoolCap(base)).scaled.values()).reduce((a, b) => a + b, 0)
}

test('the owner’s example: $16,500 pays $1,155, or $2,145 on a job they found', () => {
  const r = calculatePay(closer, inp({ jobs: 4 }))
  expect(r).toMatchObject({ monthly: 4620, yearly: 55440, perJob: 1155, perFoundJob: 2145, weekly: null, rate: '7% a job', foundAdds: '+6%, $990 each', parts: [{ text: '4 jobs × $1,155', amount: 4620 }] })
  expect(calculatePay(closer, inp({ jobs: 4, found: 1 }))).toMatchObject({ monthly: 5610, parts: [{ text: '3 jobs × $1,155 + 1 you found × $2,145', amount: 5610 }] })
  expect(calculatePay(closer, inp({ jobs: 2, found: 2 })).parts[0].text).toBe('2 jobs you found × $2,145')
})

describe('equals payroll for the same jobs', () => {
  const plans: Array<[string, PayCalcSetup]> = [
    ['percentage', closer],
    ['override replaces the plan rate', setup({ base_percentage: 7 }, { overridePercentage: 9.5, selfGenRatePercent: 6 })],
    ['over the pool cap', setup({ base_percentage: 15 }, { selfGenRatePercent: 6 })],
    ['tiered by job size', setup({ plan_type: 'tiered', base_percentage: 5, tiers: [{ min: 0, max: 10000, rate: 5 }, { min: 10000.01, max: null, rate: 8 }] }, { selfGenRatePercent: 6 })],
    ['flat per job', setup({ plan_type: 'flat_rate', flat_amount: 400 }, { selfGenRatePercent: 6 })],
    ['hybrid percent and flat', setup({ plan_type: 'hybrid', hybrid_components: [{ type: 'percentage', rate: 4 }, { type: 'flat_per_job', rate: 150 }] }, { selfGenRatePercent: 6 })],
  ]
  test.each(plans)('%s', (_n, s) => {
    for (const price of [0, 137.77, 9999.99, 10000, 14651, 16500, 250000]) {
      const r = calculatePay(s, inp({ jobs: 5, found: 2, price }))
      expect(r.monthly).toBeCloseTo(3 * payrollJob(s, price, false) + 2 * payrollJob(s, price, true), 2)
    }
  })
  test('the pool cap bites on a found job only', () => {
    const r = calculatePay(plans[2][1], inp())
    expect([r.perJob, r.perFoundJob]).toEqual([2475, 2970]) // 15% fits; 21% is cut to 18%
  })
  test('a flat tier bonus is paid once a month, not per job', () => {
    const s = setup({ base_percentage: 5, volume_bonuses: [{ min_volume: 20, max_volume: 300, bonus_type: 'flat', bonus_value: 500, tier_metric: 'sits' }] }, { side: 'setter' })
    expect(calculatePay(s, inp({ jobs: 4, price: 10000, sits: 20 }))).toMatchObject({ monthly: 2500, parts: [{ text: '4 jobs × $500 + $500 bonus', amount: 2500 }] })
    expect(calculatePay(s, inp({ jobs: 4, price: 10000, sits: 19 })).monthly).toBe(2000)
    expect(calculatePay(s, inp({ jobs: 0, price: 10000, sits: 20 })).monthly).toBe(0)
  })
  test('close-rate tiers', () => {
    const s = setup({ base_percentage: 7, volume_bonuses: [{ min_volume: 30, max_volume: null, bonus_type: 'percentage', bonus_value: 1, tier_metric: 'closing_rate' }] })
    expect(calculatePay(s, inp({ jobs: 4, sits: 12 })).monthly).toBeCloseTo(4 * payrollJob(s, 16500, false, 12, 33.3), 2)
    expect(calculatePay(s, inp({ jobs: 3, sits: 12 })).perJob).toBe(1155)
  })
  test('per-unit pay equals the period unit earnings', () => {
    const plan: PayCalcPlan = { id: 'p', plan_type: 'hybrid', hybrid_components: [{ type: 'hourly', rate: 5 }, { type: 'per_unit', rate: 10, unit_type: 'sit' }, { type: 'per_unit', rate: 5, unit_type: 'sale' }] }
    const s = setup(plan, { hourlyRate: 5, side: 'setter' })
    const units = computePeriodUnitEarningsFromCounts({ components: extractPeriodUnitComponents(plan as never), sitCount: 30, saleCount: 8 }).total
    const r = calculatePay(s, inp({ jobs: 8, sits: 30, hours: 40 }))
    expect(r.yearly).toBeCloseTo(units * 12 + computeHourlyEarnings({ regularHours: 40, overtimeHours: 0, hourlyRate: 5 }).total * 52, 2)
    // One line per part of pay, adding up to the month.
    expect(r.parts).toEqual([{ text: '30 sits × $10', amount: 300 }, { text: '8 sales × $5', amount: 40 }, { text: '40 hours a week × $5', amount: 866.67 }])
    expect(r.monthly).toBeCloseTo(r.parts.reduce((a, p) => a + p.amount, 0), 1)
    expect(asksFor(s)).toMatchObject({ jobs: true, price: false, found: false, sits: true, hours: true })
  })
  test('hourly pays overtime after the company’s own weekly limit', () => {
    const s = setup({ plan_type: 'hourly' }, { hourlyRate: 20 })
    expect(calculatePay(s, inp({ hours: 40 }))).toMatchObject({ weekly: 800, yearly: 41600, rate: '', parts: [{ text: '40 hours × $20', amount: 800 }] })
    expect(calculatePay(s, inp({ hours: 50 })).yearly).toBe(computeHourlyEarnings({ regularHours: 40, overtimeHours: 10, hourlyRate: 20 }).total * 52)
    expect(calculatePay(s, inp({ hours: 50 })).parts).toEqual([{ text: '40 hours × $20', amount: 800 }, { text: '10 overtime × $30', amount: 300 }])
    expect(calculatePay({ ...s, overtimeAfterHours: 0 }, inp({ hours: 50 })).yearly).toBe(52000)
  })
  test('unit plans', () => {
    const s = setup({ plan_type: 'unit_based', unit_rate: 12, unit_type: 'square' })
    expect(asksFor(s)).toMatchObject({ jobs: false, price: false, units: ['square'], driver: { kind: 'unit', unitType: 'square' } })
    expect(calculatePay(s, inp({ units: { square: 25 } }))).toMatchObject({ monthly: 300, weekly: null, parts: [{ text: '25 squares × $12', amount: 300 }] })
  })
})

test('the self-generated line is paid on top of hourly and unit plans too, as payroll does', () => {
  const hourly = setup({ plan_type: 'hourly' }, { hourlyRate: 20, selfGenRatePercent: 6 })
  expect(asksFor(hourly)).toMatchObject({ perSale: false, jobs: false, found: true, driver: { kind: 'hours' } })
  expect(calculatePay(hourly, inp()).weekly).toBe(800) // none found: just the hours
  const r = calculatePay(hourly, inp({ found: 2 }))
  expect(r.parts[0]).toEqual({ text: '2 jobs you found × $990', amount: 2 * payrollJob(hourly, 16500, true) })
  expect(r).toMatchObject({ weekly: null, yearly: 1980 * 12 + 800 * 52, foundAdds: '+6%, $990 each' })
  const unit = setup({ plan_type: 'unit_based', unit_rate: 12, unit_type: 'square' }, { selfGenRatePercent: 6 })
  expect(calculatePay(unit, inp({ found: 1, units: { square: 25 } })).monthly).toBeCloseTo(300 + payrollJob(unit, 16500, true), 2)
  expect(asksFor({ ...hourly, side: 'setter' }).found).toBe(false)
  expect(asksFor(setup({ plan_type: 'hourly' }, { hourlyRate: 20 })).found).toBe(false)
})

test('the rate in words is the plan’s own', () => {
  const rate = (s: PayCalcSetup, x = {}) => calculatePay(s, inp(x)).rate
  expect(rate(setup({ base_percentage: 7 }, { overridePercentage: 9.5 }))).toBe('9.5% a job')
  expect(rate(setup({ plan_type: 'flat_rate', flat_amount: 400 }))).toBe('$400 a job')
  expect(rate(setup({ plan_type: 'hybrid', hybrid_components: [{ type: 'percentage', rate: 4 }, { type: 'flat_per_job', rate: 150 }] }))).toBe('4% + $150 a job')
  expect(rate(setup({ plan_type: 'tiered', tiers: [{ min: 0, max: 10000, rate: 5 }, { min: 10001, max: null, rate: 8 }] }), { price: 9000 })).toBe('5% a job')
  // Cut by the job's pool cap: dollars, because the plan's percent is not what lands.
  expect(rate(setup({ base_percentage: 25 }), { price: 10000 })).toBe('$1,800 a job')
  expect(calculatePay(setup({ base_percentage: 15 }, { selfGenRatePercent: 6 }), inp()).foundAdds).toBe('+$495 each')
})

describe('only asks what the plan uses', () => {
  test('question 4 needs a closer and a rate above 0', () => {
    expect(asksFor(closer).found).toBe(true)
    expect(asksFor(setup({ base_percentage: 8 })).found).toBe(false)
    expect(asksFor({ ...closer, side: 'setter' }).found).toBe(false)
    // …and a count left over in the inputs then pays nothing extra.
    expect(calculatePay(setup({ base_percentage: 8 }), inp({ jobs: 2, found: 2 })).monthly).toBe(2640)
  })
  test('sits only with a tier payroll would pay', () => {
    const tier = (tier_metric: string | null) => ({ base_percentage: 5, volume_bonuses: [{ min_volume: 1, max_volume: null, bonus_type: 'percentage', bonus_value: 1, tier_metric }] })
    expect(asksFor(closer).sits).toBe(false)
    expect(asksFor(setup(tier('sits'))).sits).toBe(true)
    expect(asksFor(setup(tier('volume'))).sits).toBe(false)
    expect(asksFor(setup(tier('closing_rate'), { side: 'setter' })).sits).toBe(false)
  })
  test('a flat plan with only an hourly rate asks hours alone', () => {
    expect(asksFor(setup({ plan_type: 'flat_rate', flat_amount: 0 }, { hourlyRate: 23 }))).toMatchObject({ jobs: false, price: false, found: false, hours: true, driver: { kind: 'hours' } })
  })
  test('no plan, or a plan with no rates, never gives a number', () => {
    expect(asksFor(setup(null)).driver).toBeNull()
    expect(calculatePay(setup(null), inp()).monthly).toBe(0)
    expect(asksFor(setup({ plan_type: 'flat_rate', flat_amount: 0 })).driver).toBeNull()
  })
})

describe('working backwards is the exact inverse', () => {
  const setups: Array<[string, PayCalcSetup, Partial<PayCalcInputs>]> = [
    ['closer', closer, {}],
    ['closer with found jobs', closer, { found: 2 }],
    ['odd cents', setup({ base_percentage: 7.35 }), { price: 14657 }],
    ['close-rate tiers', setup({ base_percentage: 7, volume_bonuses: [{ min_volume: 30, max_volume: null, bonus_type: 'percentage', bonus_value: 2, tier_metric: 'closing_rate' }] }), { sits: 20 }],
    ['units', setup({ plan_type: 'unit_based', unit_rate: 12.5, unit_type: 'window' }), {}],
    ['hourly', setup({ plan_type: 'hourly' }, { hourlyRate: 17.35 }), {}],
  ]
  test.each(setups)('%s', (_n, s, extra) => {
    const inputs = inp(extra)
    const driver = asksFor(s).driver!
    const paid = (n: number) => calculatePay(s, withCount(inputs, driver, n)).monthly
    for (let n = 1; n <= 60; n++) {
      expect(countForGoal(s, inputs, paid(n))).toBe(n)
      expect(countForGoal(s, inputs, paid(n) + 0.01)).toBe(n + 1)
      // The goal box opens on whole dollars: still the same count.
      expect(countForGoal(s, inputs, Math.floor(paid(n)))).toBe(n)
    }
    for (const goal of [1, 999, 5000]) {
      const n = countForGoal(s, inputs, goal)
      if (n === null) continue
      expect(paid(n)).toBeGreaterThanOrEqual(goal)
      if (n > 0) expect(paid(n - 1)).toBeLessThan(goal)
    }
  })
  test('out of reach is null, not a wrong count', () => {
    expect(countForGoal(closer, inp({ price: 0 }), 100)).toBeNull()
    expect(countForGoal(closer, inp({ price: 1 }), PAY_CALC_MAX.goal)).toBeNull()
  })
})

test('zero jobs, blank and huge input', () => {
  expect(calculatePay(closer, inp({ jobs: 0 }))).toMatchObject({ monthly: 0, yearly: 0, parts: [{ text: '0 jobs × $1,155', amount: 0 }] })
  expect(parseTyped('', 99)).toBe(0)
  expect(parseTyped('abc', 99)).toBe(0)
  expect(parseTyped('$16,500.75', PAY_CALC_MAX.price)).toBe(16500)
  expect(parseTyped('-5', 99)).toBe(5)
  expect(parseTyped('99999999999999999999', PAY_CALC_MAX.price)).toBe(PAY_CALC_MAX.price)
  expect(parseTyped('37.5', PAY_CALC_MAX.hours, true)).toBe(37.5)
  expect(parseTyped('1.2.3', 99, true)).toBe(1.2)
  expect(Number.isFinite(calculatePay(closer, inp({ jobs: 999, found: 999, price: PAY_CALC_MAX.price })).yearly)).toBe(true)
})

test('starting numbers: their own, else one plain example', () => {
  expect(startingInputs({ ...closer, recent: { jobs: 7, perMonth: 2, avgPrice: 14700 } })).toMatchObject({ jobs: 2, price: 14700, found: 0 })
  expect(startingInputs(closer)).toMatchObject({ jobs: 1, price: 10000 })
  // Sits that only feed a bonus tier start blank; paid by the sit starts at an example count.
  expect(startingInputs(setup({ plan_type: 'unit_based', unit_rate: 10, unit_type: 'sit' })).sits).toBe(10)
  expect(startingInputs(closer).sits).toBe(0)
})

test('tier words say where they are and what the next one takes, and the next one is true', () => {
  const s = setup({ base_percentage: 7, volume_bonuses: [
    { min_volume: 30, max_volume: 39.9, bonus_type: 'percentage', bonus_value: 1, tier_metric: 'closing_rate' },
    { min_volume: 40, max_volume: null, bonus_type: 'percentage', bonus_value: 2, tier_metric: 'closing_rate' },
  ] })
  expect(tierStatuses(s, inp({ jobs: 4, sits: 12 }))).toEqual([{ now: 'You close 33.3%: +1% on every job', next: 'Close 1 more: +2% on every job' }])
  expect(calculatePay(s, inp({ jobs: 5, sits: 12 })).perJob).toBe(1485)
  expect(tierStatuses(s, inp({ sits: 0 }))[0]).toEqual({ now: 'Add your sits to see your close rate', next: 'Close 30%: +1% on every job' })
  expect(tierStatuses(closer, inp())).toEqual([])
})
