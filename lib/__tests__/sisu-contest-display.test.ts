import { contestWhen, phaseNow } from '@/lib/sisu-contest-display'

const NY = 'America/New_York'

describe('contest dates and state', () => {
  it('reads one day as one date with a time range', () => {
    expect(contestWhen('2026-12-18T21:00:00Z', '2026-12-19T00:00:00Z', NY)).toBe('Fri, Dec 18, 4 to 7 PM')
    expect(contestWhen('2026-12-18T16:00:00Z', '2026-12-18T19:30:00Z', NY)).toBe('Fri, Dec 18, 11 AM to 2:30 PM')
  })
  it('reads a whole-day season without times, ending on its last day', () => {
    expect(contestWhen('2026-12-07T05:00:00Z', '2027-01-04T05:00:00Z', NY)).toBe('Dec 7 to Jan 3')
  })
  it('keeps local days across the March and November clock changes', () => {
    expect(contestWhen('2027-03-08T05:00:00Z', '2027-03-15T04:00:00Z', NY)).toBe('Mar 8 to Mar 14')
    expect(contestWhen('2026-11-01T04:00:00Z', '2026-11-08T05:00:00Z', NY)).toBe('Nov 1 to Nov 7')
  })
  it('never calls an ended contest live', () => {
    const now = Date.parse('2026-12-19T01:00:00Z')
    expect(phaseNow('live', '2026-12-18T21:00:00Z', '2026-12-19T00:00:00Z', now)).toBe('ended')
    expect(phaseNow('upcoming', '2026-12-19T00:00:00Z', '2026-12-20T00:00:00Z', now)).toBe('live')
    expect(phaseNow('settled', '2026-12-18T21:00:00Z', '2026-12-19T00:00:00Z', now)).toBe('settled')
  })
})
