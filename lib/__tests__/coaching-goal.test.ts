/** Team Coaching: what a goal takes, worked back with the person's own rates, and the one gap. */
import { goalPlan, incomeSales, salesWithoutSitLine, type CoachingGoals } from '@/lib/coaching-goal'
import type { CoachForecast } from '@/lib/coaching-step'
import { planNextMonth } from '@/lib/forecast-plan'

const GOALS: CoachingGoals = { annual_income_goal: 150_000, avg_deal_value: 17_000, close_rate_override: null, stick_rate_override: null, commission_rate_override: null }
const counts = (sets: number, booked: number, sits: number, sales: number) => ({ sets, booked, sits, sales })
/** The owner's own card on Dec 30, 2026, from the live numbers: 12 of 64 sits signed, 5 more sales with no inspection saved, 68 of 120 booked happened, 7 sits in 90 days. */
const OWNER: CoachForecast = {
  kind: 'closer', shape: 'field', words: { sets: 'Sets', sits: 'Sits', visits: 'Inspections' },
  month: { label: 'December 2026', daysLeft: 1, workdays: 1, counts: counts(1, 1, 0, 2), quotes: 0 }, next: { label: 'January 2027', workdays: 21 },
  lately: { days: 90, counts: counts(7, 9, 7, 6), quotes: 0, doors: 0 },
  rates: { setToSit: { rate: 68 / 120, sample: 120 }, sitToSale: { rate: 12 / 64, sample: 64 } }, salesNoSit: 5,
  outlook: { likely: null, high: null, bestStretch: 3 }, best: { sits: { count: 35, label: 'June' }, sets: { count: 20, label: 'June' } }, oddSales: { noResult: 1, earlier: 1 },
  sold: { soFar: 45_645, likely: null, low: null, high: null, bestStretch: 40_000, why: 'no_better', tested: null },
  step: null, compared: ['past'], fewer: null, thin: [], freshForMs: 1, empty: false, goal: null,
}
const plan = (f: Partial<CoachForecast> = {}, g: Partial<CoachingGoals> = {}, self = true, rate: number | null = 7) => goalPlan({ ...OWNER, ...f }, { ...GOALS, ...g }, rate, self)
const MID = { ...OWNER.month, daysLeft: 17, workdays: 12 }
const AHEAD = { likely: 8, high: 12, bestStretch: 12 }
/** A likely finish of his own is on the card. */
const SOLD = { ...OWNER.sold!, likely: 90_000, high: 150_000, why: null }

it('the owner\'s card: 2 of 11 is not "nothing behind"; it plans January and names bookings', () => {
  const p = plan()!
  expect(incomeSales(GOALS, 7)).toEqual({ sales: 11, perSale: 1190, income: 150_000 })
  expect(p.row).toEqual({ value: '11 sales', note: '9 to go, from the $150,000 income goal below, at $1,190 a sale' })
  expect([p.state, p.title, p.useStep]).toEqual(['short', 'Booked inspections', false])
  // (12 + 5) of (64 + 5) = 24.6%: 45 sits, 79 booked at 68 of 120.
  expect(p.lines).toEqual([
    'Your best month was 35 sits (June). At that pace you would sell about 8 or 9. Start there, or change the goal.',
    'January: 11 sales takes about 45 sits (11 a week), from about 79 booked inspections. Lately: 0.5. That uses your 25% close rate, counting 5 sales with no inspection saved. The gap is mostly bookings: your own doors, setters and referrals.',
  ])
  expect(p.lines.join(' ')).not.toMatch(/times|not closing/)
  expect(plan({}, {}, false)!.lines.join(' ')).not.toMatch(/\byour?\b/i)
  expect(salesWithoutSitLine(OWNER)).toBe('1 sale had no inspection result saved; 1 came from an inspection in an earlier month.')
})
it('with days left and a reachable goal it plans the rest of THIS month, on what is still missing', () => {
  const p = plan({ salesNoSit: 0, sold: SOLD, month: { ...MID, counts: counts(1, 30, 6, 5) }, outlook: AHEAD, lately: { ...OWNER.lately, counts: counts(7, 60, 40, 15) } })!
  // 6 more sales at 18.75% = 32 sits over 12 working days = 13.3 a week.
  expect(p.lines[1]).toEqual(expect.stringMatching(/^December: 6 more sales takes about 32 sits \(13 a week\), from about 57 booked inspections\. Lately: 3\.1\. That uses your 19% close rate\. The gap/))
})
it('the turn to next month is the Forecast\'s own rule', () => {
  expect([planNextMonth(4, 'possible'), planNextMonth(5, 'possible'), planNextMonth(15, 'out_of_reach'), planNextMonth(15, 'long_shot'), planNextMonth(15, 'unknown')]).toEqual([true, false, true, true, false])
  expect(plan({ month: MID, outlook: { likely: 3, high: 4, bestStretch: 5 } })!.lines[1]).toMatch(/^January/)
})
it('on track, reached, and no goal', () => {
  const ahead = { month: { ...MID, counts: counts(0, 0, 9, 7) }, outlook: { likely: 11.4, high: 14, bestStretch: 9 } }
  // Never beside "No guess".
  expect(plan(ahead)!.state).not.toBe('on_track')
  expect(plan({ ...ahead, sold: SOLD })).toMatchObject({ state: 'on_track', title: null, lines: ['On track for 11 sales this month.'] })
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
  // Already selling 11 a month: nothing is missing, so no step is "the biggest gap".
  expect(plan({ step: step(1), lately: { ...OWNER.lately, counts: counts(7, 9, 7, 36) } })!.useStep).toBe(false)
})
it('too few records: the typed rate, and it says so; without one, no made-up number', () => {
  const thin = { rates: { setToSit: { rate: null, sample: 6 }, sitToSale: { rate: null, sample: 8 } }, compared: [] as [] }
  expect(plan(thin, { close_rate_override: 40 })!.lines[1]).toBe('January: 11 sales takes about 28 sits (6.7 a week). Lately: 0.5. That uses the 40% close rate typed below. The gap is mostly bookings: your own doors, setters and referrals.')
  expect(plan(thin)).toMatchObject({ state: 'no_rate', lines: ['Too few sits yet to know your own close rate (8 of the 20 it takes). Type one below to see what 11 sales a month takes.'] })
  // A typed rate over their own is used, with their own beside it.
  expect(plan({}, { close_rate_override: 73 })!.lines[1]).toMatch(/about 16 sits \(3\.8 a week\), from about \d+ booked inspections\. Lately: 0\.5\. That uses the 73% close rate typed below \(your own is about 25%\)\. The/)
  expect(plan({}, { stick_rate_override: 50 })!.lines[1]).toContain('(11 a week), from about 90 booked inspections. Lately: 0.5. That uses your 25% close rate, counting 5 sales with no inspection saved, and the 50% sit rate typed below. The')
})
it('enough records and not one signed is a known 0%, never "too few"', () => {
  const zero = (sample: number, salesNoSit = 0) => plan({ salesNoSit, rates: { ...OWNER.rates, sitToSale: { rate: 0, sample } } })!
  expect(zero(25)).toMatchObject({ state: 'no_rate', lines: ['None of 25 sits has signed yet. Type a rate below to plan with.'] })
  // A sale with no sit saved is a sale: there is a rate to plan with.
  expect(zero(25, 2).state).toBe('short')
  const quotes = { shape: 'quotes' as const, words: { sets: 'Estimate visits set', sits: 'Visits done', visits: 'Estimate visits' }, rates: { quoteToSale: { rate: 0, sample: 30 } } }
  expect(plan(quotes)!.lines).toEqual(['None of 30 quotes has been approved yet. Type a rate below to plan with.'])
  expect(plan({ kind: 'setter', sold: null, rates: { ...OWNER.rates, setToSit: { rate: 0, sample: 22 } } })!.lines).toEqual(['None of 22 sets has happened yet. Type a rate below to plan with.'])
})
it('nothing lately, or no full month before: said without dividing by it', () => {
  const none = { ...OWNER.lately, counts: counts(0, 0, 0, 0) }
  expect(plan({ lately: none, best: {} })!.lines).toEqual([expect.stringContaining('Lately: 0. That uses')])
  expect(plan({ lately: none })!.lines[0]).toMatch(/^Your best month was 35 sits/)
  expect(plan({ lately: none, best: { sits: { count: 60, label: 'May' } } })!.lines[0]).toBe('Your best month was 60 sits (May). You have done this before.')
})
it('a setter is told in sets and doors, never sits or closing', () => {
  const p = plan({ kind: 'setter', sold: null, rates: { ...OWNER.rates, doorToSet: { rate: 0.03, sample: 900 } }, lately: { ...OWNER.lately, counts: counts(30, 30, 15, 3), doors: 900 } })!
  expect([p.row.value, p.title]).toEqual(['79 sets', 'Sets'])
  expect(p.lines).toEqual(['Your best month was 20 sets (June). Start there, or change the goal.', 'January: 79 sets, about 19 a week. That means about 2,600 doors, about 627 a week. Lately: 2.3 sets and 70 doors a week.'])
  expect(p.lines.join(' ')).not.toMatch(/clos|sits|\$/)
  // Typed rates move the number, so they are named.
  expect(plan({ kind: 'setter', sold: null }, { close_rate_override: 40, stick_rate_override: 60 })!.lines[1]).toBe('January: 46 sets, about 11 a week, from the 40% close rate and 60% sit rate typed below. Lately: 0.5 a week.')
})
it('a company that sells by quote: quotes sent, in its own words', () => {
  const QUOTES: Partial<CoachForecast> = { shape: 'quotes', words: { sets: 'Estimate visits set', sits: 'Visits done', visits: 'Estimate visits' }, rates: { quoteToSale: { rate: 0.5, sample: 60 } }, lately: { ...OWNER.lately, quotes: 12 }, best: { quotes: { count: 9, label: 'May' } } }
  const p = plan(QUOTES)!
  expect(p.title).toBe('Quotes sent')
expect(p.lines).toEqual(['Your best month was 9 quotes sent (May). At that pace you would sell about 4 or 5. Start there, or change the goal.', 'January: 11 sales takes about 22 quotes sent (5.2 a week). Lately: 0.9. That uses your 50% approval rate. The gap is mostly quotes sent.'])
  // Under 20 quotes: the typed close rate stands in, and is said to be typed.
  const few = { ...QUOTES, rates: { quoteToSale: { rate: null, sample: 6 } } }
  expect(plan(few, { close_rate_override: 50 })!.lines[1]).toContain('That uses the 50% approval rate typed below. The')
  expect(plan(few)!.lines).toEqual(['Too few quotes yet to know your own approval rate (6 of the 20 it takes). Type one below to see what 11 sales a month takes.'])
  expect(p.lines.join(' ')).not.toMatch(/inspection|door|\bsits?\b/i)
})
it('a Sisu goal comes first; its dollars need a deal value, and never reach a viewer without dollars', () => {
  expect(plan({ goal: { sales: 6, dollars: null } })!.row).toEqual({ value: '6 sales', note: '4 to go, from Sisu' })
  const money = plan({ goal: { sales: null, dollars: 170_000 } })!
  expect(money.row).toEqual({ value: '$170,000', note: '$124,355 to go, from Sisu' })
  expect(money.lines[1]).toMatch(/^January: 10 sales takes about 41 sits/)
  expect(plan({ goal: { sales: null, dollars: 170_000 } }, { avg_deal_value: null })!.state).toBe('no_rate')
  expect(JSON.stringify(plan({ goal: { sales: 6, dollars: null }, sold: null }))).not.toContain('$')
})
it('a goal in dollars is judged in dollars, whatever the number of sales', () => {
  const at = (soFar: number, sales: number, goal: CoachForecast['goal'], more: object = {}) => plan({ goal, sold: { ...SOLD, soFar, likely: soFar + 10_000, high: soFar + 60_000, ...more }, month: { ...MID, counts: counts(0, 9, 9, sales) } })!
  const a = at(120_000, 10, { sales: null, dollars: 170_000 })
  expect([a.state, a.row]).toEqual(['short', { value: '$170,000', note: '$50,000 to go, from Sisu' }])
  expect(a.lines.join(' ')).toMatch(/December: 3 more sales/)
  const b = at(60_000, 5, { sales: 5, dollars: 100_000 })
  expect([b.state, b.row.note]).toEqual(['short', '$40,000 to go, from Sisu'])
  // And the other way: the dollars are there with fewer sales than typed.
  expect(at(101_000, 2, { sales: 5, dollars: 100_000 })).toMatchObject({ state: 'met', lines: ['Goal reached: $101,000 this month.'] })
  expect(at(80_000, 2, { sales: 9, dollars: 100_000 }, { likely: 104_000 })).toMatchObject({ state: 'on_track', lines: ['On track for $100,000 this month.'] })
})
it('the sales line only when the boxes look wrong', () => {
  const at = (sits: number, noResult: number, earlier: number) => salesWithoutSitLine({ ...OWNER, month: { ...OWNER.month, counts: counts(0, 0, sits, 2) }, oddSales: { noResult, earlier } })
  expect(at(0, 2, 0)).toBe('2 sales had no inspection result saved.')
  expect(at(0, 0, 2)).toBe('2 sales came from an inspection in an earlier month.')
  expect([at(5, 1, 0), at(0, 0, 0)]).toEqual([null, null])
})
it('a computer\'s 5.000000001 is 5 sales, not 6 ($42,600 a year at 7.1% of $10,000)', () => {
  expect(incomeSales({ annual_income_goal: 42_600, avg_deal_value: 10_000, close_rate_override: null, stick_rate_override: null, commission_rate_override: null }, 7.1)).toMatchObject({ sales: 5, perSale: 710 })
  expect(incomeSales({ annual_income_goal: 42_601, avg_deal_value: 10_000, close_rate_override: null, stick_rate_override: null, commission_rate_override: null }, 7.1)).toMatchObject({ sales: 6 })
})
it('a dollar goal beside a smaller sales goal: next month is planned for the dollars', () => {
  const both = (sales: number) => plan({ goal: { sales, dollars: 100_000 } }, { avg_deal_value: 10_000 })!.lines.join(' ')
  expect(both(5)).toContain('January: 10 sales takes')
  expect(both(12)).toContain('January: 12 sales takes')
})
