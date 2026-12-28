import { addDaysYmd } from '@/lib/payroll-week-schedule'
import { lookBack, soldOutlook, type SoldRow } from '@/lib/sold-outlook'

const DEC = { start: '2026-12-01', end: '2026-12-31' }
/** One sale every `every` days from `from` up to and including `to`. */
const steady = (from: string, to: string, every: number, amount: number): SoldRow[] => {
  const out: SoldRow[] = []
  for (let d = from; d <= to; d = addDaysYmd(d, every)) out.push({ day: d, amount, sale: true })
  return out
}

it('mid month: sold so far plus the last 90 days\' pace, inside the range', () => {
  const rows = steady('2026-03-01', '2026-12-10', 5, 10_000)
  const o = soldOutlook(rows, { ...DEC, today: '2026-12-10', dayDone: true })
  expect(o.daysLeft).toBe(21)
  expect(o.pacePerDay).toBeCloseTo(18 * 10_000 / 90)
  expect(o.likely!).toBeCloseTo(o.soFar + 21 * 2000)
  expect(o.low!).toBeLessThanOrEqual(o.likely!)
  expect(o.high!).toBeGreaterThanOrEqual(o.likely!)
})

it('the last days: most short stretches bring nothing, so the likely finish stays where it is and the range shows the chance', () => {
  // One big sale every 20 days: the pace says $2,000 for the last 4 days, but 4 of 5 such stretches brought $0.
  const rows = [...steady('2026-03-01', '2026-12-20', 20, 10_000)]
  const o = soldOutlook(rows, { ...DEC, today: '2026-12-28' })
  expect(o.daysLeft).toBe(3)
  expect(o.likely).toBe(o.soFar)
  expect(o.low).toBe(o.soFar)
  expect(o.high).toBe(o.soFar + 10_000)
})

it('the last day still has today; a finished period is exactly what was sold', () => {
  const rows = steady('2026-03-01', '2026-12-30', 3, 9000)
  expect(soldOutlook(rows, { ...DEC, today: '2026-12-31' })).toMatchObject({ daysLeft: 0 })
  expect(soldOutlook(rows, { ...DEC, today: '2026-12-31' }).high!).toBeGreaterThan(soldOutlook(rows, { ...DEC, today: '2026-12-31' }).soFar)
  const done = soldOutlook(rows, { ...DEC, today: '2027-01-05' })
  expect([done.likely, done.low, done.high]).toEqual([done.soFar, done.soFar, done.soFar])
})

it('says nothing instead of a number: no sales, too few, too short, too far off', () => {
  expect(soldOutlook([], { ...DEC, today: '2026-12-10' })).toMatchObject({ soFar: 0, likely: null, low: null, high: null, bestStretch: null, why: 'few_sales' })
  expect(soldOutlook(steady('2026-06-01', '2026-06-04', 1, 1), { ...DEC, today: '2026-12-10' }).why).toBe('few_sales')
  expect(soldOutlook(steady('2026-11-20', '2026-12-09', 1, 100), { ...DEC, today: '2026-12-10' }).why).toBe('short_history')
  expect(soldOutlook(steady('2026-01-01', '2026-04-09', 3, 100), { start: '2026-01-01', end: '2026-12-31', today: '2026-04-10' }).why).toBe('too_far')
})

it('a change order moves the dollars, down too, and is never one of the sales a guess rests on', () => {
  const rows: SoldRow[] = [{ day: '2026-12-02', amount: 5000, sale: true }, { day: '2026-12-03', amount: -800, sale: false }, ...steady('2026-01-01', '2026-01-04', 1, 0).slice(0, 3), { day: '2026-02-01', amount: 1, sale: false }]
  const o = soldOutlook(rows, { ...DEC, today: '2026-12-05' })
  expect(o.soFar).toBe(4200)
  expect(o.why).toBe('few_sales')
})

it('three dead months: the likely finish is nothing more, not an old pace', () => {
  const rows = steady('2026-01-02', '2026-08-30', 4, 8000)
  expect(soldOutlook(rows, { ...DEC, today: '2026-12-10' })).toMatchObject({ soFar: 0, pacePerDay: 0, likely: 0, low: 0 })
})

it('H1: overlapping stretches are not history: too far to call until the past is three times the time left', () => {
  const rows = steady('2026-08-01', '2027-06-30', 3, 5000)
  const year = { start: '2027-01-01', end: '2027-12-31' }
  // 199 days known, 320 left; then 244 known, 275 left: hundreds of overlapping stretches, not one separate one.
  for (const today of ['2027-02-15', '2027-04-01']) expect(soldOutlook(rows, { ...year, today })).toMatchObject({ likely: null, low: null, high: null, rule: null, why: 'too_far' })
  const quarter = { start: '2027-01-01', end: '2027-03-31' }
  expect(soldOutlook(rows, { ...quarter, today: '2027-01-02' }).why).toBe('too_far') // 155 known, 89 left
  expect(soldOutlook(rows, { ...quarter, today: '2027-02-10' }).likely).not.toBeNull() // 194 known, 50 left
})

it('H1: the pace is never moved to fit the range; the range stretches to hold it', () => {
  // A quiet year, then 90 busy days: the pace is above every past stretch's 90th percentile.
  const rows = [...steady('2026-01-01', '2026-11-15', 15, 1000), ...steady('2026-11-16', '2026-12-05', 1, 20_000)]
  const o = soldOutlook(rows, { ...DEC, today: '2026-12-05', dayDone: true })
  expect(o).toMatchObject({ rule: 'pace', widened: 'up' })
  expect(o.likely!).toBeCloseTo(o.soFar + o.pacePerDay * 26)
  expect(o.high!).toBeGreaterThanOrEqual(o.likely!)
  expect(o.low!).toBeLessThanOrEqual(o.likely!)
})

it('a period that has not started is counted from its own first day', () => {
  const rows = steady('2026-01-01', '2026-12-10', 5, 5000)
  const o = soldOutlook(rows, { start: '2027-01-01', end: '2027-01-31', today: '2026-12-10' })
  expect(o).toMatchObject({ soFar: 0, daysLeft: 31 })
  expect(o.likely!).toBeCloseTo(o.pacePerDay * 31)
})

it('later sales never leak into a look back, and it reports its own misses', () => {
  const rows = steady('2026-01-02', '2026-11-30', 4, 8000)
  const cut = rows.filter((r) => r.day <= '2026-08-10')
  const at = { start: '2026-08-01', end: '2026-08-31', today: '2026-08-10', dayDone: true }
  expect(soldOutlook(rows, at)).toEqual(soldOutlook(cut, at))
})

it('M2: the test runs the rule on screen, the last-week rule included, with as many days left as now', () => {
  const rows = steady('2026-01-02', '2026-11-30', 4, 8000)
  for (const left of [4, 11]) {
    const back = lookBack(rows, '2026-12-05', left)!
    const byHand = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map((m) => {
      const end = addDaysYmd(`${m === '2026-11' ? '2026-12' : `2026-${String(Number(m.slice(5)) + 1).padStart(2, '0')}`}-01`, -1)
      const o = soldOutlook(rows, { start: `${m}-01`, end, today: addDaysYmd(end, -left), dayDone: true })
      expect(o.rule).toBe(left === 4 ? 'middle' : 'pace')
      return Math.abs(o.likely! - rows.filter((r) => r.day.startsWith(m)).reduce((t, r) => t + r.amount, 0))
    })
    expect(back.left).toBe(left)
    expect(back.months).toBeGreaterThanOrEqual(byHand.length)
    if (back.months === byHand.length) expect(back.averageMiss).toBeCloseTo(byHand.reduce((a, b) => a + b, 0) / byHand.length)
  }
  expect(lookBack([], '2026-12-05', 20)).toBeNull()
})
