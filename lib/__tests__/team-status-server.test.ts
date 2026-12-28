/** @jest-environment node */
// Team status on the server (2026-12-22): the heartbeat writes at most once a minute (and nothing before its migration), and the
// status list falls back to the clock / appointment / door signals while users.last_seen_at does not exist yet.
const tables: Record<string, unknown[]> = {}
const errors: Record<string, { code: string; message: string } | undefined> = {}
const missingSeen = { on: false }
const updates: Array<{ table: string; set: unknown; ops: string[] }> = []
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: () => ({
    from: (table: string) => {
      const ops: string[] = []
      let selected = ''
      let update: unknown = null
      const q: Record<string, unknown> = {}
      for (const m of ['eq', 'in', 'lte', 'gte', 'or', 'order', 'limit', 'range', 'neq', 'is', 'not', 'lt']) q[m] = (...a: unknown[]) => { ops.push(`${m}:${JSON.stringify(a)}`); return q }
      q.select = (cols: string) => { selected = cols; return q }
      q.update = (set: unknown) => { update = set; return q }
      q.then = (ok: (v: unknown) => unknown) => {
        if (missingSeen.on && (selected.includes('last_seen_at') || (update && 'last_seen_at' in (update as object)))) return Promise.resolve({ data: null, error: { code: '42703', message: 'column users.last_seen_at does not exist' } }).then(ok)
        if (update) { updates.push({ table, set: update, ops }); return Promise.resolve({ data: tables[`${table}:updated`] ?? [], error: null }).then(ok) }
        const user = ops.find((o) => o.startsWith('eq:["user_id"'))
        // The running clocks' read: still running, or stopped since the time it names.
        const since = ops.find((o) => o.startsWith('or:["ended_at.is.null'))?.match(/ended_at\.gte\.([^"]+)/)?.[1]
        const found = (tables[table] ?? []).filter((r) => (!user || (r as { user_id?: string }).user_id === JSON.parse(user.slice(3))[1]) && (!since || !(r as { ended_at?: string | null }).ended_at || (r as { ended_at: string }).ended_at >= since))
        return Promise.resolve({ data: found, error: errors[table] ?? null }).then(ok)
      }
      return q
    },
  }),
}))
jest.mock('@/lib/time-tracking-db', () => ({
  ...jest.requireActual('@/lib/time-tracking-db'),
  loadClockConfig: async () => ({ timeZone: 'America/New_York', settings: { dayFirst: false, autoCloseHours: 6 }, payWeek: {} }),
  clockWeekCutoff: async () => new Date('2026-12-26T05:00:00Z'),
  clockWeekPrevCutoff: async () => new Date('2026-12-19T05:00:00Z'),
  loadWhereLabels: async () => new Map([['job:j1', 'Job 26-0141']]),
}))

import { loadTeamStatus, recordHeartbeat } from '@/lib/team-status-server'

const now = new Date('2026-12-21T19:00:00Z')
beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  missingSeen.on = false
  updates.length = 0
})

describe('recordHeartbeat', () => {
  it('skips without a write when the last beat is under a minute old', async () => {
    expect(await recordHeartbeat({} as never, { id: 'u1', org_id: 'o1', last_seen_at: new Date(now.getTime() - 30_000).toISOString() }, now)).toBe('skipped')
    expect(updates).toHaveLength(0)
  })
  it('writes only its own row, conditional on the stored beat being over a minute old (two tabs write once)', async () => {
    tables['users:updated'] = [{ id: 'u1' }]
    expect(await recordHeartbeat({} as never, { id: 'u1', org_id: 'o1', last_seen_at: null }, now)).toBe('written')
    expect(updates[0].set).toEqual({ last_seen_at: now.toISOString() })
    expect(updates[0].ops).toEqual([`eq:["id","u1"]`, `or:["last_seen_at.is.null,last_seen_at.lt.${new Date(now.getTime() - 60_000).toISOString()}"]`])
    tables['users:updated'] = []
    expect(await recordHeartbeat({} as never, { id: 'u1', org_id: 'o1', last_seen_at: null }, now)).toBe('skipped')
  })
  it('before the migration: nothing written, no error', async () => {
    missingSeen.on = true
    expect(await recordHeartbeat({} as never, { id: 'u1', org_id: 'o1' }, now)).toBe('not_ready')
  })
})

describe('loadTeamStatus', () => {
  const people = [{ id: 'u1', full_name: 'James Carter', role: 'field_tech', last_seen_at: new Date(now.getTime() - 60_000).toISOString() }, { id: 'u2', full_name: 'Morgan Lee', role: 'operations', last_seen_at: new Date(now.getTime() - 2 * 60_000).toISOString() }]
  it('reads the clock, labels the job and adds this week’s hours', async () => {
    tables.users = people
    tables.time_entries = [{ id: 'e1', user_id: 'u1', kind: 'work', started_at: '2026-12-21T12:02:00Z', ended_at: null, production_job_id: 'j1', work_order_id: null, source: 'lead_tap' }]
    const r = await loadTeamStatus({} as never, 'o1', now, { withHours: true })
    expect(r.heartbeatReady).toBe(true)
    expect(r.people[0]).toMatchObject({ name: 'James Carter', role: 'Field Tech', hours: '7.0 h' })
    // The company's auto-close hours (6 here) decide the clock-out alert.
    expect(r.people[0].status.text).toBe('Clocked in 6h — forgot to clock out?')
    // Without the Time page's access, no hours at all.
    expect((await loadTeamStatus({} as never, 'o1', now)).people[0].hours).toBeNull()
    expect(r.people[1].status).toMatchObject({ tier: 'online', online: true })
  })
  it('says "not clocked in" only of someone who has used the clock', async () => {
    tables.users = people
    tables.time_entries = []
    const says = async () => (await loadTeamStatus({} as never, 'o1', now)).people.find((p) => p.userId === 'u2')!.status.text
    expect(await says()).toBe('App open')
    tables.time_entries = [{ id: 'old', user_id: 'u2', kind: 'shift', started_at: '2026-12-01T12:00:00Z', ended_at: '2026-12-01T20:00:00Z', source: 'lead_tap' }]
    expect(await says()).toBe('App open, not clocked in')
  })
  it('someone who clocked out or knocked within the hour is active, not quiet', async () => {
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString()
    tables.users = people.map((u) => ({ ...u, last_seen_at: ago(300) }))
    tables.time_entries = [{ id: 'e1', user_id: 'u1', kind: 'work', started_at: ago(400), ended_at: ago(20), source: 'lead_tap' }]
    tables.canvass_knocks = [{ user_id: 'u2', created_at: ago(40), source: 'canvass' }]
    const got = Object.fromEntries((await loadTeamStatus({} as never, 'o1', now)).people.map((p) => [p.userId, p.status.text]))
    expect(got).toEqual({ u1: 'Active 20 min ago', u2: 'Active 40 min ago' })
    tables.canvass_knocks = []
  })
  it('hides job names for a category-limited viewer', async () => {
    tables.users = people
    tables.time_entries = [{ id: 'e1', user_id: 'u1', kind: 'work', started_at: '2026-12-21T12:02:00Z', ended_at: null, production_job_id: 'j1', work_order_id: null, source: 'lead_tap' }]
    tables.time_entries = [{ id: 'e1', user_id: 'u1', kind: 'work', started_at: '2026-12-21T16:02:00Z', ended_at: null, production_job_id: 'j1', work_order_id: null, source: 'lead_tap' }]
    expect((await loadTeamStatus({} as never, 'o1', now)).people[0].status.text).toBe('On job · Job 26-0141 · since 11:02 AM')
    expect((await loadTeamStatus({} as never, 'o1', now, { hideWhere: true })).people[0].status.text).toBe('Clocked in · since 11:02 AM')
  })
  it('before the heartbeat migration: falls back to the other signals and never says Online', async () => {
    missingSeen.on = true
    tables.users = people.map(({ last_seen_at: _drop, ...u }) => u)
    tables.canvass_knocks = [{ user_id: 'u2', created_at: new Date(now.getTime() - 4 * 60_000).toISOString(), source: 'canvass' }, { user_id: 'u1', created_at: new Date(now.getTime() - 60_000).toISOString(), source: 'csv_import' }]
    const r = await loadTeamStatus({} as never, 'o1', now)
    expect(r.heartbeatReady).toBe(false)
    const byName = Object.fromEntries(r.people.map((p) => [p.name, p.status]))
    expect(byName['Morgan Lee']).toMatchObject({ tier: 'knocking' })
    // A bulk CSV import is not a door: James is offline, not knocking, and never "Online".
    expect(byName['James Carter']).toMatchObject({ tier: 'offline', text: 'No activity today', online: false })
  })
})
