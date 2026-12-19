import { firstNameOf, greetingForHour, parseDailyWelcomePatch, readDailyWelcomeEnabled, welcomeDateLabel, welcomeDue, welcomeHiddenOnPath } from '@/lib/daily-welcome'
import { loadDailyWelcome, stampDailyWelcome } from '@/lib/daily-welcome-server'
import { hourInZone, ymdInZone } from '@/lib/timezone'

const setUserPref = jest.fn(async (..._a: unknown[]) => ({ ok: true, found: true }))
jest.mock('@/lib/user-prefs', () => ({ setUserPref: (...a: unknown[]) => setUserPref(...a) }))

function fakeAdmin(row: { timezone?: string | null; enabled?: unknown } | null, error: unknown = null) {
  const calls: Array<[string, unknown]> = []
  const q = { select: () => q, eq: (c: string, v: unknown) => (calls.push([c, v]), q), maybeSingle: async () => ({ data: row, error }) }
  return { client: { from: (t: string) => (calls.push(['from', t]), q) } as never, calls }
}

const NY = 'America/New_York'
const who = { id: 'u1', org_id: 'o1', full_name: 'Nathan Hall', ui_prefs: { fileSections: ['jobs'] } }

describe('daily welcome helpers', () => {
  it('is on unless the company saved false', () => {
    expect(readDailyWelcomeEnabled({})).toBe(true)
    expect(readDailyWelcomeEnabled(null)).toBe(true)
    expect(readDailyWelcomeEnabled({ daily_welcome_enabled: false })).toBe(false)
    expect(readDailyWelcomeEnabled({ daily_welcome_enabled: 'false' })).toBe(true)
  })

  it('parses only a boolean switch', () => {
    expect(parseDailyWelcomePatch({ enabled: false })).toEqual({ set: { daily_welcome_enabled: false } })
    expect(parseDailyWelcomePatch({ enabled: 'no' })).toHaveProperty('error')
    expect(parseDailyWelcomePatch({})).toHaveProperty('error')
  })

  it('greets by the hour', () => {
    expect([3, 4, 11, 12, 16, 17, 23].map(greetingForHour)).toEqual(['Good evening', 'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening'])
  })

  it('writes the date like the owner’s mock', () => {
    expect(welcomeDateLabel('2026-12-18')).toBe('Friday, December 18, 2026')
    expect(welcomeDateLabel('nope')).toBe('')
  })

  it('takes the first name, or nothing', () => {
    expect(firstNameOf('  Nathan   Hall ')).toBe('Nathan')
    expect(firstNameOf(null)).toBe('')
  })

  it('is due once per company day, never in a support session or when off', () => {
    expect(welcomeDue({ enabled: true, support: false, uiPrefs: null, today: '2026-12-18' })).toBe(true)
    expect(welcomeDue({ enabled: true, support: false, uiPrefs: { lastWelcomeDate: '2026-12-17' }, today: '2026-12-18' })).toBe(true)
    expect(welcomeDue({ enabled: true, support: false, uiPrefs: { lastWelcomeDate: '2026-12-18' }, today: '2026-12-18' })).toBe(false)
    expect(welcomeDue({ enabled: true, support: true, uiPrefs: null, today: '2026-12-18' })).toBe(false)
    expect(welcomeDue({ enabled: false, support: false, uiPrefs: null, today: '2026-12-18' })).toBe(false)
  })

  it('never shows on public pages, OAuth, support or the harness', () => {
    for (const p of ['/q/abc', '/m/abc', '/sign/abc', '/portal', '/portal/visits', '/crew/day/tok', '/login', '/', '/oauth/resume', '/support', '/support/plans', '/dev-harness/x', null]) expect(welcomeHiddenOnPath(p)).toBe(true)
    for (const p of ['/today', '/customers/1', '/canvass', '/ops/jobs']) expect(welcomeHiddenOnPath(p)).toBe(false)
  })
})

describe('company day and hour across clock changes (March + November)', () => {
  it('spring forward: 2026-03-08 in New York', () => {
    expect(ymdInZone(new Date('2026-03-08T06:30:00Z'), NY)).toBe('2026-03-08') // 1:30 EST
    expect(hourInZone(new Date('2026-03-08T06:30:00Z'), NY)).toBe(1)
    expect(hourInZone(new Date('2026-03-08T07:30:00Z'), NY)).toBe(3) // 3:30 EDT (2 am skipped)
    expect(hourInZone(new Date('2026-03-08T12:00:00Z'), NY)).toBe(8)
  })
  it('fall back: 2026-11-01 in New York', () => {
    expect(hourInZone(new Date('2026-11-01T05:30:00Z'), NY)).toBe(1) // 1:30 EDT
    expect(hourInZone(new Date('2026-11-01T06:30:00Z'), NY)).toBe(1) // 1:30 EST again
    expect(hourInZone(new Date('2026-11-01T13:00:00Z'), NY)).toBe(8)
    expect(ymdInZone(new Date('2026-11-02T04:30:00Z'), NY)).toBe('2026-11-01') // 11:30 pm EST
  })
  it('midnight hour reads 0, not 24', () => {
    expect(hourInZone(new Date('2026-12-18T05:15:00Z'), NY)).toBe(0)
  })
})

describe('loadDailyWelcome / stampDailyWelcome', () => {
  beforeEach(() => setUserPref.mockClear())

  it('builds the card in the company zone: an evening in New York is still that day, not the UTC next day', async () => {
    const { client, calls } = fakeAdmin({ timezone: NY, enabled: null })
    const w = await loadDailyWelcome(client, who, { support: false, now: new Date('2026-12-19T02:00:00Z') }) // 9 pm Dec 18 in NY
    expect(w).toMatchObject({ today: '2026-12-18', greeting: 'Good evening', firstName: 'Nathan', dateLabel: 'Friday, December 18, 2026' })
    expect(w!.quote.text).toBeTruthy()
    expect(calls).toContainEqual(['id', 'o1'])
  })

  it('uses another company’s own zone', async () => {
    const { client } = fakeAdmin({ timezone: 'America/Los_Angeles', enabled: true })
    const w = await loadDailyWelcome(client, who, { support: false, now: new Date('2026-12-18T16:00:00Z') })
    expect(w).toMatchObject({ today: '2026-12-18', greeting: 'Good morning' })
  })

  it('answers null when already shown today, when off, in a support session, or when the company cannot be read', async () => {
    const now = new Date('2026-12-18T14:00:00Z')
    expect(await loadDailyWelcome(fakeAdmin({ timezone: NY }).client, { ...who, ui_prefs: { lastWelcomeDate: '2026-12-18' } }, { support: false, now })).toBeNull()
    expect(await loadDailyWelcome(fakeAdmin({ timezone: NY, enabled: false }).client, who, { support: false, now })).toBeNull()
    expect(await loadDailyWelcome(fakeAdmin({ timezone: NY }).client, who, { support: true, now })).toBeNull()
    expect(await loadDailyWelcome(fakeAdmin(null, { message: 'boom' }).client, who, { support: false, now })).toBeNull()
  })

  it('stamps the company day through the one per-key writer', async () => {
    const { client } = fakeAdmin({ timezone: NY })
    const r = await stampDailyWelcome(client, who, new Date('2026-12-19T02:00:00Z'))
    expect(r).toEqual({ ok: true, today: '2026-12-18' })
    expect(setUserPref).toHaveBeenCalledWith(client, { userId: 'u1', orgId: 'o1' }, 'lastWelcomeDate', '2026-12-18')
  })
})
