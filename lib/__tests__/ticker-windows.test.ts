import { inWindow, tickerWindows } from '@/lib/ticker-windows'

const TZ = 'America/New_York'
const at = (iso: string) => { jest.useFakeTimers().setSystemTime(new Date(iso)) }
afterEach(() => jest.useRealTimers())

describe('ticker windows (company calendar, DST-safe)', () => {
  it('an ordinary week', () => {
    at('2026-01-14T17:00:00Z') // Wed Jan 14
    const w = tickerWindows(TZ)
    expect(w).toEqual({
      weekStart: '2026-01-11T05:00:00.000Z',
      soFarEnd: '2026-01-15T05:00:00.000Z',
      weekEnd: '2026-01-18T05:00:00.000Z',
      prevWeekStart: '2026-01-04T05:00:00.000Z',
      prevSoFarEnd: '2026-01-08T05:00:00.000Z',
    })
  })
  it('March: the whole week holding the spring-forward is 167 hours', () => {
    at('2026-03-11T16:00:00Z') // Wed Mar 11; week began Sun Mar 8 00:00 EST
    const w = tickerWindows(TZ)
    expect(w.weekStart).toBe('2026-03-08T05:00:00.000Z')
    expect(w.weekEnd).toBe('2026-03-15T04:00:00.000Z')
    expect((Date.parse(w.weekEnd) - Date.parse(w.weekStart)) / 3600000).toBe(167)
  })
  it('November: the whole week holding the fall-back is 169 hours', () => {
    at('2026-11-04T17:00:00Z') // Wed Nov 4; week began Sun Nov 1 00:00 EDT
    const w = tickerWindows(TZ)
    expect(w.weekStart).toBe('2026-11-01T04:00:00.000Z')
    expect(w.weekEnd).toBe('2026-11-08T05:00:00.000Z')
    expect((Date.parse(w.weekEnd) - Date.parse(w.weekStart)) / 3600000).toBe(169)
    expect(w.prevWeekStart).toBe('2026-10-25T04:00:00.000Z')
  })
})

describe('inWindow', () => {
  it('is half open and never matches a blank or bad time', () => {
    expect(inWindow('2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')).toBe(true)
    expect(inWindow('2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')).toBe(false)
    expect(inWindow(null, 'a', 'b')).toBe(false)
    expect(inWindow('junk', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')).toBe(false)
  })
})
