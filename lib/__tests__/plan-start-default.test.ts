/** @jest-environment node */
/** planStartDefault = the company's today + 7, whatever the UTC clock says (DST changes, evening hours that are already tomorrow in UTC). */
import { planStartDefault } from '@/lib/quotes/recurring-lines'

let zone = 'America/New_York'
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => zone }))

afterEach(() => jest.useRealTimers())
const at = (iso: string) => jest.useFakeTimers().setSystemTime(new Date(iso))
const run = () => planStartDefault({} as never, 'o1')

describe('planStartDefault', () => {
  it('late evening Eastern is already tomorrow in UTC: still the company day + 7 (Fri Dec 4 23:30 ET = Dec 5 04:30Z -> Dec 11)', async () => {
    at('2026-12-05T04:30:00Z')
    expect(await run()).toBe('2026-12-11')
  })
  it('the evening before spring-forward (Sat Mar 13 2027 22:00 EST = Mar 14 03:00Z) -> Mar 20', async () => {
    at('2027-03-14T03:00:00Z')
    expect(await run()).toBe('2027-03-20')
  })
  it('the morning after spring-forward (Sun Mar 14 2027 08:00 EDT = 12:00Z) -> Mar 21', async () => {
    at('2027-03-14T12:00:00Z')
    expect(await run()).toBe('2027-03-21')
  })
  it('the evening before fall-back (Sat Nov 6 2027 22:00 EDT = Nov 7 02:00Z) -> Nov 13, across the change', async () => {
    at('2027-11-07T02:00:00Z')
    expect(await run()).toBe('2027-11-13')
  })
  it('the night of fall-back (Sun Nov 7 2027 23:30 EST = Nov 8 04:30Z) -> Nov 14', async () => {
    at('2027-11-08T04:30:00Z')
    expect(await run()).toBe('2027-11-14')
  })
  it('a week that crosses the spring change from late February still lands 7 calendar days on', async () => {
    at('2027-03-09T04:30:00Z') // Mar 8 23:30 EST
    expect(await run()).toBe('2027-03-15')
  })
  it('a Pacific company on the same instant gets ITS day (Dec 4 20:30 PST -> Dec 11), not the Eastern one', async () => {
    zone = 'America/Los_Angeles'
    at('2026-12-05T04:30:00Z')
    expect(await run()).toBe('2026-12-11')
    zone = 'America/New_York'
  })
  it('a package starts on the 1st of the first month at least 7 days out, from the company day (late evening, DST nights)', async () => {
    const pkg = () => planStartDefault({} as never, 'o1', 'package')
    at('2026-12-05T04:30:00Z') // Fri Dec 4 23:30 ET -> Dec 11 -> Jan 1
    expect(await pkg()).toBe('2027-01-01')
    at('2026-12-26T04:30:00Z') // Fri Dec 25 23:30 ET -> exactly 7 days -> Jan 1 (in UTC it is already Dec 26 -> would be Feb 1)
    expect(await pkg()).toBe('2027-01-01')
    at('2027-03-14T03:00:00Z') // spring-forward night, Sat Mar 13 22:00 EST -> Apr 1
    expect(await pkg()).toBe('2027-04-01')
    at('2027-10-25T03:30:00Z') // Sun Oct 24 23:30 EDT -> Oct 31 -> Nov 1 (crosses fall-back week)
    expect(await pkg()).toBe('2027-11-01')
  })
  it('a time zone read that fails gives no date (the builder then falls back to the picker)', async () => {
    jest.resetModules()
    jest.doMock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => { throw new Error('x') } }))
    const { planStartDefault: p } = await import('@/lib/quotes/recurring-lines')
    expect(await p({} as never, 'o1')).toBeNull()
  })
})
