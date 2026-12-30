/** Team Coaching: what a goal takes, worked back with the person's own rates, and the one gap. */
import { goalPlan, incomeSales, salesWithoutSitLine, type CoachingGoals } from '@/lib/coaching-goal'
import type { CoachForecast } from '@/lib/coaching-step'
import { planNextMonth } from '@/lib/forecast-plan'

const GOALS: CoachingGoals = { annual_income_goal: 150_000, avg_deal_value: 17_000, working_days_per_week: 5, working_weeks_per_year: 50, close_rate_override: null, stick_rate_override: null, commission_rate_override: null }
const counts = (sets: number, booked: number, sits: number, sales: number) => ({ sets, booked, sits, sales })
/** The owner's own card on Dec 30, 2026, from the live numbers: 12 of 64 sits signed, 68 of 120 booked happened, 7 sits in 90 days. */
const OWNER: CoachForecast = {
  kind: 'closer', shape: 'field', words: { sets: 'Sets', sits: 'Sits', visits: 'Inspections' },
  month: { label: 'December 2026', daysLeft: 1, workdays: 1, counts: counts(1, 1, 0, 2), quotes: 0 }, next: { label: 'January 2027', workdays: 21 },
  lately: { days: 90, counts: counts(7, 9, 7, 6), quotes: 0, doors: 0 },
  rates: { setToSit: { rate: 68 / 120, sample: 120 }, sitToSale: { rate: 12 / 64, sample: 64 } },
  outlook: { likely: 2, high: 3, bestStretch: 3 }, best: { sits: { count: 35, label: 'June' }, sets: { count: 20, label: 'June' } }, oddSales: { noResult: 1, earlier: 1 },
  sold: { soFar: 45_645, likely: null, low: null, high: null, why: 'no_better', tested: null },
  step: null, compared: ['past'], fewer: null, thin: [], freshForMs: 1, empty: false, goal: null,
}
const plan = (f: Partial<CoachForecast> = {}, g: Partial<CoachingGoals> = {}, self = true, rate: number | null = 7) => goalPlan({ ...OWNER, ...f }, { ...GOALS, ...g }, rate, self)
const MID = { ...OWNER.month, daysLeft: 17, workdays: 12 }
const AHEAD = { likely: 8, high: 12, bestStretch: 12 }

it('the owner\'s card: 2 of 11 is not "nothing behind"; it plans January and names bookings', () => {
  const p = plan()!
  expect(incomeSales(GOALS, 7)).toEqual({ sales: 11, perSale: 1190, income: 150_000 })
  expect(p.row).toEqual({ value: '11 sales', note: '9 to go, from the $150,000 income goal below, at $1,190 a sale' })
  expect([p.state, p.title, p.useStep]).toEqual(['short', 'Booked inspections', false])
  expect(p.lines).toEqual([
    'January: 11 sales takes about 59 sits at your 19% close rate, about 14 a week. Lately: 0.5 a week.',
    'That is about 104 booked inspections. The gap is bookings, not closing: they come from your own doors, setters and referrals.',
    'A month like that is about 25 times your pace lately, and your best month in the last year was 35 sits (June). If that is not realistic, change the goal or the plan.',
  ])
  expect(plan({}, {}, false)!.lines.join(' ')).not.toMatch(/\byour?\b/i)
  expect(salesWithoutSitLine(OWNER)).toBe('1 sale had no inspection result saved; 1 came from an inspection in an earlier month.')
})
it('with days left and a reachable goal it plans the rest of THIS month, on what is still missing', () => {
  const p = plan({ month: { ...MID, counts: counts(1, 30, 6, 5) }, outlook: AHEAD, lately: { ...OWNER.lately, counts: counts(7, 60, 40, 15) } })!
  // 6 more sales at 18.75% = 32 sits over 12 working days = 13.3 a week.
  expect(p.lines[0]).toBe('December: 6 more sales takes about 32 sits at your 19% close rate, about 13 a week. Lately: 3.1 a week.')
})
it('the turn to next month is the Forecast\'s own rule', () => {
  expect([planNextMonth(4, 'possible'), planNextMonth(5, 'possible'), planNextMonth(15, 'out_of_reach'), planNextMonth(15, 'long_shot'), planNextMonth(15, 'unknown')]).toEqual([true, false, true, true, false])
  expect(plan({ month: MID, outlook: { likely: 3, high: 4, bestStretch: 5 } })!.lines[0]).toMatch(/^January/)
})
it('on track, reached, and no goal', () => {
  expect(plan({ month: { ...MID, counts: counts(0, 0, 9, 7) }, outlook: { likely: 11.4, high: 14, bestStretch: 9 } })).toMatchObject({ state: 'on_track', title: null, lines: ['On track for 11 sales this month.'] })
  expect(plan({ month: { ...MID, counts: counts(0, 0, 9, 12) } })).toMatchObject({ state: 'met', lines: ['Goal reached: 12 sales this month.'], row: { note: expect.stringMatching(/^Reached/) } })
  expect(plan({}, { annual_income_goal: null })).toBeNull()
  expect(plan({}, {}, true, null)).toBeNull() // no commission rate: no goal in sales
})
it('a pace that is enough for the goal is not called a gap', () => {
  expect(plan({ lately: { ...OWNER.lately, counts: counts(7, 400, 200, 20) } })).toMatchObject({ state: 'enough_pace', title: null })
})
it('a rate that is clearly behind comes first when fixing it closes at least half of what is missing, else bookings', () => {
  const step = (count: number): CoachForecast['step'] => ({ key: 'sitToSale', against: 'team', now: { value: 0.19, sample: 64, days: 180 }, then: { value: 0.4, sample: 100, days: 180 }, gain: { count, of: 'sales', dollars: null } })
  // 11 a month less the 2 a month lately = 9 missing.
  expect(plan({ step: step(4.6) })).toMatchObject({ useStep: true, title: null, lines: ['That is the biggest gap to the goal of 11 sales a month.'] })
  const small = plan({ step: step(1) })!
  expect([small.useStep, small.title]).toEqual([false, 'Booked inspections'])
  expect(small.lines[1]).not.toContain('not closing')
})
it('too few records: the typed rate, and it says so; without one, no made-up number', () => {
  const thin = { rates: { setToSit: { rate: null, sample: 6 }, sitToSale: { rate: null, sample: 8 } }, compared: [] as [] }
  expect(plan(thin, { close_rate_override: 40 })!.lines.slice(0, 2)).toEqual(['January: 11 sales takes about 28 sits at the 40% close rate typed below, about 6.7 a week. Lately: 0.5 a week.', 'The gap is bookings: they come from your own doors, setters and referrals.'])
  expect(plan(thin)).toMatchObject({ state: 'no_rate', lines: ['Too few sits yet to know your own close rate (8 of the 20 it takes). Type one below to see what 11 sales a month takes.'] })
  // A typed rate over their own is used, with their own beside it.
  expect(plan({}, { close_rate_override: 73 })!.lines[0]).toContain('about 16 sits at the 73% close rate typed below (your own is 19%)')
})
it('nothing lately, or no full month before: said without dividing by it', () => {
  expect(plan({ lately: { ...OWNER.lately, counts: counts(0, 0, 0, 0) }, best: {} })!.lines[2]).toBe('If that is not realistic, change the goal or the plan.')
  expect(plan({ lately: { ...OWNER.lately, counts: counts(0, 0, 0, 0) } })!.lines[2]).toMatch(/^You have had none lately, and your best month/)
})
it('a setter is told in sets and doors, never sits or closing', () => {
  const p = plan({ kind: 'setter', sold: null, rates: { ...OWNER.rates, doorToSet: { rate: 0.03, sample: 900 } }, lately: { ...OWNER.lately, counts: counts(30, 30, 15, 3), doors: 900 } })!
  expect([p.count, p.title]).toEqual([104, 'Sets'])
  expect(p.lines[0]).toBe('January: 104 sets, about 25 a week. Lately: 2.3 a week.')
  expect(p.lines[1]).toBe('That is about 3,500 doors, about 825 a week. Lately: 70 a week.')
  expect(p.lines.join(' ')).not.toMatch(/clos|sits|\$/)
})
it('a company that sells by quote: quotes sent, in its own words', () => {
  const p = plan({ shape: 'quotes', words: { sets: 'Estimate visits set', sits: 'Visits done', visits: 'Estimate visits' }, rates: { quoteToSale: { rate: 0.5, sample: 60 } }, lately: { ...OWNER.lately, quotes: 12 }, best: { quotes: { count: 9, label: 'May' } } })!
  expect(p.title).toBe('Quotes sent')
  expect(p.lines.slice(0, 2)).toEqual(['January: 11 sales takes about 22 quotes sent at your 50% approval rate, about 5.2 a week. Lately: 0.9 a week.', 'The gap is quotes sent, not approvals.'])
  expect(p.lines.join(' ')).not.toMatch(/inspection|door|\bsits?\b/i)
})
it('a Sisu goal comes first; its dollars need a deal value, and never reach a viewer without dollars', () => {
  expect(plan({ goal: { sales: 6, dollars: null } })!.row).toEqual({ value: '6 sales', note: '4 to go, from Sisu' })
  const money = plan({ goal: { sales: null, dollars: 170_000 } })!
  expect(money.row).toEqual({ value: '$170,000', note: '$124,355 to go, from Sisu' })
  expect(money.lines[0]).toMatch(/^January: 10 sales takes about 54 sits/)
  expect(plan({ goal: { sales: null, dollars: 170_000 } }, { avg_deal_value: null })!.state).toBe('no_rate')
  expect(JSON.stringify(plan({ goal: { sales: 6, dollars: null }, sold: null }))).not.toContain('$')
})
it('the sales line only when the boxes look wrong', () => {
  const at = (sits: number, noResult: number, earlier: number) => salesWithoutSitLine({ ...OWNER, month: { ...OWNER.month, counts: counts(0, 0, sits, 2) }, oddSales: { noResult, earlier } })
  expect(at(0, 2, 0)).toBe('2 sales had no inspection result saved.')
  expect(at(0, 0, 2)).toBe('2 sales came from an inspection in an earlier month.')
  expect([at(5, 1, 0), at(0, 0, 0)]).toEqual([null, null])
})
