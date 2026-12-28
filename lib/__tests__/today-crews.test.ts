/** @jest-environment node */
// Today's crews (2026-12-22): rows from the schedule that exists, a status pill, wall-clock times, no money.
const tables: Record<string, unknown[]> = {}
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: () => ({ from: (table: string) => { const q: Record<string, unknown> = {}; for (const m of ['select', 'eq', 'in', 'not', 'neq', 'limit', 'gte', 'lte', 'order', 'range']) q[m] = () => q; q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(ok); return q } }),
}))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
const loadVisits = jest.fn(async (..._a: unknown[]): Promise<unknown[]> => [])
jest.mock('@/lib/service-plans-db', () => ({ loadVisits: (...a: unknown[]) => loadVisits(...a) }))

import { crewPill, loadTodaysCrews, nextWork, wallTime } from '@/lib/today-crews'

describe('today’s crews', () => {
  it('pills and times', () => {
    expect(wallTime('07:05:00')).toBe('7:05 AM')
    expect(wallTime('13:30')).toBe('1:30 PM')
    expect(wallTime(null)).toBeNull()
    expect(crewPill({ woStatus: 'completed', hasCrew: true })).toBe('done')
    expect(crewPill({ jobStatus: 'scheduled', hasCrew: false })).toBe('needs_crew')
    expect(crewPill({ woStatus: 'in_progress', hasCrew: true })).toBe('on_site')
    expect(crewPill({ woStatus: 'scheduled', jobStatus: 'scheduled', hasCrew: true })).toBe('scheduled')
  })
  it('crew rows by time, jobs with no crew row, and a service company’s visits per crew; asks for the company’s today', async () => {
    tables.work_orders = [
      { id: 'w2', job_id: 'j2', trade: 'roofing', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-12-21', scheduled_time_start: '10:30:00', install_days: 1 },
      { id: 'w1', job_id: 'j1', trade: 'roofing', status: 'in_progress', assigned_sub_id: 's1', scheduled_date: '2026-12-21', scheduled_time_start: '07:00:00', install_days: 1 },
      // Started yesterday: not a row today (a booking shows on the day it starts), as before.
      { id: 'w0', job_id: 'j1', trade: 'roofing', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-12-20', scheduled_time_start: null, install_days: 2 },
    ]
    tables.production_jobs = [{ id: 'j1', job_number: '26-1', address_text: 'Golden Lot 18', status: 'in_progress', scheduled_date: '2026-12-21' }, { id: 'j2', job_number: '26-2', address_text: 'Lot 42', status: 'scheduled', scheduled_date: '2026-12-21' }, { id: 'j3', job_number: '26-3', address_text: 'Pafford Lot 22', status: 'scheduled', scheduled_date: '2026-12-21' }]
    tables.sub_contractors = [{ id: 's1', company_name: 'Site Crew A' }]
    loadVisits.mockResolvedValueOnce([{ id: 'v1', scheduledDate: '2026-12-21', status: 'completed', subId: 'c2', subName: 'Cleaning B' }, { id: 'v2', scheduledDate: '2026-12-21', status: 'scheduled', subId: 'c2', subName: 'Cleaning B' }])
    const r = await loadTodaysCrews({} as never, 'o1', { servicePlans: true }, new Date('2026-12-22T03:30:00Z'))
    expect(loadVisits.mock.calls[0][2]).toMatchObject({ from: '2026-12-21', to: '2026-12-21' })
    expect(r.rows.map((x) => [x.time, x.where, x.crew, x.pill])).toEqual([
      ['7:00 AM', 'Golden Lot 18', 'Site Crew A', 'on_site'],
      ['10:30 AM', 'Lot 42', 'Site Crew A', 'scheduled'],
      [null, '2 visits · 1 left', 'Cleaning B', 'on_site'],
      [null, 'Pafford Lot 22', 'No crew assigned', 'needs_crew'],
    ])
    expect(JSON.stringify(r)).not.toMatch(/\$|amount|price/)
    // Operations pulse: the donut counts each booking / job with no crew once and each visit once, with the rows' own pills.
    expect(r.counts).toEqual({ on_site: 1, scheduled: 2, needs_crew: 1, done: 1 })
    // The trade's name (default names when the company list can't be read).
    expect(r.rows[0].trade).toBe('Roofing')
    expect(r.rows.find((x) => x.where === 'Pafford Lot 22')!.trade ?? null).toBeNull()
  })
  it('an empty day names the next day with work: a weekday within the week, else the date; nothing soon = no line', () => {
    const booking = (start: string, jobId: string) => ({ id: `w-${jobId}-${start}`, jobId, start, installDays: 1, time: null, where: 'x', crewKey: null, crew: 'Crew', pill: 'scheduled' as const, trade: null })
    const job = (day: string, id: string) => ({ id, day, where: 'x', pill: 'needs_crew' as const })
    // 2026-12-19 is a Saturday. The booked job and its own row count once.
    expect(nextWork({ bookings: [booking('2026-12-21', 'j1')], jobs: [job('2026-12-21', 'j1'), job('2026-12-21', 'j2'), job('2026-12-21', 'j3')], visits: [] }, '2026-12-19')).toEqual({ day: '2026-12-21', line: 'Next: Monday, 3 jobs' })
    expect(nextWork({ bookings: [booking('2026-12-28', 'j1')], jobs: [], visits: [] }, '2026-12-19')).toEqual({ day: '2026-12-28', line: 'Next: Mon, Dec 28, 1 job' })
    // A paused job is not the next work.
    expect(nextWork({ bookings: [{ ...booking('2026-12-21', 'j1'), paused: true }], jobs: [], visits: [] }, '2026-12-19')).toBeNull()
    expect(nextWork({ bookings: [], jobs: [], visits: [] }, '2026-12-19')).toBeNull()
  })
})
