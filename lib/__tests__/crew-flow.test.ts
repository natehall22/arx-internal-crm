/** @jest-environment node */
/**
 * The crew day flow (lib/crew-flow.ts + lib/crew-flow-db.ts): next stop only (pure and in the crew clock route), side-by-side lots, the
 * start location flag, "Finished fast", the load list totals, Can't finish rolling the stop and telling the office, pay unchanged.
 */
import {
  distanceMeters,
  finishedFast,
  flowStopsOf,
  loadList,
  nextStop,
  parseCrewProblem,
  parsePalletsLoaded,
  problemBell,
  sideBySideGroup,
  startFlagFor,
  startRefusal,
  truckLeftText,
  CANT_FINISH_ROLL_REASON,
  START_AWAY_METERS,
  type FlowStop,
} from '@/lib/crew-flow'
import { paidTime, type TimeEntry } from '@/lib/time-tracking'
import { crewDayNumbers, quantityText } from '@/lib/truck-sheet'

const job = (id: string, position: number | null, development: string | null = 'oak ridge', closed = false): FlowStop => ({ id, kind: 'job', position, address: `${id} Oak St`, closed, development })
const visit = (id: string, position: number | null, closed = false): FlowStop => ({ id, kind: 'visit', position, address: `${id} Elm St`, closed, development: null })
const none = { running: new Set<string>(), workedOpen: new Set<string>() }

describe('next stop only', () => {
  const day = [visit('v1', 1), job('j2', 2), job('j3', 3, 'pine hill'), visit('v4', 4)]
  it('the first open stop in route order is next; a later untouched stop is refused with the stop to finish', () => {
    expect(nextStop(day)?.id).toBe('v1')
    expect(startRefusal(day, ['v1'], none)).toBeNull()
    expect(startRefusal(day, ['j3'], none)).toMatch(/^Finish or skip stop 1 \(v1 Elm St\) first\.$/)
  })
  it('a done or skipped stop opens the next one', () => {
    const d = [visit('v1', 1, true), job('j2', 2), job('j3', 3, 'pine hill')]
    expect(startRefusal(d, ['j2'], none)).toBeNull()
    expect(startRefusal(d, ['j3'], none)).not.toBeNull()
  })
  it('a re-tap where the crew is clocked in, or going back to a stop worked today, is allowed', () => {
    expect(startRefusal(day, ['j3'], { running: new Set(['j3']), workedOpen: new Set() })).toBeNull()
    expect(startRefusal(day, ['v4'], { running: new Set(), workedOpen: new Set(['v4']) })).toBeNull()
  })
  it('a stop the list does not hold is left to the clock’s own checks', () => {
    expect(startRefusal(day, ['other'], none)).toBeNull()
  })
})

describe('side by side', () => {
  it('groups the next lot with the adjacent open lots of the SAME development, at most 3', () => {
    const d = [job('a', 1), job('b', 2), job('done', 3, 'oak ridge', true), job('c', 4), job('d', 5), job('e', 6)]
    expect(sideBySideGroup(d).map((s) => s.id)).toEqual(['a', 'b', 'c'])
    expect(startRefusal(d, ['a', 'b', 'c'], none)).toBeNull()
    expect(startRefusal(d, ['a', 'd'], none)).not.toBeNull()
  })
  it('never across developments, never past a visit or a non-lot stop in between', () => {
    expect(sideBySideGroup([job('a', 1), job('b', 2, 'pine hill')]).map((s) => s.id)).toEqual(['a'])
    expect(sideBySideGroup([job('a', 1), visit('v', 2), job('b', 3)]).map((s) => s.id)).toEqual(['a'])
    expect(sideBySideGroup([job('a', 1, null), job('b', 2, null)]).map((s) => s.id)).toEqual(['a'])
    expect(startRefusal([job('a', 1), job('b', 2, 'pine hill')], ['a', 'b'], none)).not.toBeNull()
  })
})

describe('flowStopsOf (the sheet’s numbering + what is out of the way)', () => {
  it('numbers job stops after the visits, orders by number, and closes a job stop worked today with no clock on it', () => {
    const visits = [{ id: 'v1', status: 'completed', routePosition: 1, address: 'A' }, { id: 'v2', status: 'scheduled', routePosition: 2, address: 'B' }, { id: 'vx', status: 'cancelled', routePosition: 3, address: 'C' }]
    const projects = [{ id: 'j1', status: 'scheduled', address: 'D', lot: 'Lot 1 · Oak', position: null, development: 'oak' }, { id: 'j2', status: 'scheduled', address: 'E', lot: null, position: null, development: 'oak' }]
    const out = flowStopsOf(visits, projects, { running: new Set(['j2']), worked: new Set(['j1', 'j2']) })
    expect(out.map((s) => [s.id, s.position, s.closed])).toEqual([
      ['v1', 1, true],
      ['v2', 2, false],
      ['j1', 3, true],
      ['j2', 4, false],
    ])
    // A stop that is not a lot never carries a development (never grouped).
    expect(out.find((s) => s.id === 'j2')?.development).toBeNull()
  })
})

describe('start location flag', () => {
  const lot = { lat: 35.4087, lng: -80.5795 }
  it('flags only past 300 m, gives the distance, and says No location without one', () => {
    expect(startFlagFor({ lat: 35.4087, lng: -80.5795 }, lot)).toEqual({ flag: null, meters: 0 })
    // ~0.0025 deg latitude ≈ 278 m: inside; ~0.0036 ≈ 400 m: away.
    expect(startFlagFor({ lat: 35.4112, lng: -80.5795 }, lot).flag).toBeNull()
    const away = startFlagFor({ lat: 35.4123, lng: -80.5795 }, lot)
    expect(away.flag).toBe('away')
    expect(away.meters).toBeGreaterThan(START_AWAY_METERS)
    expect(startFlagFor(null, lot)).toEqual({ flag: 'no_location', meters: null })
    expect(startFlagFor({ lat: null, lng: null }, lot).flag).toBe('no_location')
  })
  it('a lot with no map point is not checked (never a false flag)', () => {
    expect(startFlagFor({ lat: 35.4, lng: -80.5 }, null)).toEqual({ flag: null, meters: null })
    expect(startFlagFor({ lat: 35.4, lng: -80.5 }, { lat: null, lng: '' })).toEqual({ flag: null, meters: null })
  })
  it('haversine is right at a known distance (1 degree of latitude ≈ 111.2 km)', () => {
    expect(Math.round(distanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }) / 100)).toBe(1112)
  })
})

describe('Finished fast', () => {
  const base = { scopePallets: 10, avgHoursPerPallet: 1, averageJobs: 5 }
  it('is below 40% of the company average hours per scope pallet', () => {
    expect(finishedFast({ ...base, crewSeconds: 3 * 3600 })).toBe(true) // 0.3 h / pallet
    expect(finishedFast({ ...base, crewSeconds: 4 * 3600 })).toBe(false) // 0.4: not below
    expect(finishedFast({ ...base, crewSeconds: 8 * 3600 })).toBe(false)
  })
  it('never on a thin average, without scope pallets or time, or while a clock runs', () => {
    expect(finishedFast({ ...base, crewSeconds: 3600, averageJobs: 2 })).toBe(false)
    expect(finishedFast({ ...base, crewSeconds: 3600, scopePallets: 0 })).toBe(false)
    expect(finishedFast({ ...base, crewSeconds: 0 })).toBe(false)
    expect(finishedFast({ ...base, crewSeconds: 3600, running: true })).toBe(false)
    expect(finishedFast({ ...base, crewSeconds: 3600, avgHoursPerPallet: null })).toBe(false)
  })
})

describe('load list', () => {
  it('totals the stops’ scope by item + unit, drops services / zero, never a price', () => {
    const items = loadList([
      [{ name: 'Sod pallet - Zoysia', qty: 10, unit: 'pallet' }, { name: 'Pine straw', qty: 24, unit: 'bale' }, { name: 'Mow visit', qty: 1, unit: 'visit' }],
      [{ name: 'Sod pallet - Zoysia', qty: 6, unit: 'pallet' }, { name: 'Sod pallet - Bermuda', qty: 4, unit: 'pallet' }, { name: 'Mulch', qty: 0, unit: 'yard' }, { name: 'No count' }],
    ])
    const by = Object.fromEntries(items.map((i) => [`${i.name}|${i.unit}`, i.quantity]))
    expect(by).toEqual({ 'Sod pallet - Zoysia|pallet': 16, 'Pine straw|bale': 24, 'Sod pallet - Bermuda|pallet': 4 })
    expect(JSON.stringify(items)).not.toMatch(/price|\$/i)
  })
  it('says pallets and bales in words; job stops number after the visits (one numbering with the sheet)', () => {
    expect(quantityText({ quantity: 18, unit: 'pallet' })).toBe('18 pallets')
    expect(quantityText({ quantity: 1, unit: 'bale' })).toBe('1 bale')
    expect(Array.from(crewDayNumbers([{ id: 'v1', position: 1 }, { id: 'v2', position: null }], [{ id: 'j1', position: null }, { id: 'j2', position: 9 }]))).toEqual([['v1', 1], ['v2', 2], ['j1', 3], ['j2', 9]])
  })
  it('pallets loaded: blank clears, 0–10,000, and left on the truck', () => {
    expect(parsePalletsLoaded('')).toEqual({ ok: true, value: null })
    expect(parsePalletsLoaded('12.5')).toEqual({ ok: true, value: 12.5 })
    expect(parsePalletsLoaded(-1).ok).toBe(false)
    expect(parsePalletsLoaded('lots').ok).toBe(false)
    expect(truckLeftText(20, 16)).toBe('4 left on the truck')
    expect(truckLeftText(10, 12)).toBe('Used 2 more than loaded')
    expect(truckLeftText(null, 3)).toBeNull()
  })
})

describe('Can’t finish / problem report', () => {
  it('maps to the roll log’s four reasons and reads only known reasons', () => {
    expect(CANT_FINISH_ROLL_REASON).toEqual({ weather: 'weather', material_short: 'other', builder: 'builder_asked', other: 'other' })
    expect(parseCrewProblem({ kind: 'cant_finish', reason: 'material_short', palletsSoFar: '6', note: ' short 2 ' })).toEqual({ kind: 'cant_finish', label: 'Material short', palletsSoFar: 6, note: 'short 2' })
    expect(parseCrewProblem({ kind: 'problem', reason: 'site_not_ready' })).toMatchObject({ label: 'Site not ready', palletsSoFar: null })
    expect(parseCrewProblem({ kind: 'nope' })).toBeNull()
    expect(parseCrewProblem({ kind: 'cant_finish', reason: '<b>x</b>' })?.label).toBe('Other')
  })
  it('the office bell names the crew, the stop, what was laid and the new day', () => {
    const b = problemBell({ kind: 'cant_finish', label: 'Weather', palletsSoFar: 6, note: null }, { crewName: 'Green Team', stopLabel: 'Lot 14 · Oak Ridge', toDayLabel: 'Mon, Dec 21' })
    expect(b.title).toBe('Crew problem: Lot 14 · Oak Ridge')
    expect(b.body).toBe('Green Team couldn’t finish (Weather). 6 pallets laid so far. Moved to Mon, Dec 21.')
  })
})

describe('pay is unchanged by the start flag', () => {
  it('paidTime gives the same answer with or without start flags on the entries', () => {
    const e = (id: string, kind: TimeEntry['kind'], s: string, en: string): TimeEntry => ({ id, userId: 'u1', subId: 's1', workOrderId: kind === 'work' ? 'w1' : null, jobId: kind === 'work' ? 'j1' : null, kind, startedAt: s, endedAt: en, source: 'lead_tap', endSource: 'lead_tap', closedForTravel: false, needsReview: false, reviewNote: null, pricebookItemId: null, tappedBy: null, endedBy: null })
    const plain = [e('d', 'shift', '2026-12-18T12:00:00Z', '2026-12-18T21:00:00Z'), e('w', 'work', '2026-12-18T13:00:00Z', '2026-12-18T17:00:00Z')]
    const flagged = plain.map((x) => (x.kind === 'work' ? { ...x, startFlag: 'away' as const, startDistanceM: 900 } : x))
    for (const dayFirst of [false, true]) expect(paidTime(flagged, { timeZone: 'America/New_York', dayFirst })).toEqual(paidTime(plain, { timeZone: 'America/New_York', dayFirst }))
  })
})
