/** @jest-environment node */
/** Crews on Team Coaching: fair by size, words only, and never a "behind" that is just luck. */
import {
  arrowOf,
  bandOf,
  crewCard,
  expectedFor,
  fitHours,
  fitSize,
  MIN_JOBS_TO_JUDGE,
  paceOf,
  riseBeyondChance,
  sizeUnitOf,
  sizeWords,
  standingOf,
  type CrewDay,
  type CrewUnit,
  type Judged,
} from '@/lib/crew-coaching'

const MONTHS = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08']

let seq = 0
function unit(crewId: string, day: string, sqft: number | null, minutes: number, over: Partial<CrewUnit> = {}): CrewUnit {
  return {
    id: `${crewId}|visit|${++seq}`, crewId, day, typeKey: 'lawn|mow', manSeconds: minutes * 60 * 2, onSiteSeconds: minutes * 60, share: 1, problem: null,
    size: sqft ? { unit: 'sqft', value: sqft } : null, estimate: null, noun: 'lawn', sizeName: 'lawn size', placeId: `p${seq}`, place: `${seq} Cedar St`, ...over,
  }
}
/** A month of days with `per` stops each; `min(size)` = minutes on site, `gap` minutes between stops. */
function month(crew: string, m: string, per: number, size: (i: number) => number | null, min: (sqft: number | null) => number, gap = 10, days = 10) {
  const units: CrewUnit[] = []
  const d: CrewDay[] = []
  let i = 0
  for (let k = 0; k < days; k++) {
    const day = `${m}-${String(k + 1).padStart(2, '0')}`
    let on = 0
    for (let j = 0; j < per; j++, i++) {
      const u = unit(crew, day, size(i), min(size(i)))
      units.push(u)
      on += u.onSiteSeconds
    }
    d.push({ crewId: crew, day, dirty: false, onJob: on, between: (per - 1) * gap * 60, other: 1200, stops: per, planned: per + 1, weather: false })
  }
  return { units, days: d }
}
const merge = (...parts: Array<{ units: CrewUnit[]; days: CrewDay[] }>) => ({ units: parts.flatMap((p) => p.units), days: parts.flatMap((p) => p.days) })
/** The usual time: 10 minutes to set up plus 4 a thousand sq ft. */
const usual = (sqft: number | null) => 10 + (4 * (sqft ?? 5000)) / 1000
const sizes = (i: number) => [3000, 6000, 9000, 4000, 12000][i % 5]
const card = (data: { units: CrewUnit[]; days: CrewDay[] }, crew = 'a', self = false) =>
  crewCard({ crew: { id: crew, name: 'Mowing crew 1' }, ...data, returns: new Map(), months: MONTHS, self, addresses: true })

describe('expected time', () => {
  it('learns a set-up part and a per-size part, and needs 20 jobs', () => {
    const samples = Array.from({ length: 30 }, (_, i) => ({ size: sizes(i), hours: (10 + (4 * sizes(i)) / 1000) / 60 }))
    const fit = fitHours(samples)!
    expect(fit.setup * 60).toBeCloseTo(10, 5)
    expect(fit.perUnit * 1000 * 60).toBeCloseTo(4, 5)
    expect(fitHours(samples.slice(0, 19))).toBeNull()
  })
  it('learns from other crews only when two of them have enough; else from its own earlier months', () => {
    const slow = month('a', '2026-08', 4, sizes, (s) => usual(s) * 2)
    const b = month('b', '2026-08', 4, sizes, usual)
    const c = month('c', '2026-08', 4, sizes, usual)
    const two = expectedFor([...slow.units, ...b.units, ...c.units], 'a', '2026-08-01')(slow.units[0])!
    expect(two.basis).toBe('other_crews')
    expect(two.seconds).toBeCloseTo(usual(3000) * 2 * 60, 3)
    // One other crew is not enough: its own earlier months, or nothing.
    expect(expectedFor([...slow.units, ...b.units], 'a', '2026-08-01')(slow.units[0])).toBeNull()
    const past = month('a', '2026-07', 4, sizes, usual)
    const one = expectedFor([...past.units, ...b.units, ...slow.units], 'a', '2026-08-01')(slow.units[0])!
    expect(one.basis).toBe('own_earlier')
    expect(one.seconds).toBeCloseTo(usual(3000) * 2 * 60, 3)
  })
  it('a visit’s estimate is time on site: the same verdict with 1, 2 or 3 people', () => {
    for (const people of [1, 2, 3]) {
      const u = unit('a', '2026-08-01', null, 30, { manSeconds: 30 * 60 * people, estimate: { hours: 0.5, source: 'job', site: true } })
      const e = expectedFor([u], 'a', '2026-08-01')(u)!
      expect(e.seconds / u.manSeconds).toBeCloseTo(1, 9)
    }
  })
  it('takes only a size that belongs to the service, never two unlike ones', () => {
    const house = { noun: 'house', own: true, v: 1 }
    const drive = { noun: 'driveway', own: true, v: 2 }
    const lawn = { noun: 'lawn', own: false, v: 3 }
    expect(fitSize([house, lawn], 'lawn Weekly mowing')).toBe(lawn)
    expect(fitSize([house], 'Weekly mowing')).toBeNull()
    expect(fitSize([house], 'soft wash')).toBe(house)
    expect(fitSize([house, drive], 'House and driveway wash')).toBeNull()
    expect(fitSize([{ noun: null, own: true }], 'Gutter cleaning')).not.toBeNull()
    expect(fitSize([{ noun: null, own: false }], 'Gutter cleaning')).toBeNull()
  })
  it('return visits: two or more, and more than luck', () => {
    expect(riseBeyondChance(1, 40, 0, 120)).toBe(false)
    expect(riseBeyondChance(2, 40, 1, 120)).toBe(false)
    expect(riseBeyondChance(2, 40, 0, 400)).toBe(true)
    expect(riseBeyondChance(6, 40, 0, 40)).toBe(true)
    expect(riseBeyondChance(3, 40, 0, 40)).toBe(false)
  })
  it('falls to the estimate, then to nothing', () => {
    const u = unit('a', '2026-08-01', null, 30, { estimate: { hours: 1.5, source: 'price_book' } })
    expect(expectedFor([u], 'a', '2026-08-01')(u)).toMatchObject({ basis: 'price_book', seconds: 5400 })
  })
  it('reads the size and its words from the service', () => {
    expect(sizeUnitOf('Lawn size (sq ft)')).toEqual({ unit: 'sqft', times: 1 })
    expect(sizeUnitOf('lawn_sqft')).toEqual({ unit: 'sqft', times: 1 })
    expect(sizeUnitOf('Acres')).toEqual({ unit: 'sqft', times: 43560 })
    expect(sizeUnitOf('Stories')).toBeNull()
    expect(sizeWords('Lawn size (sq ft)')).toEqual({ noun: 'lawn', sizeName: 'lawn size' })
    expect(sizeWords('House square footage')).toEqual({ noun: 'house', sizeName: 'house size' })
    expect(sizeWords('Square feet')).toEqual({ noun: null, sizeName: 'size' })
  })
})

describe('fair by size', () => {
  const other = merge(...MONTHS.flatMap((m) => [month('b', m, 4, sizes, usual), month('c', m, 4, sizes, usual)]))
  it('small lawns or large lawns at the usual time are both on pace', () => {
    const small = card(merge(other, month('a', '2026-08', 8, () => 3000, usual)))
    const large = card(merge(other, month('a', '2026-08', 3, () => 12000, usual)))
    expect(small.pace.word).toBe('On pace')
    expect(large.pace.word).toBe('On pace')
    expect(small.pace.time).toBe('22 minutes a lawn. About 22 expected for this size.')
  })
  it('bigger jobs, fewer a day: doing fine', () => {
    const big = (s: number) => () => s
    const c = card(merge(other, month('a', '2026-06', 5, big(5000), usual), month('a', '2026-08', 3, big(12000), usual)))
    expect(c.pace.word).toBe('On pace')
    expect(c.why).toMatch(/^August: 3 lawns a day, June: 5\. The August lawns were \d+% bigger\. For their size this crew was right on pace\.$/)
    expect(c.box!.title).toBe('Keep doing this')
  })
  it('same size jobs, slower on site: behind', () => {
    const c = card(merge(other, month('a', '2026-06', 5, () => 6000, usual), month('a', '2026-08', 3, () => 6000, (s) => usual(s) * 1.5)))
    expect(c.pace.word).toBe('Behind pace')
    expect(c.pace.time).toBe('51 minutes a lawn. About 34 expected for this size.')
    expect(c.arrow).toBe('slower')
    expect(c.why).toBe('August: 3 lawns a day, June: 5. Same size lawns, but each lawn took 17 minutes longer for its size.')
    expect(c.box!.title).toBe('Work on this')
    // One message.
    expect(c.box!.lines).toEqual([expect.stringMatching(/^Each lawn is taking about 17 minutes longer than expected\..*Ride along on one and see where the time goes\.$/)])
  })
  it('same size jobs, more time between stops: says so', () => {
    const c = card(merge(other, month('a', '2026-06', 5, () => 6000, usual, 10), month('a', '2026-08', 4, () => 3000, usual, 70)))
    expect(c.pace.word).toBe('On pace')
    expect(c.why).toContain('more a day between stops')
    expect(c.box!.lines).toHaveLength(1)
    expect(c.box!.lines[0]).toMatch(/about what its size calls for, or less\. One more lawn a day needs about .*a day between stops\. Cutting about .* of that could make room for one more\./)
  })
  it('one crew only: compared with its own earlier months, and says so', () => {
    const c = card(merge(month('a', '2026-06', 5, sizes, usual), month('a', '2026-07', 5, sizes, usual), month('a', '2026-08', 4, sizes, (s) => usual(s) * 1.4)))
    expect(c.pace.word).toBe('Behind pace')
    expect(c.basis).toContain('this crew’s own earlier jobs (fewer than two other crews have enough)')
  })
  it('the schedule is the limit when they finish everything on it', () => {
    const a = month('a', '2026-08', 4, sizes, usual)
    for (const d of a.days) d.planned = 4
    expect(card(merge(other, a)).box!.lines.join(' ')).toContain('The crew isn’t the limit, the schedule is')
  })
  it('no sizes: no words, and says what to add where', () => {
    const c = card(month('a', '2026-08', 2, () => null, () => 30, 10, 7))
    expect(c.pace).toMatchObject({ standing: null, word: 'Not enough to say yet', time: null })
    expect(c.needsSize!.text).toBe('Can’t judge the size yet: add the lawn size to these 14 properties.')
    expect(c.needsSize!.places).toHaveLength(14)
    const without = crewCard({ crew: { id: 'a', name: 'A' }, ...month('a', '2026-08', 2, () => null, () => 30, 10, 7), returns: new Map(), months: MONTHS, self: true })
    expect(without.needsSize).toEqual({ text: c.needsSize!.text, places: [] })
    expect(c.box!.title).toBe('Work on this')
  })
  it('sizes but no history (month one): says what is being waited for, never asks for sizes', () => {
    const c = card(month('a', '2026-08', 4, sizes, usual))
    expect(c.pace).toMatchObject({ standing: null, word: 'Not enough to say yet', note: 'Sizes are in. It takes 20 finished lawns from earlier months to know this crew’s usual time.' })
    expect(c.needsSize).toBeNull()
    expect(c.box).toBeNull()
  })
  it('one or two crews: says each is compared with its own past', () => {
    const data = month('a', '2026-08', 4, sizes, usual)
    const of = (crewCount: number) => crewCard({ crew: { id: 'a', name: 'A' }, ...data, returns: new Map(), months: MONTHS, self: false, crewCount }).ownPast
    expect([of(1), of(2), of(3)]).toEqual(['This crew is compared with its own past.', 'Each crew is compared with its own past, not with the other.', null])
  })
  it('month one: nothing is written under the months before the first', () => {
    expect(card(month('a', '2026-08', 4, sizes, usual)).chart.map((m) => m.size).slice(0, 5)).toEqual([null, null, null, null, null])
  })
  it('one stop a day is one stop', () => {
    const a = month('a', '2026-08', 1, sizes, usual, 10, 12)
    for (const d of a.days) d.planned = 1
    expect(card(merge(other, a)).box!.lines[0]).toContain('about 1 stop a day was on it')
  })
  it('the size is written under a bar only where it changes', () => {
    const data = merge(month('a', '2026-06', 4, () => 5000, usual), month('a', '2026-07', 4, () => 5000, usual), month('a', '2026-08', 4, () => 9000, usual))
    expect(card(data).chart.slice(3).map((m) => m.size)).toEqual(['Average size 5,000 sq ft', null, 'Average size 9,000 sq ft'])
  })
  it(`says nothing under ${MIN_JOBS_TO_JUDGE} jobs with time and size`, () => {
    const c = card(merge(other, month('a', '2026-08', 1, sizes, usual, 10, 9)))
    expect(c.pace.standing).toBeNull()
  })
  it('counts what it left out', () => {
    const a = month('a', '2026-08', 4, sizes, usual)
    a.units[0].problem = 'no_time'
    a.units[1].problem = 'flagged'
    a.units[2].problem = 'running'
    expect(card(merge(other, a)).leftOut).toBe('3 jobs left out in August: 1 no clock time, 1 clock entry needs a look, 1 clock still running.')
  })
  it('never praises a fast month with more return visits', () => {
    const data = merge(other, month('a', '2026-07', 4, sizes, usual), month('a', '2026-08', 4, sizes, (s) => usual(s) * 0.6))
    const fast = card(data)
    expect(fast.pace.word).toBe('Ahead of pace')
    const redo = crewCard({ crew: { id: 'a', name: 'A' }, ...data, returns: new Map([['2026-08', 6]]), months: MONTHS, self: false })
    expect(redo.pace.word).toBe('On pace')
    expect(redo.box!.title).toBe('Work on this')
    expect(redo.box!.lines[0]).toContain('Return visits went up')
    expect(redo.box!.lines).toHaveLength(1)
    const one = crewCard({ crew: { id: 'a', name: 'A' }, ...data, returns: new Map([['2026-08', 1]]), months: MONTHS, self: false })
    expect(one.pace.word).toBe('Ahead of pace')
  })
  it('never shows a letter, points or a percent score, and never says to skip breaks or work longer', () => {
    const data = merge(other, month('a', '2026-06', 5, sizes, usual), month('a', '2026-08', 3, sizes, (s) => usual(s) * 1.6, 60))
    const c = card(data, 'a', true)
    const words = JSON.stringify([c.pace, c.why, c.box, c.basis])
    expect(words).not.toMatch(/skip|longer hours|work later|start earlier|shorter break|lunch|overtime/i)
    expect(JSON.stringify(c.pace)).not.toMatch(/%|\bgrade\b|\bscore\b|"[ABCD]"/)
    expect(card(merge(other, month('a', '2026-08', 6, sizes, usual, 30)), 'a', true).box!.lines.join(' ')).toContain('You spend 2 hr 30 a day between stops')
  })
})

/**
 * Luck, played out: a crew that truly works at the usual time, months of random jobs (each job ±, each DAY ± for weather), a
 * yardstick learned from another crew's random jobs. How often is it wrongly called behind?
 */
describe('more than chance', () => {
  let state = 12345
  const random = () => ((state = (state * 48271) % 2147483647) / 2147483647)
  const normal = () => Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random())
  const noisy = (m: string, crew: string, jobs: number, speed: number) => {
    const out: CrewUnit[] = []
    let dayLuck = 1
    for (let i = 0; i < jobs; i++) {
      if (i % 4 === 0) dayLuck = Math.exp(0.15 * normal() - 0.01125)
      const s = sizes(Math.floor(random() * 5))
      out.push(unit(crew, `${m}-${String(1 + Math.floor(i / 4)).padStart(2, '0')}`, s, usual(s) * speed * dayLuck * Math.exp(0.3 * normal() - 0.045)))
    }
    return out
  }
  const play = (jobs: number, speed: number, runs = 600) => {
    const seen = { ahead: 0, on: 0, behind: 0 }
    let flips = 0
    let arrows = 0
    for (let r = 0; r < runs; r++) {
      const all = [...noisy('2026-07', 'a', jobs, speed), ...noisy('2026-08', 'a', jobs, speed), ...noisy('2026-07', 'b', 80, 1), ...noisy('2026-07', 'c', 80, 1)]
      const expect1 = expectedFor(all, 'a', '2026-08-01')
      const [before, now] = ['2026-07', '2026-08'].map((m) => paceOf(all.filter((u) => u.crewId === 'a' && u.day.startsWith(m)).map((u) => ({ u, e: expect1(u)! }) as Judged)))
      seen[standingOf(now)!]++
      if (standingOf(now) !== standingOf(before)) flips++
      if (arrowOf(now, before) !== 'same') arrows++
    }
    return { behind: seen.behind / runs, ahead: seen.ahead / runs, flips: flips / runs, arrows: arrows / runs }
  }
  it.each([10, 25, 80])('a steady crew with %i jobs a month is rarely called behind, and its words rarely flip', (jobs) => {
    const r = play(jobs, 1)
    expect(r.behind).toBeLessThanOrEqual(0.06)
    expect(r.ahead).toBeLessThanOrEqual(0.06)
    expect(r.flips).toBeLessThanOrEqual(0.15)
    expect(r.arrows).toBeLessThanOrEqual(0.12)
  })
  it('and a crew that really is slow is still seen', () => {
    expect(play(80, 1.35).behind).toBeGreaterThan(0.95)
  })
  it('the bands', () => {
    expect([1.08, 1.079, 0.95, 0.949].map(bandOf)).toEqual(['ahead', 'on', 'on', 'behind'])
  })
})
