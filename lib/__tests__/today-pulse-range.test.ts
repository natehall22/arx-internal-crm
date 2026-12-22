/** @jest-environment node */
// Operations pulse Week / Month / Quarter / Year (2026-12-22): the shared ranges in the company's zone, the per-crew rollup (two-day
// bookings across an edge, clock-change weeks, visits with no hours), and who may load it.
const viewer = { userId: 'u1', audiences: new Set<string>(['owner']), financials: false as boolean, books: false, ledSubIds: null }
jest.mock('@/lib/dashboard-cards-server', () => ({ resolveDashboardViewer: async () => viewer, dashboardWindow: jest.requireActual('@/lib/dashboard-cards-server').dashboardWindow }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ features: { servicePlans: true } }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/crew-day-db', () => ({ loadCrewDayHours: async () => 8 }))
const loadCrewWork = jest.fn()
const loadPerfView = jest.fn(async (..._a: unknown[]) => ({ period: 'year' }))
jest.mock('@/lib/financial-performance-server', () => ({ loadPerfView: (...a: unknown[]) => loadPerfView(...a) }))
jest.mock('@/lib/reporting/run', () => ({ buildReportContext: async () => ({ scope: 'all' }) }))
jest.mock('@/lib/today-crews', () => {
  const actual = jest.requireActual('@/lib/today-crews-view')
  return { crewRangeView: actual.crewRangeView, loadCrewWork: (...a: unknown[]) => loadCrewWork(...a) }
})

import { crewRangeView, type CrewWorkItems } from '@/lib/today-crews-view'
import { loadPerformancePick, loadPulseRange } from '@/lib/today-pulse-server'
import { rangeSpan, spanLabel } from '@/lib/today-ranges'
import { ymdInZone } from '@/lib/timezone'

describe('shared ranges (company days)', () => {
  it('week (Sun–Sat), month, quarter and year', () => {
    expect(rangeSpan('today', '2026-12-22')).toEqual({ start: '2026-12-22', end: '2026-12-22' })
    expect(rangeSpan('week', '2026-12-22')).toEqual({ start: '2026-12-20', end: '2026-12-26' })
    expect(rangeSpan('week', '2026-12-31')).toEqual({ start: '2026-12-27', end: '2027-01-02' })
    expect(rangeSpan('month', '2028-02-10')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
    expect(rangeSpan('quarter', '2026-03-31')).toEqual({ start: '2026-01-01', end: '2026-03-31' })
    expect(rangeSpan('quarter', '2026-11-01')).toEqual({ start: '2026-10-01', end: '2026-12-31' })
    expect(rangeSpan('year', '2026-07-04')).toEqual({ start: '2026-01-01', end: '2026-12-31' })
    expect(spanLabel(rangeSpan('month', '2026-12-22'))).toBe('Dec 1 – Dec 31')
  })
  it('the company’s day decides the range: New Year’s Eve evening in New York is still last year (UTC is already January)', () => {
    const now = new Date('2027-01-01T03:30:00Z')
    expect(rangeSpan('year', ymdInZone(now, 'America/New_York'))).toEqual({ start: '2026-01-01', end: '2026-12-31' })
    expect(rangeSpan('quarter', ymdInZone(now, 'America/New_York'))).toEqual({ start: '2026-10-01', end: '2026-12-31' })
    expect(rangeSpan('year', ymdInZone(now, 'UTC')).start).toBe('2027-01-01')
  })
})

const items = (over: Partial<CrewWorkItems> = {}): CrewWorkItems => ({ bookings: [], jobs: [], visits: [], ...over })
const booking = (id: string, start: string, installDays: number, crewKey: string | null, pill: 'on_site' | 'scheduled' | 'done' | 'needs_crew' = 'scheduled') =>
  ({ id, jobId: `j-${id}`, start, installDays, time: null, where: id, crewKey, crew: crewKey ? `Crew ${crewKey}` : 'No crew assigned', pill, trade: 'Roofing' })

describe('per-crew rollup', () => {
  it('hours planned against capacity (crew day × weekdays), done count, a two-day booking split at the range edge', () => {
    const week = rangeSpan('week', '2026-12-22') // Sun Dec 20 – Sat Dec 26: 5 weekdays
    const r = crewRangeView(items({
      bookings: [
        booking('a', '2026-12-21', 1, 's1', 'done'),
        booking('b', '2026-12-22', 1.5, 's1'), // 8h + 4h
        booking('c', '2026-12-19', 2, 's2'), // Sat 19 (outside) + Sun 20 (inside): 8h inside
        booking('d', '2026-12-26', 2, 's2'), // Sat 26 (inside) + Sun 27 (outside): 8h inside
        booking('e', '2026-12-10', 1, 's2'), // not in the week
      ],
      jobs: [{ id: 'j-z', day: '2026-12-23', where: 'Lot 9', pill: 'needs_crew' }, { id: 'j-a', day: '2026-12-21', where: 'a', pill: 'done' }],
      visits: [
        { id: 'v1', day: '2026-12-22', status: 'completed', crewKey: 's3', crew: 'Crew s3', hours: 1.5 },
        { id: 'v2', day: '2026-12-23', status: 'scheduled', crewKey: 's3', crew: 'Crew s3', hours: null },
        { id: 'v3', day: '2026-12-23', status: 'skipped', crewKey: 's3', crew: 'Crew s3', hours: 2 },
        { id: 'v4', day: '2026-12-24', status: 'scheduled', crewKey: null, crew: 'No crew assigned', hours: 1 },
      ],
    }), week, 8)
    const s1 = r.crews.find((c) => c.id === 's1')!
    expect(s1).toMatchObject({ jobs: 2, planned: 20, capacity: 40, done: 1, pct: 50 })
    expect(r.crews.find((c) => c.id === 's2')).toMatchObject({ jobs: 2, planned: 16, capacity: 40 })
    expect(r.crews.find((c) => c.id === 's3')).toMatchObject({ jobs: 3, planned: 1.5, noHours: 1, done: 2 })
    // Needs a crew: the job with no booking (the job a booking covers is not counted twice) and the visit with no crew; no capacity bar.
    expect(r.crews[r.crews.length - 1]).toMatchObject({ id: 'none', jobs: 2, capacity: 0, pct: null })
    expect(r.counts).toEqual({ on_site: 0, scheduled: 4, needs_crew: 2, done: 3 })
    expect(r.total).toBe(9)
  })

  it('a clock-change week is still seven days and five weekdays (days are company days)', () => {
    const nov = rangeSpan('week', '2026-11-03') // Sun Nov 1 (clocks go back) – Sat Nov 7
    expect(nov).toEqual({ start: '2026-11-01', end: '2026-11-07' })
    const r = crewRangeView(items({ bookings: [booking('n', '2026-11-01', 1, 's1'), booking('m', '2026-11-07', 1, 's1')] }), nov, 8)
    expect(r.crews[0]).toMatchObject({ jobs: 2, planned: 16, capacity: 40 })
    const mar = rangeSpan('week', '2026-03-10') // Sun Mar 8 (clocks go forward) – Sat Mar 14
    expect(crewRangeView(items({ bookings: [booking('x', '2026-03-08', 1, 's1')] }), mar, 8).crews[0]).toMatchObject({ planned: 8, capacity: 40 })
  })

  it('over capacity reads as more than 100% planned, capped at a full bar', () => {
    const r = crewRangeView(items({ bookings: Array.from({ length: 7 }, (_, i) => booking(`b${i}`, '2026-12-21', 1, 's1')) }), rangeSpan('week', '2026-12-22'), 8)
    expect(r.crews[0]).toMatchObject({ planned: 56, capacity: 40, pct: 100 })
  })
})

describe('loading a range: who may, and which days', () => {
  beforeEach(() => { loadCrewWork.mockReset(); loadCrewWork.mockResolvedValue(items()); viewer.audiences = new Set(['owner']) })
  const profile = { id: 'u1', org_id: 'o1', role: 'admin' }

  it('the year in the company zone, visits as thin rows (never a full year of visit cards)', async () => {
    const r = await loadPulseRange({} as never, profile as never, 'year', new Date('2027-01-01T03:30:00Z'))
    expect(loadCrewWork.mock.calls[0][3]).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    expect(loadCrewWork.mock.calls[0][4]).toEqual({ thinVisits: true })
    expect(r).toMatchObject({ range: 'year', rangeLabel: 'Jan 1 – Dec 31', total: 0, dayHours: 8 })
  })

  it('owners and office only; never sales, a field role (no audience) or a work-category-limited person', async () => {
    viewer.audiences = new Set(['office'])
    expect(await loadPulseRange({} as never, profile as never, 'week')).not.toBeNull()
    viewer.audiences = new Set(['sales'])
    expect(await loadPulseRange({} as never, profile as never, 'week')).toBeNull()
    viewer.audiences = new Set()
    expect(await loadPulseRange({} as never, profile as never, 'week')).toBeNull()
    viewer.audiences = new Set(['office'])
    expect(await loadPulseRange({} as never, { ...profile, role: 'operations', category_limit: ['x'] } as never, 'week')).toBeNull()
    expect(loadCrewWork).toHaveBeenCalledTimes(1)
  })
})

describe('Financial performance picks (GET /api/today/performance)', () => {
  const profile = { id: 'u1', org_id: 'o1', role: 'admin' }
  beforeEach(() => loadPerfView.mockClear())
  it('owners and office with reports:financials; the period in the company zone', async () => {
    viewer.audiences = new Set(['office'])
    viewer.financials = true
    expect(await loadPerformancePick({} as never, profile as never, { period: 'year', metric: 'collected' }, new Date('2027-01-01T03:30:00Z'))).toEqual({ period: 'year' })
    expect(loadPerfView.mock.calls[0][1]).toMatchObject({ period: 'year', metric: 'collected', win: { today: '2026-12-31' } })
  })
  it('never without reports:financials, never a salesperson (even with it), a field role or a category-limited person', async () => {
    viewer.audiences = new Set(['owner'])
    viewer.financials = false
    expect(await loadPerformancePick({} as never, profile as never, { period: 'month', metric: 'sold' })).toBeNull()
    viewer.financials = true
    viewer.audiences = new Set(['sales'])
    expect(await loadPerformancePick({} as never, profile as never, { period: 'month', metric: 'sold' })).toBeNull()
    viewer.audiences = new Set()
    expect(await loadPerformancePick({} as never, profile as never, { period: 'month', metric: 'sold' })).toBeNull()
    viewer.audiences = new Set(['office'])
    expect(await loadPerformancePick({} as never, { ...profile, role: 'operations', category_limit: ['x'] } as never, { period: 'month', metric: 'sold' })).toBeNull()
    expect(loadPerfView).not.toHaveBeenCalled()
  })
})
