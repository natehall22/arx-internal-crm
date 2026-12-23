/** @jest-environment node */
/** The area watcher (lib/gopher/area-watcher.ts): pure rules. Streets and towns follow the demo company's data (Crawfordville, FL). */
import { areaCoverage, areaIsQuiet, areaMessage, areaWindow, doorsWorthIt, streetOf, toldThisWeek, watchAreas, type AreaFinding, type WorkStop } from '@/lib/gopher/area-watcher'
import { parseGopherPatch, readGopherSettings } from '@/lib/gopher/settings'
import { addDaysYmd } from '@/lib/service-plans'

const S = readGopherSettings(null)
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
const look = (stops: WorkStop[], s = S) => watchAreas({ stops, today: TODAY }, s)

describe('surge and steady', () => {
  it('a new cluster against scattered earlier work is a surge, with its evidence', () => {
    const { findings, nothing } = look([...many(9, {}), ...scattered(6, 5), ...scattered(20, 40), ...many(2, { ago: 40 }), ...many(3, { done: false, ago: -4 })])
    expect(nothing).toBeNull()
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ kind: 'surge', name: 'Shadeville Rd, Crawfordville', homes: 9, visits: 9, comingUp: 3, sharePct: 60, usualSharePct: 9, from: '2026-12-10', to: TODAY })
  })
  it('the same share all along is steady, and says so', () => {
    const { findings } = look([...many(8, {}), ...scattered(4, 5), ...many(8, { ago: 30 }), ...many(8, { ago: 70 }), ...scattered(8, 40)])
    expect(findings[0].kind).toBe('steady')
    expect(areaMessage(findings[0], ['marketing'], null, S).body).toMatch(/busy area for the last 10 weeks too \(67%\)/)
  })
  it('spread-out work, and an area below the share, are not findings', () => {
    expect(look([...scattered(12, 5), ...scattered(20, 40)]).nothing).toMatch(/No area stands out/)
    expect(look([...many(5, {}), ...scattered(20, 5), ...scattered(20, 40)]).findings).toEqual([])
  })
  it('two busy areas are two findings, biggest first', () => {
    const { findings } = look([...many(6, { at: AWAY, neighborhood: 'Lake Ellen' }), ...many(8, {}), ...scattered(20, 40)])
    expect(findings.map((f) => [f.name, f.homes])).toEqual([['Shadeville Rd, Crawfordville', 8], ['Lake Ellen', 6]])
  })
  it('an area quieter than before and not busy all along is not a finding', () => {
    expect(look([...many(5, {}), ...scattered(10, 5), ...many(20, { ago: 30 }), ...scattered(10, 40)]).findings).toEqual([])
  })
})

describe('homes, not visits', () => {
  it('one yard mowed many times is one home', () => {
    const yard = { address: '12 Shadeville Rd, Crawfordville, FL 32327', customerId: 'one' }
    expect(look([...Array.from({ length: 12 }, (_, i) => stop({ ...yard, ago: i })), ...scattered(6, 5), ...scattered(20, 40)]).findings).toEqual([])
  })
  it('a job and its crew row on one day are one visit; the address spelled two ways is one home', () => {
    const extra = [stop({ kind: 'job', address: '9 Oak Street, Crawfordville, FL 32327', customerId: 'x' }), stop({ address: '9 Oak St, Crawfordville, FL 32327, USA', customerId: 'x' })]
    expect(look([...many(5, {}), ...extra, ...scattered(20, 40)]).findings[0]).toMatchObject({ homes: 6, visits: 6 })
  })
  it('one customer with ten homes there counts once', () => {
    expect(look([...many(10, { customerId: 'landlord' }), ...many(3, {}), ...scattered(20, 40)]).findings).toEqual([])
  })
  it("a builder's lots are left out, now and in the comparison", () => {
    const { findings, nothing } = look([...many(20, { builderLot: true }), ...scattered(4, 5), ...scattered(20, 40)])
    expect(findings).toEqual([])
    expect(nothing).toMatch(/Only 4 homes/)
  })
  it('work not done yet, and work from before the window, are not recent work', () => {
    expect(look([...many(9, { done: false, ago: -3 }), ...scattered(6, 5), ...scattered(20, 40)]).findings).toEqual([])
    expect(areaWindow(TODAY, S)).toEqual({ from: '2026-12-10', to: TODAY, earlierFrom: '2026-10-01' })
  })
})

describe('coverage honesty', () => {
  it('too few recent homes on the map: no suggestion, and why', () => {
    const r = look([...many(4, {}), ...many(41, { at: null }), ...scattered(20, 40)])
    expect(r.findings).toEqual([])
    expect(r.nothing).toMatch(/Only 4 of 45 homes .* have a map location/)
  })
  it('unmapped EARLIER work would make anything look new: no suggestion', () => {
    expect(look([...many(9, {}), ...many(20, { ago: 40, at: null })]).nothing).toMatch(/0 of 20 homes in the 10 weeks before/)
  })
  it('no earlier work: nothing to compare with', () => {
    expect(look(many(9, {})).nothing).toMatch(/too few to know what is normal/)
  })
  it('the recent share is over all recent homes, mapped or not, so it is never overstated', () => {
    expect(look([...many(8, {}), ...many(2, { at: null }), ...scattered(20, 40)]).findings[0].sharePct).toBe(80)
  })
  it('a location stored on any record of a home places the home; the source is reported', () => {
    const a = '77 Rehwinkel Rd, Crawfordville, FL 32327'
    const stops = [stop({ address: a, at: null }), stop({ address: a, ago: 50, locatedFrom: 'lead' })]
    expect(areaCoverage({ stops, today: TODAY }, S)).toEqual({ recentHomes: 1, recentMapped: 1, earlierHomes: 1, earlierMapped: 1, locatedFrom: { lead: 1 } })
  })
})

describe('names', () => {
  const nameOf = (o: Parameters<typeof stop>[0]) => look([...many(6, o), ...scattered(20, 40)]).findings[0]?.name
  it('neighborhood, else street and city, else ZIP; never a coordinate', () => {
    expect(nameOf({ neighborhood: 'Wakulla Gardens' })).toBe('Wakulla Gardens')
    expect(nameOf({})).toBe('Shadeville Rd, Crawfordville')
    expect(look([...Array.from({ length: 6 }, (_, i) => stop({ address: `Parcel ${i} 32327`, city: null })), ...scattered(20, 40)]).findings[0].name).toBe('ZIP 32327')
    expect(streetOf('123 Oak St Apt 4, Concord, NC 28027')).toBe('Oak St')
    expect(streetOf('Lot 4, Oak Ridge')).toBeNull()
  })
})

const area: AreaFinding = { kind: 'surge', name: 'Shadeville Rd, Crawfordville', center: HERE, radiusMiles: 1, homes: 9, visits: 14, comingUp: 0, sharePct: 41, usualSharePct: 12, from: '2026-12-10', to: TODAY, customerIds: [] }

describe('door knocking there', () => {
  it('knocked heavily lately = not worth it', () => {
    expect(doorsWorthIt({ doors: 30, days: 2, people: 1 }, S)).toBe(false)
    expect(doorsWorthIt({ doors: 30, days: 1, people: 2 }, S)).toBe(false)
    expect(doorsWorthIt({ doors: 29, days: 9, people: 9 }, S)).toBe(true)
  })
  it("one rep's single day never silences an area", () => {
    expect(doorsWorthIt({ doors: 500, days: 1, people: 1 }, S)).toBe(true)
  })
  it('the words: evidence, when last knocked, whose work area; no money', () => {
    const m = areaMessage(area, ['doors'], { doors: 6, days: 1, people: 1, lastDay: '2026-11-04', workArea: { name: 'North', people: ['Sam Lee'] } }, S)
    expect(m.body).toBe('Crews worked at 9 homes around Shadeville Rd, Crawfordville from 12/10 to 12/23 (14 visits). That is 41% of your recent homes. In the 10 weeks before, it was 12%. Consider sending door-to-door reps here. 6 doors logged there in the last 60 days, last on 11/4. It is in the North work area, assigned to Sam Lee.')
    const owner = areaMessage(area, ['marketing'], null, S)
    expect(owner.body).toMatch(/Consider sending marketing to this area\.$/)
    expect(owner.body + m.body).not.toMatch(/\$|door.*marketing/)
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
    expect(areaIsQuiet(area, [told(30)], now, S)).toBe(true)
    expect(areaIsQuiet(area, [told(61)], now, S)).toBe(false)
    expect(areaIsQuiet({ ...area, homes: 14 }, [told(30)], now, S)).toBe(false)
    expect(areaIsQuiet({ ...area, center: AWAY }, [told(30)], now, S)).toBe(false)
  })
  it('"Not now" keeps the normal quiet time; "Not useful" three times that, whatever the growth', () => {
    expect(areaIsQuiet({ ...area, homes: 14 }, [told(30, { answer: 'not_now' })], now, S)).toBe(false)
    expect(areaIsQuiet({ ...area, homes: 90 }, [told(170, { answer: 'not_useful' })], now, S)).toBe(true)
    expect(areaIsQuiet(area, [told(181, { answer: 'not_useful' })], now, S)).toBe(false)
  })
})

describe('settings', () => {
  it('defaults, stored values inside the limits, and refusals', () => {
    expect(S).toMatchObject({ recentDays: 14, minHomes: 5, minSharePct: 30, quietDays: 60, baselineWeeks: 10 })
    expect(readGopherSettings({ minHomes: 12, minSharePct: 900, quietDays: '9' })).toMatchObject({ minHomes: 12, minSharePct: 30, quietDays: 60 })
    expect(parseGopherPatch({ gopher: { minHomes: 8, other: 1 } })).toEqual({ set: { minHomes: 8 } })
    for (const bad of [{}, { gopher: {} }, { gopher: { minHomes: 1 } }, { gopher: { minHomes: null } }]) expect(parseGopherPatch(bad)).toHaveProperty('error')
    expect(look([...many(9, {}), ...scattered(20, 40)], { ...S, minHomes: 10 }).findings).toEqual([])
  })
})
