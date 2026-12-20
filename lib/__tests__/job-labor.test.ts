import { averageHoursPerUnit, hoursOverEstimate, laborEstimate, parseLaborReportQuery, profitPerCrewHour, summarizeJobLabor, type UnitJob } from '@/lib/job-labor'
import { stopWorkIntervals, type TimeEntry } from '@/lib/time-tracking'

const TZ = 'America/New_York'
let n = 0
function e(p: Partial<TimeEntry> & Pick<TimeEntry, 'kind' | 'startedAt'>): TimeEntry {
  return { id: `e${++n}`, userId: 'u1', subId: 'crewA', workOrderId: null, jobId: 'j1', endedAt: null, source: 'lead_tap', endSource: null, closedForTravel: false, needsReview: false, reviewNote: null, pricebookItemId: null, tappedBy: null, endedBy: null, ...p }
}
// 2026-06-02 is a summer day (EDT, UTC-4): 08:00 local = 12:00Z.
const at = (hm: string, day = '2026-06-02') => {
  const [hh, mm] = hm.split(':').map(Number)
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hh + 4, mm)).toISOString()
}
const names = new Map([['u1', 'Steve'], ['u2', 'Ana'], ['u3', 'Luis'], ['u4', 'Mo']])
const base = { names, timeZone: TZ, dayFirst: false, tradeOfStop: (w: string) => ({ woSod: 'landscaping', woTractor: 'tractor_land_work' } as Record<string, string>)[w] ?? null, jobTrade: null, tradeLabel: (s: string) => ({ landscaping: 'Landscaping', tractor_land_work: 'Tractor / land work' } as Record<string, string>)[s] ?? s }

describe('summarizeJobLabor', () => {
  it('names each person with their hours, totals crew hours, crew size and on-site time', () => {
    const work = ['u1', 'u2', 'u3', 'u4'].map((u) => e({ userId: u, kind: 'work', startedAt: at('08:00'), endedAt: at('11:00') }))
    const s = summarizeJobLabor({ ...base, jobWork: work, personEntries: new Map() })
    expect(s.crewSize).toBe(4)
    expect(s.crewSeconds).toBe(4 * 3 * 3600) // "7 pallets took 3 hours with 4 guys" = 12 crew hours
    expect(s.onSiteSeconds).toBe(3 * 3600)
    expect(s.people.map((p) => p.name).sort()).toEqual(['Ana', 'Luis', 'Mo', 'Steve'])
    expect(s.crews).toEqual([{ subId: 'crewA', seconds: 12 * 3600, people: 4 }])
  })

  it('adds several start/stop taps in one day, counts overlaps once and takes lunch out', () => {
    const work = [
      e({ kind: 'work', startedAt: at('07:00'), endedAt: at('09:00') }),
      e({ kind: 'work', startedAt: at('08:30'), endedAt: at('10:00') }), // overlaps the first by 30 min
      e({ kind: 'work', startedAt: at('13:00'), endedAt: at('15:00') }),
    ]
    const own = [e({ kind: 'break', jobId: null, startedAt: at('13:30'), endedAt: at('14:00') })]
    const s = summarizeJobLabor({ ...base, jobWork: work, personEntries: new Map([['u1', own]]) })
    expect(s.crewSeconds).toBe((3 + 1.5) * 3600) // 07–10 (3 h) + 13–15 minus 30 min lunch
    expect(s.days).toBe(1)
  })

  it('does not count a clock still running, and says it is running', () => {
    const s = summarizeJobLabor({ ...base, jobWork: [e({ kind: 'work', startedAt: at('08:00'), endedAt: at('09:00') }), e({ userId: 'u2', kind: 'work', startedAt: at('08:00') })], personEntries: new Map() })
    expect(s.crewSeconds).toBe(3600)
    expect(s.openClocks).toBe(1)
    expect(s.people.find((p) => p.name === 'Ana')).toMatchObject({ seconds: 0, onClockNow: true })
    expect(s.crewSize).toBe(1)
  })

  it('a forgotten clock the clock auto-closed at the last tap counts only up to that stop', () => {
    const s = summarizeJobLabor({ ...base, jobWork: [e({ kind: 'work', startedAt: at('08:00'), endedAt: at('10:00'), endSource: 'auto_closed', needsReview: true })], personEntries: new Map() })
    expect(s.crewSeconds).toBe(2 * 3600)
  })

  it('groups by the stop trade: sod and plants in one trade, tractor work in another', () => {
    const work = [
      e({ userId: 'u1', kind: 'work', workOrderId: 'woSod', startedAt: at('08:00'), endedAt: at('11:00') }),
      e({ userId: 'u2', kind: 'work', workOrderId: 'woSod', startedAt: at('08:00'), endedAt: at('11:00') }),
      e({ userId: 'u3', kind: 'work', workOrderId: 'woTractor', startedAt: at('07:00'), endedAt: at('09:00') }),
    ]
    const s = summarizeJobLabor({ ...base, jobWork: work, personEntries: new Map() })
    expect(s.byWorkType).toEqual([
      { trade: 'landscaping', label: 'Landscaping', seconds: 6 * 3600, people: 2 },
      { trade: 'tractor_land_work', label: 'Tractor / land work', seconds: 2 * 3600, people: 1 },
    ])
  })

  it('splits hours by (crew, work type) so a crew filter counts only that crew’s hours on a job two crews worked', () => {
    const work = [
      e({ userId: 'u1', subId: 'crewA', kind: 'work', workOrderId: 'woSod', startedAt: at('08:00'), endedAt: at('11:00') }),
      e({ userId: 'u2', subId: 'crewA', kind: 'work', workOrderId: 'woSod', startedAt: at('08:00'), endedAt: at('11:00') }),
      e({ userId: 'u3', subId: 'crewB', kind: 'work', workOrderId: 'woTractor', startedAt: at('07:00'), endedAt: at('09:00') }),
      e({ userId: 'u3', subId: 'crewB', kind: 'work', workOrderId: 'woSod', startedAt: at('13:00'), endedAt: at('14:00') }),
    ]
    const s = summarizeJobLabor({ ...base, jobWork: work, personEntries: new Map() })
    const cell = (sub: string, trade: string) => s.cells.find((c) => c.subId === sub && c.trade === trade)
    expect(cell('crewA', 'landscaping')).toMatchObject({ seconds: 6 * 3600, userIds: ['u1', 'u2'] })
    expect(cell('crewB', 'tractor_land_work')).toMatchObject({ seconds: 2 * 3600, userIds: ['u3'] })
    expect(cell('crewB', 'landscaping')).toMatchObject({ seconds: 3600, userIds: ['u3'] })
    expect(s.crews).toEqual([{ subId: 'crewA', seconds: 6 * 3600, people: 2 }, { subId: 'crewB', seconds: 3 * 3600, people: 1 }])
    expect(s.byWorkType.find((w) => w.trade === 'landscaping')).toMatchObject({ seconds: 7 * 3600, people: 3 })
  })

  it('falls back to the job trade, else "No work type"', () => {
    const work = [e({ kind: 'work', startedAt: at('08:00'), endedAt: at('09:00') })]
    expect(summarizeJobLabor({ ...base, jobTrade: 'landscaping', jobWork: work, personEntries: new Map() }).byWorkType[0].label).toBe('Landscaping')
    expect(summarizeJobLabor({ ...base, jobWork: work, personEntries: new Map() }).byWorkType[0].label).toBe('No work type')
  })

  it('day first: job time outside the day clock is not counted (the same part payroll pays and the cost line costs)', () => {
    const work = [e({ kind: 'work', startedAt: at('06:00'), endedAt: at('09:00') })]
    const own = [e({ kind: 'shift', jobId: null, startedAt: at('07:00'), endedAt: at('16:00') })]
    const s = summarizeJobLabor({ ...base, dayFirst: true, jobWork: work, personEntries: new Map([['u1', own]]) })
    expect(s.crewSeconds).toBe(2 * 3600)
  })

  it('splits days at local midnight in the company zone (November clock change)', () => {
    // 2026-11-01 is the fall-back day in New York; a job on Oct 31 evening and Nov 1 morning is two days.
    const w1 = e({ kind: 'work', startedAt: '2026-10-31T22:00:00.000Z', endedAt: '2026-10-31T23:00:00.000Z' }) // 6–7 PM EDT
    const w2 = e({ kind: 'work', startedAt: '2026-11-01T14:00:00.000Z', endedAt: '2026-11-01T16:00:00.000Z' }) // 9–11 AM EST
    const s = summarizeJobLabor({ ...base, jobWork: [w1, w2], personEntries: new Map() })
    expect(s.days).toBe(2)
    expect(s.crewSeconds).toBe(3 * 3600)
  })

  it('splits days at local midnight in March too (spring forward)', () => {
    const w1 = e({ kind: 'work', startedAt: '2026-03-08T03:00:00.000Z', endedAt: '2026-03-08T04:30:00.000Z' }) // Mar 7, 10:00–11:30 PM EST
    const w2 = e({ kind: 'work', startedAt: '2026-03-08T13:00:00.000Z', endedAt: '2026-03-08T14:00:00.000Z' }) // Mar 8, 9–10 AM EDT
    expect(summarizeJobLabor({ ...base, jobWork: [w1, w2], personEntries: new Map() }).days).toBe(2)
  })
})

describe('stopWorkIntervals (shared with job labor cost)', () => {
  it('ignores open breaks and shifts', () => {
    const ms = (iso: string) => Date.parse(iso)
    const out = stopWorkIntervals([{ start: ms(at('08:00')), end: ms(at('10:00')) }], [e({ kind: 'break', startedAt: at('09:00') })], { timeZone: TZ })
    expect(out).toEqual([{ start: ms(at('08:00')), end: ms(at('10:00')) }])
  })
})

describe('estimates', () => {
  it('the job estimate wins; else the price book; blank when any sold line has no hours', () => {
    expect(laborEstimate(10, [{ qty: 7, hoursPerUnit: 1 }])).toEqual({ hours: 10, source: 'job', linesWithoutHours: 0 })
    expect(laborEstimate(null, [{ qty: 7, hoursPerUnit: 1.5 }, { qty: 1, hoursPerUnit: 2 }])).toEqual({ hours: 12.5, source: 'price_book', linesWithoutHours: 0 })
    expect(laborEstimate(null, [{ qty: 7, hoursPerUnit: 1.5 }, { qty: 1, hoursPerUnit: null }])).toEqual({ hours: null, source: null, linesWithoutHours: 1 })
    expect(laborEstimate(0, [])).toEqual({ hours: null, source: null, linesWithoutHours: 0 })
  })
  it('actual minus estimate, blank when either is unknown', () => {
    expect(hoursOverEstimate(12 * 3600, 8)).toBe(4)
    expect(hoursOverEstimate(6 * 3600, 8)).toBe(-2)
    expect(hoursOverEstimate(6 * 3600, null)).toBeNull()
    expect(hoursOverEstimate(0, 8)).toBeNull()
  })
  it('profit per crew hour', () => {
    expect(profitPerCrewHour(2400, 1200, 12 * 3600)).toBe(100)
    expect(profitPerCrewHour(null, 1200, 12 * 3600)).toBeNull()
    expect(profitPerCrewHour(2400, 1200, 0)).toBeNull()
  })
})

describe('averageHoursPerUnit', () => {
  const job = (p: Partial<UnitJob>): UnitJob => ({ jobId: `j${++n}`, crewSeconds: 3600, crewSize: 2, units: 1, unitSource: 'used', crewKey: 'A', crewName: 'Crew A', ...p })

  it('weights by units (Σ hours ÷ Σ pallets), never an average of per-job averages', () => {
    // 10 pallets in 10 h (1 h/pallet) and 1 pallet in 3 h (3 h/pallet): weighted 13/11 = 1.18, not (1+3)/2 = 2.
    const a = averageHoursPerUnit([job({ crewSeconds: 10 * 3600, units: 10 }), job({ crewSeconds: 3 * 3600, units: 1 })])
    expect(a.hoursPerUnit).toBe(1.18)
    expect(a.units).toBe(11)
    expect(a.crewHours).toBe(13)
    expect(a.minPerUnit).toBe(1)
    expect(a.maxPerUnit).toBe(3)
    expect(a.jobs).toBe(2)
  })

  it('leaves out jobs with no job time or no units, and counts them', () => {
    const a = averageHoursPerUnit([job({ crewSeconds: 0 }), job({ units: null }), job({ units: 0 }), job({ crewSeconds: 7200, units: 4 })])
    expect(a.jobs).toBe(1)
    expect(a.hoursPerUnit).toBe(0.5)
    expect(a.leftOut).toEqual({ noTime: 1, noUnits: 2, soldOnly: 0 })
  })

  it('actual only: scope-only (sold) jobs are left out', () => {
    const a = averageHoursPerUnit([job({ unitSource: 'sold', units: 10, crewSeconds: 36000 }), job({ unitSource: 'used', units: 2, crewSeconds: 7200 })], { actualOnly: true })
    expect(a.jobs).toBe(1)
    expect(a.hoursPerUnit).toBe(1)
    expect(a.leftOut.soldOnly).toBe(1)
  })

  it('compares crews, fastest first, each weighted by its own units', () => {
    const a = averageHoursPerUnit([
      job({ crewKey: 'A', crewName: 'Steve’s crew', crewSeconds: 12 * 3600, units: 7, crewSize: 4 }),
      job({ crewKey: 'B', crewName: 'Ana’s crew', crewSeconds: 6 * 3600, units: 7, crewSize: 2 }),
      job({ crewKey: 'B', crewName: 'Ana’s crew', crewSeconds: 2 * 3600, units: 1, crewSize: 2 }),
    ])
    expect(a.byCrew.map((c) => [c.crewName, c.hoursPerUnit, c.jobs, c.avgCrewSize])).toEqual([
      ['Ana’s crew', 1, 2, 2],
      ['Steve’s crew', 1.71, 1, 4],
    ])
    expect(a.avgCrewSize).toBe(2.67)
  })

  it('nothing counted = blanks, not zeros', () => {
    const a = averageHoursPerUnit([])
    expect(a).toMatchObject({ jobs: 0, hoursPerUnit: null, minPerUnit: null, maxPerUnit: null, avgCrewSize: null })
  })
})

describe('parseLaborReportQuery', () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o)
  it('takes dates, filters and the unit', () => {
    const r = parseLaborReportQuery(q({ from: '2026-06-01', to: '2026-06-30', workType: 'landscaping', unit: 'pallet', actualOnly: '1', development: 'Oak Ridge' }))
    expect(r).toEqual({ filters: { from: '2026-06-01', to: '2026-06-30', crewId: null, leadUserId: null, builderId: null, development: 'Oak Ridge', workType: 'landscaping', unit: 'pallet', actualOnly: true } })
  })
  it('refuses bad input', () => {
    expect(parseLaborReportQuery(q({ from: '2026-06-30', to: '2026-06-01' }))).toEqual({ error: 'The end date is before the start date.' })
    expect(parseLaborReportQuery(q({ from: '2025-01-01', to: '2026-06-01' }))).toEqual({ error: 'Pick a range of a year or less.' })
    expect(parseLaborReportQuery(q({ from: 'x', to: '2026-06-01' }))).toEqual({ error: 'Pick a start and end date.' })
    expect(parseLaborReportQuery(q({ from: '2026-06-01', to: '2026-06-02', crew: 'nope' }))).toEqual({ error: 'Unknown filter.' })
    expect(parseLaborReportQuery(q({ from: '2026-06-01', to: '2026-06-02', unit: 'drop table' }))).toEqual({ error: 'Unknown unit.' })
  })
})
