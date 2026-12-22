/** @jest-environment node */
const pushes: Array<{ user: string; title: string; body: string }> = []
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: (user: string, title: string, body: string) => pushes.push({ user, title, body }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

import { alertText, crewLinesFor, mergeLines, notifyCrewLeads, type AlertLines } from '@/lib/schedule-crew-alerts'
import { tomorrowLine } from '@/lib/crew-tomorrow'

const TODAY = '2027-03-15' // Monday
const NOW = new Date('2027-03-15T14:00:00Z')
const L = 'Golden · Lot 12'

describe('crew lead heads-up lines (written by the writers, from what they read and wrote)', () => {
  it('only today and tomorrow matter', () => {
    expect(crewLinesFor({ workOrderId: '1', fromCrew: 'a', fromDay: '2027-03-20', toCrew: 'a', toDay: '2027-03-22' }, L, TODAY).size).toBe(0)
  })
  it('same crew new day, crew change, tray to today', () => {
    expect(Array.from(crewLinesFor({ workOrderId: '1', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: '2027-03-18' }, L, TODAY))).toEqual([['a', `${L} moved to Thu`]])
    expect(Array.from(crewLinesFor({ workOrderId: '1', fromCrew: 'a', fromDay: '2027-03-16', toCrew: 'b', toDay: '2027-03-16' }, L, TODAY))).toEqual([['a', `${L} is off your tomorrow`], ['b', `${L} added for tomorrow`]])
    expect(Array.from(crewLinesFor({ workOrderId: '1', fromCrew: null, fromDay: null, toCrew: 'c', toDay: TODAY }, L, TODAY))).toEqual([['c', `${L} added for today`]])
  })
  it('a change put back where it started (Undo) drops its line', () => {
    let lines: AlertLines = {}
    lines = mergeLines(lines, { workOrderId: '1', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: '2027-03-16' }, `${L} moved to tomorrow`)
    expect(Object.values(lines).map((x) => x.line)).toEqual([`${L} moved to tomorrow`])
    lines = mergeLines(lines, { workOrderId: '1', fromCrew: 'a', fromDay: '2027-03-16', toCrew: 'a', toDay: TODAY }, `${L} moved to today`)
    expect(lines).toEqual({})
    expect(alertText(['x', 'y'])).toEqual({ title: '2 schedule changes', body: 'x · y' })
  })
})

/** A tiny in-memory db: work_orders, properties, crew_members, notifications (enough for notifyCrewLeads). */
function fakeDb() {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    work_orders: [{ id: 'w1', org_id: 'o', job_id: null, property_id: 'p1', service_plan_id: null }],
    properties: [{ id: 'p1', org_id: 'o', community: 'Golden', lot: '12', address_text: '1 Elm' }],
    crew_members: [{ org_id: 'o', sub_id: 'a', user_id: 'lead-a', is_lead: true }, { org_id: 'o', sub_id: 'a', user_id: 'member', is_lead: false }],
    notifications: [],
  }
  let n = 0
  const from = (t: string) => {
    let rows = () => tables[t]
    const filters: Array<(r: Record<string, unknown>) => boolean> = []
    let patch: Record<string, unknown> | null = null
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      gte: (k: string, v: string) => (filters.push((r) => String(r[k]) >= v), q),
      order: () => q,
      limit: () => q,
      update: (p: Record<string, unknown>) => ((patch = p), q),
      insert: (row: Record<string, unknown>) => (tables[t].push({ id: `n${++n}`, org_id: 'o', created_at: NOW.toISOString(), read_at: null, ...row }), Promise.resolve({ error: null })),
      maybeSingle: () => Promise.resolve({ data: rows().filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
      then: (f: (v: unknown) => unknown) => {
        const hit = rows().filter((r) => filters.every((fn) => fn(r)))
        if (patch) hit.forEach((r) => Object.assign(r, patch))
        return Promise.resolve(f({ data: hit, error: null }))
      },
    }
    void rows
    return q
  }
  return { client: { from } as never, tables }
}

describe('notifyCrewLeads: one bell + one push, coalesced, undo leaves nothing new', () => {
  it('drop, drop again, undo inside a minute = one push; the bell row ends saying the day is as it was', async () => {
    pushes.length = 0
    const db = fakeDb()
    await notifyCrewLeads(db.client, 'o', 'office', { workOrderId: 'w1', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: '2027-03-16' }, NOW)
    expect(pushes).toEqual([{ user: 'lead-a', title: 'Schedule change', body: 'Golden · Lot 12 moved to tomorrow' }])
    await notifyCrewLeads(db.client, 'o', 'office', { workOrderId: 'w1', fromCrew: 'a', fromDay: '2027-03-16', toCrew: 'a', toDay: '2027-03-17' }, NOW)
    await notifyCrewLeads(db.client, 'o', 'office', { workOrderId: 'w1', fromCrew: 'a', fromDay: '2027-03-17', toCrew: 'a', toDay: TODAY }, NOW)
    expect(pushes).toHaveLength(1)
    expect(db.tables.notifications).toHaveLength(1)
    expect(db.tables.notifications[0]).toMatchObject({ recipient_user_id: 'lead-a', type: 'crew_schedule_moved', body: 'A change was undone. Your day is as it was.' })
  })
  it('no person (crew roll, nightly) or nothing on today / tomorrow: nothing at all', async () => {
    pushes.length = 0
    const db = fakeDb()
    await notifyCrewLeads(db.client, 'o', null, { workOrderId: 'w1', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: '2027-03-16' }, NOW)
    await notifyCrewLeads(db.client, 'o', 'office', { workOrderId: 'w1', fromCrew: 'a', fromDay: '2027-03-20', toCrew: 'a', toDay: '2027-03-22' }, NOW)
    expect(pushes).toHaveLength(0)
    expect(db.tables.notifications).toHaveLength(0)
  })
})

describe('crew page Tomorrow line', () => {
  it('counts every stop and names the first in route order; nothing booked = no line', () => {
    expect(tomorrowLine([{ where: '9 Oak', order: 2 }, { where: '1 Elm', order: 1 }], [{ where: 'Pafford · Lot 16', order: null }])).toBe('Tomorrow: 3 stops, first 1 Elm')
    expect(tomorrowLine([], [])).toBeNull()
  })
})
