/** @jest-environment node */
/** The area watcher (lib/gopher/area-watcher.ts): pure rules. Streets and towns follow the demo company's data (Crawfordville, FL). */
import { areaCoverage, areaIsQuiet, areaMessage, doorsWorthIt, streetOf, toldThisWeek, watchAreas, type AreaFinding, type WorkStop } from '@/lib/gopher/area-watcher'
import { addDaysYmd } from '@/lib/service-plans'

const TODAY = '2026-12-23'
const HERE = { lat: 30.176, lng: -84.375 }
/** About 7 miles north. */
const AWAY = { lat: 30.276, lng: -84.375 }

let n = 0
function stop(o: Partial<WorkStop> & { ago?: number; at?: { lat: number; lng: number } | null } = {}): WorkStop {
  n += 1
  const { ago = 3, at = HERE, ...rest } = o
  return {
    kind: 'visit', day: addDaysYmd(TODAY, -ago), done: true, address: `${100 + n} Shadeville Rd, Crawfordville, FL 32327`, fallbackKey: `f${n}`, customerId: `c${n}`,
    point: at ? { lat: at.lat + (n % 5) * 0.0005, lng: at.lng } : null, locatedFrom: at ? 'property' : null,
    neighborhood: null, city: 'Crawfordville', zip: '32327', builderLot: false, jobCategory: null, customerCategory: null, ...rest,
  }
}
const many = (count: number, o: Parameters<typeof stop>[0]) => Array.from({ length: count }, () => stop(o))
/** Homes scattered far apart: each its own town. */
const scattered = (count: number, ago: number) => Array.from({ length: count }, (_, i) => stop({ ago, at: { lat: 31 + i * 0.2, lng: -83 } }))
const look = (stops: WorkStop[]) => watchAreas({ stops, today: TODAY })
const say = (f: AreaFinding) => areaMessage(f, ['marketing']).body
/** The same homes mowed every week, `from` to `to` weeks ago. */
const weekly = (homes: WorkStop[], from: number, to: number) => homes.flatMap((h) => Array.from({ length: to - from + 1 }, (_, i) => ({ ...h, day: addDaysYmd(TODAY, -7 * (from + i) - 2) })))
/** `count` different homes in each earlier 2-week period. */
const eachPeriod = (count: number, o: Parameters<typeof stop>[0] = {}) => [1, 2, 3, 4, 5].flatMap((k) => many(count, { ...o, ago: 14 * k + 3 }))

describe('equal lengths: what is and is not more than usual', () => {
  it('a new cluster is a surge, with its evidence', () => {
    const { findings, nothing } = look([...many(9, {}), ...scattered(6, 5), ...eachPeriod(3), ...scattered(20, 40), ...many(3, { done: false, ago: -4 })])
    expect(nothing).toBeNull()
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ kind: 'surge', name: 'Shadeville Rd, Crawfordville', shortName: 'Shadeville Rd', homes: 9, visits: 9, usualHomes: 3, comingUp: 3, weeks: 2, from: '2026-12-10', to: TODAY })
    expect(say(findings[0])).toBe('9 homes near Shadeville Rd in the last 2 weeks. You usually do about 3. Good time to send marketing here.')
  })
  it('NOTHING CHANGED: the same yards every week are never more than usual', () => {
    const { findings } = look(weekly([...many(10, {}), ...scattered(5, 0)], 0, 11))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ kind: 'steady', homes: 10, usualHomes: 10 })
    expect(areaMessage(findings[0], ['marketing']).title).toBe('Always busy near Shadeville Rd, Crawfordville')
  })
  it('NOTHING CHANGED at a company of one-time jobs: as many NEW homes each period is not more than usual', () => {
    expect(look([...many(6, {}), ...scattered(6, 5), ...eachPeriod(6), ...scattered(30, 40)]).findings.map((f) => [f.kind, f.homes, f.usualHomes])).toEqual([['steady', 6, 6]])
  })
  it('EVERYTHING FELL: from 10 homes to 6 says nothing, even as a big share', () => {
    const area = many(10, {})
    expect(look([...weekly(area.slice(0, 6), 0, 1), ...weekly(area, 2, 11), ...scattered(4, 5), ...weekly(scattered(8, 0), 2, 11)]).findings).toEqual([])
  })
  it('31% now and 30% before is not more than usual; under 30% an unchanged area says nothing', () => {
    const at = (near: number, far: number) => look(weekly([...many(near, {}), ...scattered(far, 0)], 0, 11)).findings.map((f) => [f.kind, f.sharePct])
    expect(at(31, 69)).toEqual([['steady', 31]])
    expect(at(30, 70)).toEqual([['steady', 30]])
    expect(at(29, 71)).toEqual([])
    const before = weekly([...many(30, {}), ...scattered(70, 0)], 2, 11)
    expect(look([...before, ...weekly([...many(31, {}), ...scattered(69, 0)], 0, 1)]).findings.map((f) => f.kind)).toEqual(['steady'])
  })
  it('a big weekly company still hears about a new cluster far under 30% of its work', () => {
    const { findings } = look([...weekly(scattered(200, 0), 0, 11), ...many(30, {})])
    expect(findings.map((f) => [f.kind, f.homes, f.usualHomes, f.sharePct])).toEqual([['surge', 30, 0, 13]])
    expect(say(findings[0])).toMatch(/You usually do none\. Good time/)
  })
  it('just under twice the usual is not a surge; exactly twice is', () => {
    const kinds = (now: number) => look([...many(now, {}), ...scattered(40, 5), ...eachPeriod(5), ...[1, 2, 3, 4, 5].flatMap((k) => scattered(40, 14 * k + 4))]).findings.map((f) => f.kind)
    expect([kinds(9), kinds(10)]).toEqual([[], ['surge']])
  })
  it('SPRING: the whole company got busy again, so no one area is news, new or not', () => {
    expect(look([...many(20, {}), ...scattered(40, 5), ...many(2, { ago: 40 }), ...scattered(6, 40)]).findings).toEqual([])
    // The same cluster while the rest of the work held steady is news.
    expect(look([...many(20, {}), ...weekly(scattered(40, 0), 0, 11)]).findings).toMatchObject([{ kind: 'surge', homes: 20 }])
  })
  it('twice a few by chance is neither more than usual nor always busy', () => {
    expect(look([...many(6, {}), ...scattered(6, 5), ...eachPeriod(2), ...scattered(30, 40)]).findings).toEqual([])
  })
  it('says no more than was counted: one earlier period is named, and "none" is a true zero', () => {
    const f = (o: Partial<AreaFinding>) => say({ ...area, ...o }).split('. ')[1]
    expect(f({ usualHomes: 0.4 })).toBe('You usually do hardly any')
    expect(f({ usualHomes: 0 })).toBe('You usually do none')
    expect(f({ usualHomes: 0, comparedWith: 1, weeks: 7 })).toBe('None in the 7 weeks before')
    expect(f({ usualHomes: 2, comparedWith: 1, weeks: 7 })).toBe('2 in the 7 weeks before')
  })
  it('spread-out work is not a finding; two areas are, more than usual first', () => {
    expect(look([...scattered(12, 5), ...scattered(20, 40)]).nothing).toMatch(/No area stands out/)
    const { findings } = look([...many(6, { at: AWAY, neighborhood: 'Lake Ellen' }), ...many(8, {}), ...eachPeriod(8)])
    expect(findings.map((f) => [f.name, f.homes, f.kind])).toEqual([['Lake Ellen', 6, 'surge'], ['Shadeville Rd, Crawfordville', 8, 'steady']])
  })
  it('periods before the company had any work do not pull its usual number down', () => {
    expect(look(weekly([...many(10, {}), ...scattered(5, 0)], 0, 5)).findings).toMatchObject([{ kind: 'steady', usualHomes: 10 }])
  })
})

describe('a company with few, big jobs', () => {
  /** One roof every 5 days or so, each in its own town, the newest `near` of them close together. */
  const roofer = (near: number) => Array.from({ length: 30 }, (_, i) => stop({ kind: 'job', ago: 2 + i * 5, at: i < near ? HERE : { lat: 31 + i * 0.2, lng: -83 } }))
  it('is looked at back to its last 10 homes; 3 together are enough; the message names the period', () => {
    const { findings } = look(roofer(3))
    expect(findings).toMatchObject([{ kind: 'surge', homes: 3, usualHomes: 0, weeks: 7 }])
    expect(say(findings[0])).toBe('3 homes near Shadeville Rd in the last 7 weeks. None in the 7 weeks before. Good time to send marketing here.')
    expect(look(roofer(2)).findings).toEqual([])
  })
  it('never looks back more than 12 weeks, and compares with the 12 before', () => {
    const slow = Array.from({ length: 12 }, (_, i) => stop({ ago: 3 + i * 14, at: i < 3 ? HERE : { lat: 31 + i * 0.2, lng: -83 } }))
    expect(areaCoverage({ stops: slow, today: TODAY })).toMatchObject({ weeks: 12, recentHomes: 6, earlierHomes: 6 })
    expect(look(slow).findings).toMatchObject([{ homes: 3, weeks: 12 }])
  })
  it('ten homes in two weeks keeps the two weeks and the five-home rule', () => {
    expect(look([...many(4, {}), ...scattered(6, 5), ...scattered(20, 40)]).findings).toEqual([])
  })
})

describe('homes, not visits', () => {
  it('one yard mowed many times is one home', () => {
    const yard = { address: '12 Shadeville Rd, Crawfordville, FL 32327', customerId: 'one' }
    expect(look([...Array.from({ length: 12 }, (_, i) => stop({ ...yard, ago: i })), ...scattered(10, 5), ...scattered(20, 40)]).findings).toEqual([])
  })
  it('a job and its crew row on one day are one visit; the address spelled two ways is one home', () => {
    const extra = [stop({ kind: 'job', address: '9 Oak Street, Crawfordville, FL 32327', customerId: 'x' }), stop({ address: '9 Oak St, Crawfordville, FL 32327, USA', customerId: 'x' })]
    expect(look([...many(9, {}), ...extra, ...scattered(20, 40)]).findings[0]).toMatchObject({ homes: 10, visits: 10 })
  })
  it('one customer with ten homes there counts once', () => {
    expect(look([...many(10, { customerId: 'landlord' }), ...many(3, {}), ...scattered(20, 40)]).findings).toEqual([])
  })
  it("a builder's lots are left out, now and in the comparison", () => {
    const { findings, nothing } = look([...many(20, { builderLot: true }), ...scattered(2, 5), ...many(20, { builderLot: true, ago: 60 })])
    expect(findings).toEqual([])
    expect(nothing).toMatch(/Only 2 homes/)
  })
  it('work not done yet is not recent work', () => {
    expect(look([...many(9, { done: false, ago: -3 }), ...scattered(10, 5), ...scattered(20, 40)]).findings).toEqual([])
  })
})

describe('coverage honesty', () => {
  it('too few recent homes on the map: no suggestion, and why', () => {
    const r = look([...many(4, {}), ...many(41, { at: null }), ...scattered(20, 40)])
    expect(r.findings).toEqual([])
    expect(r.nothing).toMatch(/Only 4 of 45 homes .* have a map location/)
  })
  it('unmapped EARLIER work would make anything look new: no suggestion', () => {
    expect(look([...many(12, {}), ...many(20, { ago: 40, at: null })]).nothing).toMatch(/Only 0 of 20 homes worked at before/)
  })
  it('no earlier work: nothing to compare with', () => {
    expect(look(many(12, {})).nothing).toMatch(/too few to know what is usual/)
  })
  it('a location stored on any record of a home places the home; the source is reported', () => {
    const a = '77 Rehwinkel Rd, Crawfordville, FL 32327'
    const stops = [stop({ address: a, at: null }), stop({ address: a, ago: 100, locatedFrom: 'lead' })]
    expect(areaCoverage({ stops, today: TODAY })).toEqual({ weeks: 12, recentHomes: 1, recentMapped: 1, earlierHomes: 1, earlierMapped: 1, locatedFrom: { lead: 1 } })
  })
})

describe('names', () => {
  const nameOf = (stops: WorkStop[]) => look([...stops, ...scattered(6, 5), ...scattered(20, 40)]).findings[0]?.name
  it('neighborhood, else street and city, else ZIP; never a coordinate', () => {
    expect(nameOf(many(6, { neighborhood: 'Wakulla Gardens' }))).toBe('Wakulla Gardens')
    expect(nameOf(many(6, {}))).toBe('Shadeville Rd, Crawfordville')
    expect(nameOf(Array.from({ length: 6 }, (_, i) => stop({ address: `Parcel ${i} 32327`, city: null })))).toBe('ZIP 32327')
    expect(streetOf('123 Oak St Apt 4, Concord, NC 28027')).toBe('Oak St')
    expect(streetOf('Lot 4, Oak Ridge')).toBeNull()
  })
  it("the city is that street's own, not the area's most common one", () => {
    const line = Array.from({ length: 3 }, (_, i) => stop({ address: `${i + 1} County Line Rd, Sopchoppy, FL`, city: 'Sopchoppy' }))
    const rest = ['Elm', 'Fir', 'Ash', 'Bay', 'Fig'].map((t) => stop({ address: `4 ${t} St, Crawfordville, FL` }))
    expect(nameOf([...line, ...rest])).toBe('County Line Rd, Sopchoppy')
  })
})

const area: AreaFinding = { kind: 'surge', name: 'Shadeville Rd, Crawfordville', shortName: 'Shadeville Rd', center: HERE, radiusMiles: 1, homes: 9, visits: 14, comingUp: 0, usualHomes: 3.2, comparedWith: 5, sharePct: 41, weeks: 2, from: '2026-12-10', to: TODAY, customerIds: [] }

describe('door knocking there', () => {
  it('knocked heavily lately = not worth it', () => {
    expect(doorsWorthIt({ doors: 30, days: 2, people: 1 })).toBe(false)
    expect(doorsWorthIt({ doors: 30, days: 1, people: 2 })).toBe(false)
    expect(doorsWorthIt({ doors: 29, days: 9, people: 9 })).toBe(true)
  })
  it("one rep's single day never silences an area", () => {
    expect(doorsWorthIt({ doors: 500, days: 1, people: 1 })).toBe(true)
  })
  it('the words, the same length for everyone: no money, no percentages', () => {
    expect(areaMessage(area, ['doors'])).toEqual({ title: 'More work than usual near Shadeville Rd, Crawfordville', body: '9 homes near Shadeville Rd in the last 2 weeks. You usually do about 3. Good time to send reps door to door here.' })
    expect(areaMessage(area, ['marketing', 'doors']).body).toMatch(/Good time to send marketing and door-to-door reps here\.$/)
    for (const a of [['marketing'], ['doors'], ['marketing', 'doors']] as const) expect(areaMessage(area, a).body).not.toMatch(/[$%]/)
  })
})

describe('when to say it again', () => {
  const now = new Date('2026-12-23T15:00:00Z')
  const told = (days: number, o = {}) => ({ at: new Date(now.getTime() - days * 86_400_000).toISOString(), center: HERE, radiusMiles: 1, homes: 9, answer: null, ...o })
  it('one a week per person', () => {
    expect(toldThisWeek([told(6)], now)).toBe(true)
    expect(toldThisWeek([told(7)], now)).toBe(false)
  })
  it('the same area stays quiet 60 days unless it grew a lot; another area does not', () => {
    expect(areaIsQuiet(area, [told(30)], now)).toBe(true)
    expect(areaIsQuiet(area, [told(61)], now)).toBe(false)
    expect(areaIsQuiet({ ...area, homes: 14 }, [told(30)], now)).toBe(false)
    expect(areaIsQuiet({ ...area, center: AWAY }, [told(30)], now)).toBe(false)
  })
  it('"Not now" keeps the normal quiet time; "Not useful" three times that, whatever the growth', () => {
    expect(areaIsQuiet({ ...area, homes: 14 }, [told(30, { answer: 'not_now' })], now)).toBe(false)
    expect(areaIsQuiet({ ...area, homes: 90 }, [told(170, { answer: 'not_useful' })], now)).toBe(true)
    expect(areaIsQuiet(area, [told(181, { answer: 'not_useful' })], now)).toBe(false)
  })
})
