/**
 * KR-94 (owner, 2026-12-16): the setter-ramp pay gate counts THE board-door rule (lib/door-counts.ts loadBoardDoors),
 * the same doors as the Sisu boards. Week boundaries and every other gate rule are unchanged; only the door changes.
 * Before vs after on one fixture: a 30-minute repeat knock on the same pin, a CSV import, and a pin with no coordinates.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { countBoardDoors, knockIsDoor } from '@/lib/door-counts'
import { computeSetterRampWeekWindow, SETTER_RAMP_PAYROLL_TZ } from '@/lib/setter-ramp-utils'
import { syncOrgSetterRampGates } from '@/lib/sync-setter-ramp-core'

const ORG = 'org-1'
const REP = 'rep-1'
const START = new Date(Date.now() - 16 * 86_400_000).toISOString().slice(0, 10) // week 1 is over; the knocks sit in it

function fixture() {
  const start = new Date(`${START}T12:00:00Z`)
  const wk = computeSetterRampWeekWindow(start, 1, SETTER_RAMP_PAYROLL_TZ)
  const t0 = Date.parse(wk.weekStartsAt) + 10 * 3_600_000 // 10 hours into the week
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const knocks = [
    { id: 'k1', org_id: ORG, user_id: REP, lead_id: 'pinA', created_at: at(0), source: 'canvass', disposition: 'not_home' },
    { id: 'k2', org_id: ORG, user_id: REP, lead_id: 'pinA', created_at: at(30), source: 'canvass', disposition: 'not_home' }, // 30-minute repeat
    { id: 'k3', org_id: ORG, user_id: REP, lead_id: 'pinB', created_at: at(40), source: 'csv_import', disposition: null }, // CSV import
    { id: 'k4', org_id: ORG, user_id: REP, lead_id: 'pinNoGeo', created_at: at(50), source: 'canvass', disposition: 'not_home' }, // no coordinates
    { id: 'k5', org_id: ORG, user_id: REP, lead_id: 'pinC', created_at: at(60), source: 'canvass', disposition: 'not_home' },
    { id: 'k6', org_id: ORG, user_id: REP, lead_id: 'pinA', created_at: at(120), source: 'canvass', disposition: 'not_home' }, // 2 h later: a new visit
  ]
  const leads = [
    { id: 'pinA', org_id: ORG, lat: 35.4, lng: -80.6 },
    { id: 'pinB', org_id: ORG, lat: 35.41, lng: -80.61 },
    { id: 'pinNoGeo', org_id: ORG, lat: null, lng: null },
    { id: 'pinC', org_id: ORG, lat: 35.42, lng: -80.62 },
  ]
  return { knocks, leads }
}

test('before vs after on the fixture: the old per-knock pay rule counted 5, the board rule counts 3', () => {
  const { knocks, leads } = fixture()
  const old = knocks.filter((k) => knockIsDoor(k, 'pay')).length // what loadDoorKnocks (pay) counted: every non-CSV knock
  const pins = new Map(leads.map((l) => [l.id, l]))
  const now = countBoardDoors(knocks.map((k) => ({ ...k, lat: pins.get(k.lead_id)?.lat, lng: pins.get(k.lead_id)?.lng })), { repeatMinutes: 60 }).map((d) => d.lead_id)
  expect(old).toBe(5) // k1, k2 (repeat), k4 (no pin), k5, k6
  expect(now).toEqual(['pinA', 'pinC', 'pinA']) // k1, k5, k6: the repeat, the CSV row and the pin with no coordinates are out
})

test('the ramp gate writes the board count into the week row (and nothing else about the week changes)', async () => {
  const { knocks, leads } = fixture()
  const db = createFakeDb(
    {
      orgs: [{ id: ORG, settings: {}, setter_ramp_weekly_floor_amount: 500, setter_ramp_week3_avg_target: 10, setter_ramp_avg_window_weeks: 4 }],
      setter_ramp_enrollments: [{ id: 'e1', org_id: ORG, user_id: REP, start_date: START, status: 'active' }],
      canvass_knocks: knocks,
      leads,
      scheduled_appointments: [],
      setter_ramp_weekly_status: [],
    },
    { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
  )
  await syncOrgSetterRampGates(db.client, ORG)
  const row = db.tables.setter_ramp_weekly_status.find((r) => r.week_number === 1)
  expect(row).toMatchObject({ user_id: REP, doors_knocked: 3, appointments_set: 0, gate_passed: false })
  expect(db.tables.setter_ramp_weekly_status.filter((r) => r.week_number !== 1).every((r) => r.doors_knocked === 0)).toBe(true)
  const start = new Date(`${START}T12:00:00Z`)
  const wk = computeSetterRampWeekWindow(start, 1, SETTER_RAMP_PAYROLL_TZ)
  expect([row!.week_starts_at, row!.week_ends_at]).toEqual([wk.weekStartsAt, wk.weekEndsAt]) // same week boundaries
})

test('company settings that fail to load: the gate skips the person and logs it, and writes no week on a guessed repeat rule', async () => {
  const { knocks, leads } = fixture()
  const db = createFakeDb(
    {
      orgs: [{ id: ORG, settings: {}, setter_ramp_weekly_floor_amount: 500, setter_ramp_week3_avg_target: 10, setter_ramp_avg_window_weeks: 4 }],
      setter_ramp_enrollments: [{ id: 'e1', org_id: ORG, user_id: REP, start_date: START, status: 'active' }],
      canvass_knocks: knocks, leads, scheduled_appointments: [], setter_ramp_weekly_status: [],
    },
    { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
  )
  // The ramp's own columns load; the settings read right after them does not.
  let orgReads = 0
  const client = db.client as unknown as { from: (t: string) => unknown }
  const from = client.from.bind(client)
  const down: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { message: 'timeout' } }) : () => down) })
  client.from = (t) => (t === 'orgs' && ++orgReads > 1 ? down : from(t))
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await syncOrgSetterRampGates(db.client, ORG)).toEqual({ enrollmentsSynced: 1, weeksSynced: 0 })
  expect(db.tables.setter_ramp_weekly_status).toEqual([])
  expect(log).toHaveBeenCalledWith(expect.stringContaining('knocks fetch failed for rep-1'), expect.stringContaining('settings not readable'))
  log.mockRestore()
})

describe('the field-update email and the morning update count the same board doors', () => {
  const at = (min: number) => new Date(Date.parse('2026-12-15T15:00:00.000Z') + min * 60_000).toISOString() // Tue 10am ET
  const knocks = [
    { id: 'k1', org_id: ORG, user_id: REP, lead_id: 'pinA', created_at: at(0), source: 'canvass', disposition: 'not_home' },
    { id: 'k2', org_id: ORG, user_id: REP, lead_id: 'pinA', created_at: at(30), source: 'canvass', disposition: 'not_home' },
    { id: 'k3', org_id: ORG, user_id: REP, lead_id: 'pinB', created_at: at(40), source: 'csv_import', disposition: null },
    { id: 'k4', org_id: ORG, user_id: REP, lead_id: 'pinNoGeo', created_at: at(50), source: 'canvass', disposition: 'not_home' },
    { id: 'k5', org_id: ORG, user_id: REP, lead_id: 'pinC', created_at: at(60), source: 'canvass', disposition: 'not_home' },
  ]
  const leads = [
    { id: 'pinA', org_id: ORG, lat: 35.4, lng: -80.6 },
    { id: 'pinB', org_id: ORG, lat: 35.41, lng: -80.61 },
    { id: 'pinNoGeo', org_id: ORG, lat: null, lng: null },
    { id: 'pinC', org_id: ORG, lat: 35.42, lng: -80.62 },
  ]
  const db = () =>
    createFakeDb(
      { orgs: [{ id: ORG, settings: {} }], users: [{ id: REP, org_id: ORG, full_name: 'Riley Setter', team_id: 't1', active: true }], teams: [{ id: 't1', org_id: ORG, name: 'Team One' }], canvass_knocks: knocks, leads },
      { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
    )
  it('field-update email: 2 doors (old lead rule: 4 — the repeat and the pin with no coordinates counted)', async () => {
    const { fetchSetterFieldUpdateReports } = await import('@/lib/setter-field-update-email')
    const reports = await fetchSetterFieldUpdateReports(db().client, ORG, new Date('2026-12-16T12:00:00.000Z'))
    expect(reports[0].rows.map((r) => [r.repName, r.doors])).toEqual([['Riley Setter', 2]])
  })
  it('morning update / founder week: 2 doors for the same window', async () => {
    const { countDoors } = await import('@/lib/morning-update-metrics')
    expect(await countDoors(db().client, ORG, '2026-12-15T05:00:00.000Z', '2026-12-16T05:00:00.000Z')).toBe(2)
  })
})
