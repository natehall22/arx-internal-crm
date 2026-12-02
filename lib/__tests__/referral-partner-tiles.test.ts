import { isOpeningSoon } from '@/lib/referral-partners'
import { monthPeriods, partnerScopeFromParam, partnerTiles, referredJobCounts } from '@/lib/referral-partner-tiles'

describe('monthPeriods (company calendar)', () => {
  it('uses the company day, not UTC', () => {
    // 02:00 UTC on Feb 1 is still Jan 31 in New York.
    expect(monthPeriods('America/New_York', new Date('2026-02-01T02:00:00Z'))).toEqual({ thisMonth: '2026-01', prevMonth: '2025-12', day: 31 })
  })
  it('DST days: March 8 (spring forward) and November 1 (fall back)', () => {
    expect(monthPeriods('America/New_York', new Date('2026-03-08T12:00:00Z'))).toEqual({ thisMonth: '2026-03', prevMonth: '2026-02', day: 8 })
    expect(monthPeriods('America/New_York', new Date('2026-11-01T12:00:00Z'))).toEqual({ thisMonth: '2026-11', prevMonth: '2026-10', day: 1 })
  })
})

describe('referredJobCounts', () => {
  it('this month, against last month through the same day of the month', () => {
    const p = { thisMonth: '2026-11', prevMonth: '2026-10', day: 10 }
    const jobs = [{ sale_date: '2026-11-02' }, { sale_date: '2026-10-05' }, { sale_date: '2026-10-10' }, { sale_date: '2026-10-11' }, { sale_date: null }, { sale_date: '2026-09-01' }]
    expect(referredJobCounts(jobs, p)).toEqual({ thisMonth: 1, prevToDate: 2 })
  })
})

describe('isOpeningSoon', () => {
  const type = { id: 't', name: 'Realtor', inactivity_days: 60 }
  const now = new Date('2026-10-20T12:00:00Z')
  it('only an assigned partner that opens within a week', () => {
    expect(isOpeningSoon({ status: 'assigned', last_touched_at: '2026-08-25T12:00:00Z', type }, now)).toBe(true) // opens Oct 24
    expect(isOpeningSoon({ status: 'assigned', last_touched_at: '2026-10-10T12:00:00Z', type }, now)).toBe(false)
    expect(isOpeningSoon({ status: 'open', last_touched_at: '2026-01-01T12:00:00Z', type }, now)).toBe(false)
  })
})

describe('partnerTiles', () => {
  const s = { assigned_count: 9, opening_soon_count: 1, open_count: null, jobs_this_month: 2, jobs_prev_month_to_date: 1 }
  it('dashes for what did not load, never zeros', () => {
    const t = partnerTiles(s, false)
    expect(t[2].value).toBeNull()
    expect(partnerTiles(null, true).every((x) => x.value === null)).toBe(true)
  })
  it('only a manager gets a link on the jobs tile; no dollars anywhere', () => {
    expect(partnerTiles(s, false)[3].href).toBeUndefined()
    expect(partnerTiles(s, true)[3].href).toBe('/referral-partners/manage')
    expect(JSON.stringify(partnerTiles(s, true))).not.toMatch(/\$/)
  })
  it('scope param', () => {
    expect(partnerScopeFromParam('opening')).toBe('opening')
    expect(partnerScopeFromParam('x')).toBe('all')
  })
})
