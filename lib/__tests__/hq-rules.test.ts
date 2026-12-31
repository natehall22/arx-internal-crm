import { flagsFor, isDay, nextCallOn, parsePrice, priceLabel, setupLabel, type CustomerState, type SetupDays } from '@/lib/hq/rules'

const none: SetupDays = { moved_on: null, set_up_on: null, trained_on: null, first_bill_on: null }
const done: SetupDays = { moved_on: '2026-12-20', set_up_on: '2026-12-22', trained_on: '2026-12-29', first_bill_on: '2027-01-04' }
/** `lately` follows the last day used unless a test says otherwise, as the counts do. */
const state = (card: Partial<NonNullable<CustomerState['card']>> | null, lastUsedOn: string | null = '2027-01-10', people = 3, peopleLately = 0): CustomerState => ({ card: card && { startDate: '2027-01-04', steps: done, madeOn: '2026-12-15', lastCallOn: null, alreadyOn: null, endedOn: null, backOn: null, ...card }, usage: { people, peopleLately, lastUsedOn } })
const kinds = (s: CustomerState, today: string) => flagsFor(s, today).map((f) => f.kind)

describe('the next check-in call', () => {
  it.each([
    ['2027-01-04', null, '2027-02-04'], // Precision's first
    ['2027-01-04', '2026-12-20', '2027-02-04'], // a call before the start does not move it
    ['2027-01-04', '2027-02-06', '2027-03-06'],
    ['2027-01-31', null, '2027-02-28'],
    ['2027-01-04', '2027-12-20', '2028-01-20'], // still in the first 12 months: monthly
    ['2027-01-04', '2028-01-04', '2028-04-04'], // then quarterly
    ['2027-01-04', '2028-04-10', '2028-07-10'],
    [null, '2027-02-06', null],
  ])('start %s, last call %s: %s', (start, last, next) => expect(nextCallOn(start, last, '2026-12-15')).toBe(next))
  it.each([
    ['2026-03-10', null, '2026-12-31', '2027-01-10'], // running for months before its card: the first one after it
    ['2026-03-31', null, '2026-12-31', '2026-12-31'], // due the very day the card was made
    ['2026-01-31', null, '2026-06-01', '2026-06-30'], // the 31st is not lost in a short month
    ['2024-03-10', null, '2026-12-31', '2027-03-10'], // past its first year: quarterly
    ['2026-03-10', '2026-05-01', '2026-12-31', '2027-01-01'], // an old call written down afterwards makes no old debt
  ])('start %s, last call %s, card made %s: %s', (start, last, made, next) => expect(nextCallOn(start, last, made)).toBe(next))
})

describe('what needs us', () => {
  it('a call on its day and after, not the day before; writing it down clears it', () => {
    expect(kinds(state({}), '2027-02-03')).not.toContain('call')
    expect(flagsFor(state({}), '2027-02-04')[0].text).toBe('Check-in call today')
    expect(flagsFor(state({}), '2027-02-05')[0].text).toBe('Check-in call is 1 day late')
    expect(kinds(state({ lastCallOn: '2027-02-05' }), '2027-02-05')).not.toContain('call')
  })
  it('setup is stuck after 7 days without a move, counted from the last step', () => {
    const s = (over: Partial<SetupDays>) => state({ startDate: null, steps: { ...none, ...over } }, null, 0)
    expect(kinds(s({}), '2026-12-21')).toEqual([])
    expect(flagsFor(s({}), '2026-12-22')).toEqual([{ kind: 'setup', text: 'Setup has not moved for 7 days: move their data' }])
    expect(kinds(s({ moved_on: '2026-12-22' }), '2026-12-28')).toEqual([])
  })
  it('started with setup open is said at once; with only the bill left it is the bill that is due, never "not moved"', () => {
    expect(flagsFor(state({ steps: { ...done, trained_on: null, first_bill_on: null } }), '2027-01-04')[0]).toEqual({ kind: 'setup', text: 'Already started, still to do: train their people' })
    const billLeft = state({ steps: { ...done, first_bill_on: null } }, '2027-01-04', 3, 3)
    expect(flagsFor(billLeft, '2027-01-03')).toEqual([])
    expect(flagsFor(billLeft, '2027-01-04')).toEqual([{ kind: 'bill', text: 'First bill is due' }])
    expect(flagsFor(billLeft, '2027-01-06')).toEqual([{ kind: 'bill', text: 'First bill is 2 days late' }])
  })
  it('a company that was already running: one tap, and it is never stuck; undone, the steps are back', () => {
    const running = { steps: none, startDate: null, madeOn: '2026-12-31' }
    expect(kinds(state(running, '2027-01-20', 3, 3), '2027-01-20')).toEqual(['setup'])
    expect(kinds(state({ ...running, alreadyOn: '2026-12-31' }, '2027-01-20', 3, 3), '2027-01-20')).toEqual([])
    expect(setupLabel(state({ ...running, alreadyOn: '2026-12-31' }))).toBe('Done')
  })
  it('quiet is exactly "nobody used it this week", but not while still being set up', () => {
    expect(kinds(state({}, '2027-01-10', 3, 1), '2027-01-17')).toEqual([])
    expect(flagsFor(state({}, '2027-01-10', 3, 0), '2027-01-17')).toEqual([{ kind: 'quiet', text: 'Nobody has used it for 7 days' }])
    expect(kinds(state({ startDate: null, steps: { ...none, moved_on: '2027-01-16' } }, null), '2027-01-17')).toEqual([])
    expect(kinds(state(null, null), '2027-01-17')).toEqual(['quiet'])
    expect(kinds({ card: null, usage: null }, '2027-01-17')).toEqual([])
  })
  it('started, and nobody was ever added', () => {
    expect(flagsFor(state({}, null, 0), '2027-01-04')).toEqual([{ kind: 'quiet', text: 'Nobody has been added to their CRM yet' }])
    expect(kinds(state({ steps: { ...done, first_bill_on: null } }, null, 0), '2027-01-03')).not.toContain('quiet')
  })
  it('left and came back: calls and setup count from the day they came back, not from the last call', () => {
    const back = { startDate: '2026-01-04', lastCallOn: '2026-09-10', backOn: '2027-02-10' }
    expect(flagsFor(state(back, '2027-02-10', 3, 3), '2027-02-10')).toEqual([])
    expect(nextCallOn('2026-01-04', '2026-09-10', '2025-12-15', '2027-02-10')).toBe('2027-05-10') // past its first year: quarterly
    expect(nextCallOn('2026-09-04', '2026-09-10', '2026-08-15', '2027-02-10')).toBe('2027-03-10')
    expect(nextCallOn('2026-09-04', '2027-02-20', '2026-08-15', '2027-02-10')).toBe('2027-03-20') // a call since then leads again
    expect(kinds(state({ ...back, startDate: null, steps: { ...done, first_bill_on: null, trained_on: null } }, '2027-02-10', 3, 3), '2027-02-11')).toEqual([])
  })
  it('no longer a customer: nothing is said about them, whatever is late', () => {
    expect(flagsFor(state({ endedOn: '2027-01-20', steps: none }, null, 0), '2027-06-01')).toEqual([])
  })
})

it('words and typed values', () => {
  expect([setupLabel(state(null)), setupLabel(state({ steps: none })), setupLabel(state({}))]).toEqual(['Not filled in yet', 'Next: move their data', 'Done'])
  expect([priceLabel(null), priceLabel(0), priceLabel(69800), priceLabel(129950)]).toEqual(['No price yet', '$0 a month', '$698 a month', '$1,299.50 a month'])
  expect(['399', '$1,299.50', '', null, '-1', '1e3', 399, '12.345'].map(parsePrice)).toEqual([39900, 129950, null, null, undefined, undefined, undefined, undefined])
  expect(['2027-02-28', '2027-02-29', '2028-02-29', '2027-2-1', null].map(isDay)).toEqual([true, false, true, false, false])
})
