/** @jest-environment node */
// Team status — who's where (2026-12-22): precedence, the clocked-in-too-long flag, times in the company zone, the heartbeat
// throttle, who may see it, and the fallback before users.last_seen_at exists.
import { heartbeatDue, hoursLabel, lastSeenLabel, mayViewTeamStatus, sortTeam, teamStatusFor } from '@/lib/team-status'
import { todayGreeting } from '@/lib/today-greeting'

const NY = 'America/New_York'
const now = new Date('2026-12-21T19:00:00Z') // 2:00 PM in New York
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString()

describe('status precedence', () => {
  const all = { clock: { startedAt: ago(60 * 7), where: 'Golden Lot 18' }, appointment: { startsAt: ago(10), label: null }, lastKnockAt: ago(2), lastSeenAt: ago(1) }
  it('on job beats an appointment, doors and being online', () => {
    expect(teamStatusFor(all, now, NY)).toMatchObject({ tier: 'on_job', text: 'On job · Golden Lot 18 · since 7:00 AM', tone: 'green', online: true })
  })
  it('then the appointment, then knocking, then online, then active, then offline', () => {
    expect(teamStatusFor({ ...all, clock: null }, now, NY)).toMatchObject({ tier: 'appointment', text: 'At appointment · 1:50 PM', tone: 'green' })
    expect(teamStatusFor({ ...all, clock: null, appointment: null }, now, NY)).toMatchObject({ tier: 'knocking', text: 'Knocking · last door 2 min ago' })
    expect(teamStatusFor({ lastSeenAt: ago(3) }, now, NY)).toMatchObject({ tier: 'online', text: 'App open, not clocked in', tone: 'blue', online: true })
    expect(teamStatusFor({ lastSeenAt: ago(3) }, now, NY, { timeClock: false }).text).toBe('App open')
    expect(teamStatusFor({ lastSeenAt: ago(12) }, now, NY)).toMatchObject({ tier: 'active', text: 'Active 12 min ago', online: false })
    expect(teamStatusFor({ lastSeenAt: ago(60 * 3) }, now, NY)).toMatchObject({ tier: 'offline', text: 'Last seen today 11:00 AM' })
    expect(teamStatusFor({ lastSeenAt: null }, now, NY)).toMatchObject({ tier: 'offline', text: 'Offline' })
  })
  it('a door older than 15 minutes is not knocking; within the hour they are still active', () => {
    expect(teamStatusFor({ lastKnockAt: ago(16) }, now, NY)).toMatchObject({ tier: 'active', text: 'Active 16 min ago' })
    expect(teamStatusFor({ lastKnockAt: ago(61) }, now, NY).tier).toBe('offline')
    expect(teamStatusFor({ clockedOutAt: ago(5), lastSeenAt: ago(200) }, now, NY).text).toBe('Active 5 min ago')
  })
  it('a day clock with no job says clocked in; a running break says on break', () => {
    expect(teamStatusFor({ clock: { startedAt: ago(30), where: null } }, now, NY).text).toBe('Clocked in · since 1:30 PM')
    expect(teamStatusFor({ clock: { startedAt: ago(200), where: 'Lot 2', onBreak: { since: ago(12) } } }, now, NY)).toMatchObject({ tier: 'on_break', text: 'On break · 12 min', tone: 'amber' })
  })
})

describe('clocked in too long', () => {
  it('past the company’s auto-close hours is red and asks about the clock-out (even on a break); default 12', () => {
    const s = teamStatusFor({ clock: { startedAt: ago(11 * 60 + 5), where: 'Lot 2', onBreak: { since: ago(5) } } }, now, NY, { alertHours: 10 })
    expect(s).toMatchObject({ text: 'Clocked in 11h — forgot to clock out?', tone: 'red', alert: true })
    expect(teamStatusFor({ clock: { startedAt: ago(11 * 60 + 5), where: null } }, now, NY).alert).toBe(false)
    expect(teamStatusFor({ clock: { startedAt: ago(12 * 60 + 5), where: null } }, now, NY).text).toBe('Clocked in 12h — forgot to clock out?')
  })
  it('alerts sort first', () => {
    const p = (name: string, s: ReturnType<typeof teamStatusFor>) => ({ name, status: s })
    const list = sortTeam([p('Ann', teamStatusFor({ lastSeenAt: ago(1) }, now, NY)), p('Bo', teamStatusFor({ clock: { startedAt: ago(800), where: null } }, now, NY)), p('Cy', teamStatusFor({ clock: { startedAt: ago(30), where: null } }, now, NY))])
    expect(list.map((x) => x.name)).toEqual(['Bo', 'Cy', 'Ann'])
  })
})

describe('company time zone', () => {
  it('formats in the company zone, not the server’s', () => {
    expect(teamStatusFor({ clock: { startedAt: '2026-12-21T15:02:00Z', where: null } }, now, NY).text).toBe('Clocked in · since 10:02 AM')
    expect(teamStatusFor({ clock: { startedAt: '2026-12-21T15:02:00Z', where: null } }, now, 'America/Los_Angeles').text).toBe('Clocked in · since 7:02 AM')
  })
  it('right on both clock-change days (March and November)', () => {
    // 2026-03-08: New York springs forward at 2 AM. 14:00Z = 10:00 AM EDT.
    expect(teamStatusFor({ clock: { startedAt: '2026-03-08T14:00:00Z', where: null } }, new Date('2026-03-08T15:00:00Z'), NY).text).toBe('Clocked in · since 10:00 AM')
    // 2026-11-01: falls back at 2 AM. 14:00Z = 9:00 AM EST.
    expect(teamStatusFor({ clock: { startedAt: '2026-11-01T14:00:00Z', where: null } }, new Date('2026-11-01T15:00:00Z'), NY).text).toBe('Clocked in · since 9:00 AM')
  })
  it('"last seen" is the company’s day: late evening UTC is still today in New York', () => {
    const evening = new Date('2026-12-22T03:30:00Z') // 10:30 PM Dec 21 in New York
    expect(lastSeenLabel('2026-12-21T23:00:00Z', evening, NY)).toBe('today 6:00 PM')
    expect(lastSeenLabel('2026-12-19T23:00:00Z', evening, NY)).toBe('Sat 6:00 PM')
  })
  it('the greeting uses the company clock', () => {
    expect(todayGreeting(now, NY, 'Evan Waltz')).toEqual({ dateLabel: 'Monday, Dec 21', greeting: 'Good afternoon, Evan.' })
    expect(todayGreeting(new Date('2026-12-22T03:30:00Z'), NY, null)).toEqual({ dateLabel: 'Monday, Dec 21', greeting: 'Good evening.' })
    expect(todayGreeting(new Date('2026-12-22T03:30:00Z'), 'Europe/London', 'Evan').greeting).toBe('Good evening, Evan.') // before 4am, as the daily pop-up says
    expect(todayGreeting(new Date('2026-12-22T05:30:00Z'), 'Europe/London', 'Evan').greeting).toBe('Good morning, Evan.')
  })
})

describe('before the heartbeat column exists', () => {
  it('no Online / Active / Last seen: lastSeenAt is absent and status comes from the other signals', () => {
    expect(teamStatusFor({}, now, NY)).toMatchObject({ tier: 'offline', text: 'No activity today', tone: 'muted', online: false })
    expect(teamStatusFor({ lastKnockAt: ago(3) }, now, NY).tier).toBe('knocking')
    // People with a live status come first; the unknown ones last.
    const p = (name: string, sig: Parameters<typeof teamStatusFor>[0]) => ({ name, status: teamStatusFor(sig, now, NY) })
    expect(sortTeam([p('Ann', {}), p('Bo', { lastKnockAt: ago(3) }), p('Cy', { clock: { startedAt: ago(30), where: null } })]).map((x) => x.name)).toEqual(['Cy', 'Bo', 'Ann'])
  })
})

describe('heartbeat throttle and access', () => {
  it('writes at most once a minute', () => {
    expect(heartbeatDue(null, now)).toBe(true)
    expect(heartbeatDue(new Date(now.getTime() - 59_000).toISOString(), now)).toBe(false)
    expect(heartbeatDue(new Date(now.getTime() - 60_000).toISOString(), now)).toBe(true)
  })
  it('owners and office only, setting on, never field roles', () => {
    expect(mayViewTeamStatus({ superuser: true, canJobBoard: false, fieldRole: false, settingOn: true })).toBe(true)
    expect(mayViewTeamStatus({ superuser: false, canJobBoard: true, fieldRole: false, settingOn: true })).toBe(true)
    expect(mayViewTeamStatus({ superuser: false, canJobBoard: false, fieldRole: false, settingOn: true })).toBe(false)
    expect(mayViewTeamStatus({ superuser: false, canJobBoard: true, fieldRole: true, settingOn: true })).toBe(false)
    expect(mayViewTeamStatus({ superuser: true, canJobBoard: true, fieldRole: false, settingOn: false })).toBe(false)
  })
  it('hours: blank is a dash, not 0', () => {
    expect(hoursLabel(0)).toBe('—')
    expect(hoursLabel(36 * 3600)).toBe('36.0 h')
  })
})
