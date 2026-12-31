/** Team Coaching, one person: the one next step, in few words, and the working behind it. */
import { coachCard, incomeSales, salesWithoutSitLine, workOn, type CoachingGoals } from '@/lib/coaching-goal'
import { noStepLine, withoutTeam, type CoachForecast } from '@/lib/coaching-step'

const GOALS: CoachingGoals = { annual_income_goal: 150_000, avg_deal_value: 17_000, close_rate_override: null, stick_rate_override: null, commission_rate_override: null }
const counts = (sets: number, booked: number, sits: number, sales: number) => ({ sets, booked, sits, sales })
/** The owner's own card on Dec 30, 2026, from the live numbers: 12 of 64 sits signed, 5 more sales with no inspection saved, 68 of 120 booked happened, 7 sits in 90 days. */
const OWNER: CoachForecast = {
  kind: 'closer', shape: 'field', words: { sets: 'Sets', sits: 'Sits', visits: 'Inspections' },
  month: { label: 'December 2026', daysLeft: 1, workdays: 1, counts: counts(1, 1, 0, 2), quotes: 0, doors: 0 }, next: { label: 'January 2027', workdays: 21 },
  lately: { days: 90, counts: counts(7, 9, 7, 6), quotes: 0, doors: 0 },
  rates: { setToSit: { rate: 68 / 120, sample: 120 }, sitToSale: { rate: 12 / 64, sample: 64 } }, salesNoSit: 5, salesCounted: 17, noSits: false, sisuGoal: false,
  outlook: { likely: null, high: null, bestStretch: 3 }, best: { sits: { count: 35, label: 'June' }, sets: { count: 20, label: 'June' }, sales: { count: 5, label: 'June' } }, oddSales: { noResult: 1, earlier: 1 },
  sold: { soFar: 45_645, likely: null, low: null, high: null, bestStretch: 40_000, why: 'no_better', tested: null },
  step: null, ahead: null, watch: null, seesTeam: true, same: { sitToSale: ['past'] }, sells: true, newHere: false, ownBooked: 9, fedBySetters: false, teamRates: {}, doneSoFar: 71, unsaved: 0, setsPerWeek: null, compared: ['past'], fewer: null, thin: [], freshForMs: 1, empty: false, goal: null,
}
const card = (f: Partial<CoachForecast> = {}, g: Partial<CoachingGoals> = {}, self = true, rate: number | null = 7) => coachCard({ ...OWNER, ...f }, { ...GOALS, ...g }, rate, self)
const MID = { ...OWNER.month, daysLeft: 17, workdays: 12 }
const AHEAD = { likely: 8, high: 12, bestStretch: 12 }
/** A likely finish of his own is on the card. */
const SOLD = { ...OWNER.sold!, likely: 90_000, high: 150_000, why: null }

const step = (more: object = {}): CoachForecast['step'] => ({ key: 'sitToSale', against: 'team', now: { value: 0.19, sample: 64, days: 180 }, then: { value: 0.4, sample: 100, days: 180 }, gain: { count: 1, of: 'sales', dollars: 12_000 }, ...more })
const NONE = { ...OWNER.lately, counts: counts(0, 0, 0, 0) }

it('the owner\'s card: one number he controls, this week; the chain, the 25% and the 35 sits are in the working', () => {
  const c = card()
  expect(incomeSales(GOALS, 7)).toEqual({ sales: 11, perSale: 1190, income: 150_000 })
  expect([c.title, c.say]).toEqual(['Booked inspections', 'This week: book 2 inspections. You have been averaging 0.7 a week. This is a first step toward the goal.'])
  expect(c.goal).toEqual({ value: '11 sales', note: '9 to go, from the $150,000 income goal below, at $1,190 a sale' })
  // (12 + 5) of (64 + 5) = 24.6%: 45 sits, 79 booked at 68 of 120.
  expect(c.work).toEqual([
    'January: 11 sales takes about 45 sits (11 a week), from about 79 booked inspections.',
    'That uses your 25% close rate, counting 5 sales with no inspection saved.',
    'Lately: 0.5 sits and 0.7 booked inspections a week.',
    'Your best month was 35 sits (June).',
    'Not clearly behind your own past.',
    '1 sale had no inspection result saved; 1 came from an inspection in an earlier month.',
  ])
  const other = card({}, {}, false)
  expect([other.say, ...other.work].join(' ')).not.toMatch(/\byour?\b/i)
})
it('no goal: how it stands, and where to add one; never asked when Sisu has one this viewer may not see', () => {
  const c = card({}, { annual_income_goal: null })
  expect([c.goal, c.say]).toEqual([null, '19% of your sits end in a sale, about the same as before. No team to compare with yet.'])
  expect([c.title, c.task]).toEqual(['Steady', false])
  // The box has said it: the working does not say it again.
  expect(c.work.join(' ')).not.toMatch(/end in a sale|clearly behind|compare/)
  expect(card({ same: { sitToSale: ['past', 'team'] } }, { annual_income_goal: null }).say).toBe('19% of your sits end in a sale, about the same as before and not clearly behind the rest of the team.')
  // Nothing about a team for someone who sees only themselves.
  expect(card({ seesTeam: false, same: { sitToSale: ['own'] } }, { annual_income_goal: null }).say).toBe('19% of your sits end in a sale.')
  // Someone who does not sell is not asked for an income goal.
  expect(card({ sells: false }, { annual_income_goal: null }).work.join(' ')).not.toContain('Add an income goal')
  // Nothing to compare with is said as that, with the week's number.
  expect(card({ compared: [] }, { annual_income_goal: null })).toMatchObject({ title: 'Not enough to compare', task: false, say: 'This week: book 2 inspections. You have been averaging 0.7 a week.' })
  expect(c.work[0]).toMatch(/^Add an income goal/)
  expect(card({ sisuGoal: true }, { annual_income_goal: null }).work.join(' ')).not.toContain('Add an income goal')
  expect(card({}, {}, true, null).goal).toBeNull() // no commission rate: no goal in sales
  expect(coachCard(OWNER, null, null, true).work.join(' ')).not.toContain('No goal') // the form has not loaded yet
})
it('the current month is planned until its last week', () => {
  const at = (workdays: number) => card({ salesNoSit: 0, month: { ...MID, workdays, counts: counts(1, 30, 6, 5) } }).work[0]
  // 6 more sales at 18.75% = 32 sits over 12 working days = 13.3 a week. Far off is no reason to skip the month.
  expect(at(12)).toBe('December: 6 more sales takes about 32 sits (13 a week), from about 57 booked inspections.')
  expect([at(5), at(4)]).toEqual([expect.stringMatching(/^December: 6 more/), expect.stringMatching(/^January: 11 sales/)])
})
it('on track and reached', () => {
  const ahead = { month: { ...MID, counts: counts(0, 0, 9, 7) }, outlook: { likely: 11.4, high: 14, bestStretch: 9 } }
  // Never "On track" where the likely finish was not earned.
  expect(card(ahead).say).toMatch(/^This week/)
  expect(card({ ...ahead, sold: SOLD })).toMatchObject({ title: 'On track', task: false, say: 'On track for 11 sales this month.' })
  expect(card({ month: { ...MID, counts: counts(0, 0, 9, 12) } })).toMatchObject({ title: 'Goal reached', task: false, say: 'Goal reached: 12 sales this month.', goal: { note: expect.stringMatching(/^Reached/) } })
})
it('the week\'s number is one step up from their own pace, never more than the goal needs', () => {
  const pace = (booked: number) => card({ lately: { ...OWNER.lately, counts: counts(7, booked, 7, 6) } }).say
  expect(pace(0)).toBe('This week: book 1 inspection. You have booked none lately. This is a first step toward the goal.')
  expect(pace(13)).toMatch(/^This week: book 2 inspections\. You have been averaging 1 a week\./)
  expect(pace(128)).toMatch(/^This week: book 12 inspections\. You have been averaging 10 a week\./) // a fifth more
  // 79 booked in 21 workdays = 18.8 a week.
  expect(pace(230)).toBe('This week: book 19 inspections. You have been averaging 18 a week. That is what the goal needs.')
  // Within twice their pace the goal's number is worth saying.
  expect(pace(128)).toMatch(/Your goal needs about 11 sits a week, so build up to it\.$/)
  expect(pace(400)).toBe('You average 31 inspections a week. That is enough for the goal. Keep it up.')
})
it('a rate that is clearly behind comes first, goal or not, big gap or small', () => {
  for (const g of [{}, { annual_income_goal: null }]) expect(card({ step: step() }, g)).toMatchObject({ title: 'Close rate', say: '19% of your sits end in a sale. The rest of the team: 40%. Ask to have someone sit in on your next two.' })
  expect(card({ step: step() }, {}, false).say).toBe('19% of sits end in a sale. The rest of the team: 40%. Sit in on their next two inspections and see where the sale stops.')
  expect(card({ step: step({ against: 'past' }) }).say).toBe('19% of your sits end in a sale. Before that: 40%. Ask to have someone sit in on your next two.')
  // Also in a month whose goal is reached. The counts and the dollars are in the working.
  const c = card({ step: step(), month: { ...MID, counts: counts(0, 0, 9, 12) } })
  expect(c.title).toBe('Close rate')
  expect(c.work.join(' ')).toMatch(/12 of 64, last 180 days.*\$12,000/)
})
it('nobody signed in 20 or more: said with the count and a step, never "too early"', () => {
  const zero = (more: Partial<CoachForecast> = {}, self = true) => card({ rates: { ...OWNER.rates, sitToSale: { rate: 0, sample: 34 } }, salesNoSit: 0, ...more }, {}, self)
  expect(zero({ teamRates: { sitToSale: 0.31 } })).toMatchObject({ title: 'Close rate', say: 'None of your 34 sits has signed yet. The rest of the team: 31%. Ask to have someone sit in on your next two.' })
  expect(zero({}, false).say).toBe('None of 34 sits has signed yet. Sit in on their next two inspections and see where the sale stops.')
  expect(zero().work[0]).toBe('None of 34 sits has signed yet. Type a rate below to plan with.')
  expect([zero().say, ...zero().work].join(' ')).not.toMatch(/too early|too few/i)
  // A sale with no sit saved is a sale: there is a rate to plan with.
  expect(zero({ salesNoSit: 2 }).work[0]).toMatch(/^January: 11 sales takes/)
  expect(card({ ...QUOTES, rates: { quoteToSale: { rate: 0, sample: 30 } } }).say).toMatch(/^None of your 30 quotes has been approved yet\./)
})
it('someone new: the first 20, then how many are left; a goal waits', () => {
  const start = { newHere: true, rates: {}, best: {}, compared: [] as [], lately: NONE, empty: true }
  expect(card({ ...start, doneSoFar: 0 })).toMatchObject({ title: 'First 20 sits', say: 'First goal: 20 sits. About 4 a week gets you there in 5 weeks.' })
  expect(card({ ...start, doneSoFar: 0 }, {}, false).say).toBe('First goal: 20 sits. About 4 a week gets them there in 5 weeks.')
  expect(card({ ...start, empty: false, doneSoFar: 9 }, {}, false).say).toBe('9 of their first 20 sits done. 11 to go.')
  expect(card({ ...QUOTES, newHere: true, doneSoFar: 6 }).say).toBe('6 of your first 20 quotes sent. 14 to go.')
  expect(card({ ...SETTER, newHere: true, doneSoFar: 4 }).say).toBe('4 of your first 20 inspections set. 16 to go.')
  expect(card({ newHere: true, doneSoFar: 20 }).say).toMatch(/^This week/)
  // Here for years with few sits is not new; someone whose job it is not is never sent to 20 sits.
  expect(card({ doneSoFar: 7 }).title).toBe('Booked inspections')
  expect(card({ ...start, newHere: false, sells: false, doneSoFar: 0 })).toMatchObject({ title: 'Nothing on record', task: false, rank: 5 })
  // Ten done and none old enough: never "only 0 sits".
  expect(card({ ...start, empty: false, doneSoFar: 10, thin: [{ key: 'sitToSale', sample: 0 }] }).work.join(' ')).toContain('None is old enough to judge yet; a rate takes 20.')
})
it('too few records: the team\'s rate for a viewer who sees the team, and it says so; the typed one; else no made-up number', () => {
  const thin = { rates: { setToSit: { rate: null, sample: 6 }, sitToSale: { rate: null, sample: 8 } }, compared: [] as [] }
  expect(card({ ...thin, teamRates: { sitToSale: 0.25, setToSit: 0.6 } }, {}, false).work.slice(0, 2)).toEqual(['January: 11 sales takes about 44 sits (10 a week), from about 74 booked inspections.', "That uses the team's 25% close rate, and the team's 60% sit rate."])
  expect(card(thin, { close_rate_override: 40 }).work.slice(0, 2)).toEqual(['January: 11 sales takes about 28 sits (6.7 a week).', 'That uses the 40% close rate typed below.'])
  expect(card(thin).work[0]).toBe('Too few sits yet to know your own close rate (8 old enough to judge; it takes 20). Type one below to see what 11 sales a month takes.')
  // A typed rate over their own is used, with their own beside it.
  expect(card({}, { close_rate_override: 73 }).work[1]).toBe('That uses the 73% close rate typed below (your own is about 25%).')
  expect(card({}, { stick_rate_override: 50 }).work[1]).toMatch(/, and the 50% sit rate typed below \(your own is about 57%\)\.$/)
})
/** A setter with 30 set in 90 days; the team's closers sign 3 in 10. Their own 12 of 64 is one closer's work, never used. */
const SETTER: Partial<CoachForecast> = { kind: 'setter', sold: null, oddSales: { noResult: 0, earlier: 0 }, lately: { ...OWNER.lately, counts: counts(30, 30, 15, 3), doors: 900 }, teamRates: { sitToSale: 0.3 } }
it('a setter: Sisu\'s weekly goal first, else worked back with the team\'s close rate; never sits, closing or dollars to work on', () => {
  expect(card({ ...SETTER, setsPerWeek: 8, sisuGoal: true })).toMatchObject({
    title: 'Inspections set', goal: { value: '8 inspections a week', note: 'From Sisu' },
    say: 'This week: set 3 inspections. You have been averaging 2.3 a week. This is a first step toward the goal.',
  })
  // 11 sales at 30% = 37 sits; at 57% = 65 set.
  expect(card(SETTER).work.slice(0, 2)).toEqual(['January: 65 inspections set, about 15 a week.', "That uses the team's 30% close rate and your 57% sit rate."])
  expect(card(SETTER).say).not.toMatch(/clos|sits|\$/)
  // Without a team rate their closer's is still not borrowed.
  expect(card({ ...SETTER, teamRates: {} }).work[0]).toBe('There is no close rate yet to work out how many inspections 11 sales takes.')
  expect(card({ ...SETTER, teamRates: {} }, {}, false).work[0]).toBe('Type a close rate below to see how many inspections 11 sales takes.')
  expect(card({ ...SETTER, teamRates: {} }, { close_rate_override: 40, stick_rate_override: 60 }).work.slice(0, 2)).toEqual(['January: 46 inspections set, about 11 a week.', 'That uses the 40% close rate typed below and the 60% sit rate typed below (your own is about 57%).'])
})
const QUOTES: Partial<CoachForecast> = { shape: 'quotes', words: { sets: 'Estimate visits set', sits: 'Visits done', visits: 'Estimate visits' }, rates: { quoteToSale: { rate: 0.5, sample: 60 } }, lately: { ...OWNER.lately, quotes: 12 }, best: { quotes: { count: 9, label: 'May' } }, oddSales: { noResult: 0, earlier: 0 } }
it('a company that sells by quote: quotes sent, in its own words', () => {
  const c = card(QUOTES)
  expect([c.title, c.say]).toEqual(['Quotes sent', 'This week: send 2 quotes. You have been averaging 0.9 a week. This is a first step toward the goal.'])
  expect(c.work).toEqual(['January: 11 sales takes about 22 quotes sent (5.2 a week).', 'That uses your 50% approval rate.', 'Lately: 0.9 quotes sent a week.', 'Your best month was 9 quotes sent (May).', 'Not clearly behind your own past.'])
  expect([c.say, ...c.work].join(' ')).not.toMatch(/inspection|door|\bsits?\b/i)
  // Under 20 judged quotes: the typed rate stands in, and is said to be typed.
  const few = { ...QUOTES, rates: { quoteToSale: { rate: null, sample: 6 } } }
  expect(card(few, { close_rate_override: 50 }).work[1]).toBe('That uses the 50% approval rate typed below.')
  expect(card(few).work[0]).toBe('Too few quotes yet to know your own approval rate (6 old enough to judge; it takes 20). Type one below to see what 11 sales a month takes.')
})
it('a Sisu goal comes first; its dollars need a deal value, and never reach a viewer without dollars', () => {
  expect(card({ goal: { sales: 6, dollars: null } }).goal).toEqual({ value: '6 sales', note: '4 to go, from Sisu' })
  const money = card({ goal: { sales: null, dollars: 170_000 } })
  expect(money.goal).toEqual({ value: '$170,000', note: '$124,355 to go, from Sisu' })
  expect(money.work[0]).toMatch(/^January: 10 sales takes about 41 sits/)
  expect(card({ goal: { sales: null, dollars: 170_000 } }, { avg_deal_value: null }).work[0]).toMatch(/^Type an average deal value/)
  expect(JSON.stringify(card({ goal: { sales: 6, dollars: null }, sold: null }))).not.toContain('$')
})
it('a goal in dollars is judged in dollars, whatever the number of sales', () => {
  const at = (soFar: number, sales: number, goal: CoachForecast['goal'], more: object = {}) => card({ goal, sold: { ...SOLD, soFar, likely: soFar + 10_000, high: soFar + 60_000, ...more }, month: { ...MID, counts: counts(0, 9, 9, sales) } })
  const a = at(120_000, 10, { sales: null, dollars: 170_000 })
  expect(a.goal).toEqual({ value: '$170,000', note: '$50,000 to go, from Sisu' })
  expect(a.work[0]).toMatch(/^December: 3 more sales/)
  expect(at(60_000, 5, { sales: 5, dollars: 100_000 }).goal!.note).toBe('$40,000 to go, from Sisu')
  // And the other way: the dollars are there with fewer sales than typed.
  expect(at(101_000, 2, { sales: 5, dollars: 100_000 }).say).toBe('Goal reached: $101,000 this month.')
  expect(at(80_000, 2, { sales: 9, dollars: 100_000 }, { likely: 104_000 }).say).toBe('On track for $100,000 this month.')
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
  const both = (sales: number) => card({ goal: { sales, dollars: 100_000 } }, { avg_deal_value: 10_000 }).work[0]
  expect([both(5), both(12)]).toEqual([expect.stringContaining('January: 10 sales takes'), expect.stringContaining('January: 12 sales takes')])
})
/** Sells without inspections: 9 sales in the half year, 7 of them with no sit saved, 3 judged sits. */
const SELF_GEN: Partial<CoachForecast> = { noSits: true, doneSoFar: 3, salesNoSit: 7, salesCounted: 9, rates: { setToSit: { rate: null, sample: 4 }, sitToSale: { rate: null, sample: 3 }, quoteToSale: { rate: null, sample: 6 } }, lately: { ...OWNER.lately, counts: counts(1, 2, 1, 5), quotes: 6 }, best: { sits: { count: 2, label: 'May' }, sales: { count: 4, label: 'May', doors: 0 } }, thin: [], compared: [] }
it('sells without inspections and too few quotes: planned in sales, never in sits, and no rate asked for or made up', () => {
  const c = card(SELF_GEN)
  expect([c.title, c.say, c.how]).toEqual(['Sales', 'This week: ask 2 past customers for a referral. Lately: 1.7 sales a month.', 'Most of your sales come without an inspection, so this plan counts sales.'])
  expect(c.work).toEqual(['January: 11 sales, about 2.6 a week.', 'Lately: 1.7 sales a month.', 'Your best month was 4 sales (May).'])
  expect([c.say, ...c.work].join(' ')).not.toMatch(/\bsits?\b|%|Type|doors/)
  // A manager's page has the team's rates: they are rates for sits, so this plan never borrows them.
  const other = card({ ...SELF_GEN, teamRates: { sitToSale: 0.3, setToSit: 0.8 } }, {}, false)
  expect(other.work).toEqual(['January: 11 sales, about 2.6 a week.', 'Lately: 1.7 sales a month.', 'Their best month was 4 sales (May).'])
  expect([other.say, other.how, ...other.work].join(' ')).not.toMatch(/\byour?\b/i)
})
it('with doors on record the week\'s number is doors, as counted, never turned into sales', () => {
  const c = card({ ...SELF_GEN, lately: { ...SELF_GEN.lately!, doors: 514 }, best: { sales: { count: 4, label: 'May', doors: 310 } } })
  expect([c.title, c.say, c.how]).toEqual(['Doors', 'This week: knock 48 doors. You have been averaging 40 a week.', 'Most of your sales come without an inspection, so this plan counts doors and sales.'])
  expect(c.work).toEqual(['January: 11 sales, about 2.6 a week.', 'Lately: 1.7 sales a month and 40 doors a week.', 'Your best month was 4 sales (May, with 310 doors).'])
})
it('with 20 quotes on record it is planned on quotes, at their own approval rate', () => {
  const c = card({ ...SELF_GEN, rates: { ...SELF_GEN.rates, quoteToSale: { rate: 0.4, sample: 25 } }, best: { quotes: { count: 12, label: 'May' } }, lately: { ...SELF_GEN.lately!, quotes: 26 } })
  expect([c.title, c.how]).toEqual(['Quotes sent', 'Most of your sales come without an inspection, so this plan counts quotes.'])
  expect(c.work.slice(0, 2)).toEqual(['January: 11 sales takes about 28 quotes sent (6.7 a week).', 'That uses your 40% approval rate.'])
})
it('a typed rate is used: on their quotes when there are any, else on sits as it was typed', () => {
  expect(card(SELF_GEN, { close_rate_override: 50 }).work.slice(0, 2)).toEqual([expect.stringContaining('about 22 quotes sent'), 'That uses the 50% approval rate typed below.'])
  expect(card({ ...SELF_GEN, rates: { sitToSale: { rate: null, sample: 3 } } }, { close_rate_override: 50 }).work.slice(0, 2)).toEqual([expect.stringContaining('about 22 sits'), 'That uses the 50% close rate typed below.'])
})
it('no note about missing results for someone who sells without inspections; kept for someone who does them', () => {
  expect(salesWithoutSitLine({ ...OWNER, noSits: true })).toBeNull()
  expect(salesWithoutSitLine(OWNER)).not.toBeNull()
  expect(noStepLine({ ...OWNER, ...SELF_GEN }, true)).toBe('Most of your sales come without an inspection, so there is no close rate to compare.')
})
it('more than a third of the sales with no sit saved: the sits are a range, both ways of counting', () => {
  // 10 of 40 sits signed (25%); 10 more sales with none saved: 20 of 50 (40%). 11 sales = 28 to 44 sits.
  const mix = { rates: { setToSit: { rate: 0.5, sample: 60 }, sitToSale: { rate: 0.25, sample: 40 } }, salesNoSit: 10, salesCounted: 20, best: {} }
  const c = card(mix)
  expect(c.work.slice(0, 2)).toEqual(['January: 11 sales takes about 28 to 44 sits (6.7 to 10 a week), from about 55 to 88 booked inspections.', 'The low number counts 10 sales with no inspection saved; the high one leaves them out.'])
  expect(card({ ...mix, lately: { ...OWNER.lately, counts: counts(7, 110, 60, 6) } }).say).toContain('Your goal needs about 6.7 to 10 sits a week')
  // Exactly a third is not more than a third; a typed rate is one number.
  expect(card({ ...mix, salesCounted: 30 }).work[0]).toMatch(/takes about 28 sits \(/)
  expect(card(mix, { close_rate_override: 50 }).work[0]).toMatch(/takes about 22 sits \(/)
  expect(card({ ...mix, rates: { ...mix.rates, sitToSale: { rate: 0, sample: 30 } } }).work.slice(0, 2)).toEqual([expect.stringMatching(/takes about 44 sits or more \(10 a week\)/), expect.stringMatching(/none of the sits on record has signed\.$/)])
})
it('one true thing they do well, and the results to save, each only when there is one', () => {
  expect([card().good, card().save, card({ unsaved: 2 }).save]).toEqual([null, null, null])
  expect(card({ unsaved: 9 }).save).toBe('Save the result for 9 inspections.')
  // The step itself only for someone with no close rate yet: these may be all that is missing. Otherwise a small line.
  expect(card({ unsaved: 40, rates: { ...OWNER.rates, sitToSale: { rate: null, sample: 8 } } })).toMatchObject({ title: 'Save 40 results', rank: 1, save: null, say: '40 inspections of the last 60 days have no result saved. Your close rate starts with them.' })
  expect(card({ unsaved: 40 })).toMatchObject({ title: 'Booked inspections', save: 'Save the result for 40 inspections.' })
  expect(card({ ahead: { key: 'sitToSale', against: 'team', now: step()!.then, then: step()!.now } }).good).toBe('Going well: 40% of your sits end in a sale, against 19% for the rest of the team.')
  expect(card({ month: { ...MID, counts: counts(0, 0, 9, 7) } }).good).toBe('Going well: 7 sales is your best month in a year.')
})
it('well behind with too few to be sure: whoever coaches them looks once, with why; no goal changes that', () => {
  const watch = { key: 'sitToSale' as const, against: 'team' as const, now: { value: 2 / 34, sample: 34, days: 90 }, then: { value: 0.3, sample: 60, days: 90 } }
  for (const g of [{}, { annual_income_goal: null }]) {
    const c = card({ watch }, g, false)
    expect([c.title, c.say, workOn(c).note, c.rank]).toEqual(['Sit in on one', 'Sit in on one of their next inspections. 2 of 34 signed. Could be chance. Look again at 50.', '2 of 34 signed. Could be chance. Look again at 50.', 2])
    expect(c.work.join(' ')).toContain('6% of sits end in a sale (2 of 34, last 90 days). The rest of the team: 30%')
  }
  // The rep is sent nothing of it.
  const rep = card(withoutTeam({ ...OWNER, watch, compared: ['team', 'past'], same: { sitToSale: ['team', 'past'] } }), { annual_income_goal: null })
  expect([rep.title, rep.say]).toEqual(['Steady', '19% of your sits end in a sale, about the same as before.'])
  expect(JSON.stringify(rep)).not.toMatch(/chance|34|30%|team/)
})
it('every card says its step in about 25 words, and every number has its unit', () => {
  const all = [{}, { step: step() }, { doneSoFar: 3 }, SETTER, QUOTES, SELF_GEN, { lately: NONE }, { rates: { ...OWNER.rates, sitToSale: { rate: 0, sample: 34 } }, teamRates: { sitToSale: 0.3 } }].flatMap((f) => [card(f), card(f, {}, false)])
  for (const c of all) {
    expect(c.say.split(/\s+/).length).toBeLessThanOrEqual(26)
    expect(c.work.join(' ')).not.toMatch(/Lately: [\d.]+(\.( |$)| a week)/)
  }
})
it('the table\'s "Work on" is the card\'s own title', () => {
  for (const f of [{}, { step: step() }, { unsaved: 12 }, { newHere: true, doneSoFar: 9 }, SETTER, QUOTES, SELF_GEN, { compared: [] as [] }]) for (const g of [{}, { annual_income_goal: null }]) {
    const c = card(f, g)
    expect(workOn(c)).toEqual({ label: c.title, task: c.task, rank: c.rank, note: null })
  }
})
it('a closer whose visits setters book is asked for some of their own', () => {
  const fed = { fedBySetters: true, ownBooked: 0 }
  expect(card(fed)).toMatchObject({ title: 'Own inspections', say: 'Book 1 of your own this week: a referral or a past customer. This is a first step toward the goal.' })
  expect(card({ ...fed, ownBooked: 26 }).say).toMatch(/^Book 3 of your own this week/)
  // Nothing behind and no goal: how it stands, not more work.
  expect(card(fed, { annual_income_goal: null }).title).toBe('Steady')
  expect(card({ ...fed, lately: { ...OWNER.lately, counts: counts(7, 400, 200, 20) } })).toMatchObject({ title: 'On pace', task: false })
})
it('a rate typed as a share is asked about and not used', () => {
  const c = card({}, { close_rate_override: 0.3 })
  expect(c.ask).toBe('Close rate is typed as 0.3. Did you mean 30%?')
  expect(c.work[1]).toMatch(/^That uses your 25% close rate/)
  expect(card({}, { stick_rate_override: 0.55 }).ask).toBe('Sit rate is typed as 0.55. Did you mean 55%?')
  expect(card({}, { close_rate_override: 30 }).ask).toBeNull()
})
it('one of anything has its singular', () => {
  const c = card({ month: { ...MID, counts: counts(0, 0, 0, 10) }, rates: { setToSit: { rate: 1, sample: 30 }, sitToSale: { rate: 1, sample: 30 } }, salesNoSit: 0, lately: { ...OWNER.lately, days: 7, counts: counts(1, 1, 1, 1) }, best: { sits: { count: 1, label: 'May' } } })
  expect(c.work.join(' ')).toContain('takes about 1 sit (')
  expect(c.work.join(' ')).toContain('about 1 booked inspection.')
  expect(c.work.join(' ')).toContain('Lately: 1 sit and 1 booked inspection a week. Your best month was 1 sit (May).')
})
