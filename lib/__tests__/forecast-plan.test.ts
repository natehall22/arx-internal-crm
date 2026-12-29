import { levers, workBack, workForward, workdays } from '@/lib/forecast-plan'
import { learnFunnel, learnQuotes, type ForecastHistory } from '@/lib/goals-forecast'

const by = (rows: ReturnType<typeof workBack>) => Object.fromEntries(rows.map((r) => [r.stage, r]))

it('works back from the owner\'s own August note: 17 sales at 15%, half fall out, 5% of doors set, 22 days', () => {
  const s = by(workBack({ shape: 'field', dollars: 238_000, averageSale: 14_000, rates: { sitToSale: 0.15, setToSit: 0.5, doorToSet: 0.05 }, workdays: 22 }))
  expect(s.sales.total).toBe(17)
  expect(s.sits.total).toBe(114)
  expect(s.sets.total).toBe(227)
  expect(s.doors.total).toBe(4534)
  expect(s.doors.perDay!).toBeCloseTo(206, 0)
})
it('and forward: 50 doors a day for 22 days', () => {
  expect(workForward({ shape: 'field', perDay: 50, averageSale: 14_000, rates: { sitToSale: 0.15, setToSit: 0.5, doorToSet: 0.05 }, workdays: 22 })).toBeCloseTo(57_750)
})
it('a rate that is not known, or zero, stops the line there; no working days left gives no daily figure', () => {
  const s = by(workBack({ shape: 'field', dollars: 10_000, averageSale: 10_000, rates: { sitToSale: 0.2, setToSit: 0, doorToSet: 0.05 }, workdays: 0 }))
  expect(s.sits).toEqual({ stage: 'sits', total: 5, perDay: null })
  expect(s.sets.total).toBeNull()
  expect(s.doors.total).toBeNull()
  expect(workBack({ shape: 'quotes', dollars: 1, averageSale: null, rates: {}, workdays: 5 }).every((x) => x.total === null)).toBe(true)
  expect(workForward({ shape: 'field', perDay: 5, averageSale: 1, rates: {}, workdays: 5 })).toBeNull()
})
it('counts Monday to Friday, across both clock changes', () => {
  expect(workdays('2026-12-29', '2026-12-31')).toBe(3)
  expect(workdays('2027-01-01', '2027-01-31')).toBe(21)
  expect(workdays('2026-03-02', '2026-03-13')).toBe(10)
  expect(workdays('2026-10-26', '2026-11-06')).toBe(10)
  expect(workdays('2027-01-02', '2027-01-01')).toBe(0)
})
describe('levers', () => {
  const base = { shape: 'field' as const, averageSale: { now: 10_000, best: null }, rates: { doorToSet: 0.05, setToSit: 0.5, sitToSale: 0.2 }, pace: { sales: { now: 0.1, best: null }, doors: { now: 20, best: null }, sets: { now: 1, best: null }, sits: { now: 0.5, best: null } } }
  it('one change at a time, biggest first, each worked out from what is really being done now', () => {
    const l = levers({ ...base, best: { sitToSale: { rate: 0.3, label: 'Apr to Jun' } }, pace: { ...base.pace, doors: { now: 20, best: { perDay: 60, label: 'Jul to Sep' } } } })
    expect(l.map((x) => x.key)).toEqual(['doors', 'sitToSale'])
    expect(l[0].sales).toBeCloseTo(40 * 21 * 0.05 * 0.5 * 0.2)
    expect(l[1].sales).toBeCloseTo(0.5 * 21 * 0.1)
    expect(l[1].dollars).toBeCloseTo(10_500)
  })
  it('already at the best = not a lever; no doors at all in a slow month does not break it', () => {
    expect(levers({ ...base, best: { sitToSale: { rate: 0.2, label: 'x' } } })).toEqual([])
    const none = { now: 0, best: { perDay: 50, label: 'Apr to Jun' } }
    const l = levers({ ...base, best: { doorToSet: { rate: 0.09, label: 'y' } }, pace: { sales: { now: 0, best: null }, doors: none, sets: none, sits: none } })
    expect(l.map((x) => x.key)).toEqual(['doors'])
    expect(Number.isFinite(l[0].dollars)).toBe(true)
  })
  it('a quoting company gets quotes, the approval rate and the average job, never doors', () => {
    const l = levers({ shape: 'quotes', averageSale: { now: 2000, best: { value: 3000, label: 'q' } }, rates: { quoteToSale: 0.4 }, best: { quoteToSale: { rate: 0.6, label: 'q' } }, pace: { sales: { now: 0.4, best: null }, quotes: { now: 1, best: { perDay: 2, label: 'q' } } } })
    expect(l.map((x) => x.key).sort()).toEqual(['averageSale', 'quoteToSale', 'quotes'])
  })
})

describe('the learned rates, now against before', () => {
  const D = 86_400_000
  const asOf = new Date('2026-12-28T17:00:00Z')
  const iso = (ago: number) => new Date(asOf.getTime() - ago * D).toISOString()
  /** `n` inspections in a span of days ago, `won` of them signed. */
  const sits = (tag: string, n: number, won: number, from: number): Pick<ForecastHistory, 'sets' | 'sits' | 'sales'> => ({
    sets: Array.from({ length: n }, (_, i) => ({ at: iso(from + i * 0.1), opportunityId: `${tag}${i}`, leadId: null })),
    sits: Array.from({ length: n }, (_, i) => ({ at: iso(from + i * 0.1), opportunityId: `${tag}${i}`, leadId: null })),
    sales: Array.from({ length: won }, (_, i) => ({ signedAt: iso(from + i * 0.1 - 3), projectCost: 1, opportunityId: `${tag}${i}` })),
  })
  const join = (...h: Pick<ForecastHistory, 'sets' | 'sits' | 'sales'>[]): ForecastHistory => ({ doors: [], payments: [], sets: h.flatMap((x) => x.sets), sits: h.flatMap((x) => x.sits), sales: h.flatMap((x) => x.sales) })
  const step = (h: ForecastHistory, key: string) => learnFunnel(h, asOf, [{ label: 'old', startMs: asOf.getTime() - 220 * D, endMs: asOf.getTime() - 180 * D }]).steps.find((s) => s.key === key)!

  it('says falling when the drop is bigger than chance, "same" when it is not, and names the best stretch', () => {
    const s = step(join(sits('new', 60, 6, 40), sits('old', 60, 30, 200)), 'sitToSale')
    expect(s).toMatchObject({ rate: 0.1, sample: 60, days: 90, before: { rate: 0.5, sample: 60 }, best: { rate: 0.5, label: 'old' }, move: 'down' })
    expect(step(join(sits('new', 30, 6, 40), sits('old', 30, 7, 200)), 'sitToSale').move).toBe('same')
  })
  it('too few = no rate, with how many there were; no doors at all is fine', () => {
    expect(step(join(sits('new', 5, 2, 40)), 'sitToSale')).toMatchObject({ rate: null, sample: 5, before: null, best: null, move: null })
    expect(step(join(), 'doorToSet')).toMatchObject({ rate: null, sample: 0 })
  })
  it('a visit with no result saved is unknown, not a no-show', () => {
    const h = join(sits('a', 20, 0, 40))
    h.sets.push(...Array.from({ length: 20 }, (_, i) => ({ at: iso(41), opportunityId: `u${i}`, leadId: null, noResult: true })))
    expect(step(h, 'setToSit')).toMatchObject({ rate: 1, sample: 20 })
  })
  it('M3: only inspections set at a door count toward doors; a web lead\'s does not', () => {
    const h = join(sits('a', 40, 0, 40))
    h.doors = Array.from({ length: 200 }, () => iso(40))
    h.sets.forEach((s, i) => { s.fromDoor = i < 10 })
    expect(step(h, 'doorToSet').rate).toBeCloseTo(0.05)
  })
  it('quotes: one sent in the last two weeks is still open, not lost', () => {
    const old = Array.from({ length: 20 }, (_, i) => ({ at: iso(30), converted: i < 10 }))
    expect(learnQuotes([...old, ...Array.from({ length: 50 }, () => ({ at: iso(3), converted: false }))], asOf, [])).toMatchObject({ rate: 0.5, sample: 20 })
  })
})
