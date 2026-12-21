/**
 * "Flag job starts away from the lot": a job clock-in more than 300 m from the lot is flagged on the entry (still started), no phone
 * location is "No location", nothing is written with the setting off, and a missing column (migration not applied) never fails a tap.
 */
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
jest.mock('@/lib/org-features', () => ({ ...jest.requireActual('@/lib/org-features'), loadOrgFeatures: async () => ({ servicePlans: true }) }))
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/payroll-hours', () => ({
  saveHoursEntries: async () => ({ ok: true, saved: [] }),
  loadPlanForWeek: async () => ({ hourly_rate_override: 20, comp_plans: null }),
}))

import { applyClockTap, type ClockActor } from '@/lib/time-tracking-db'
import { localTimeToInstant, parseClockTap, type ClockTap } from '@/lib/time-tracking'

const TZ = DEFAULT_TIMEZONE
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const WO = '11111111-1111-4111-8111-000000000001'
const JOB = '22222222-2222-4222-8222-000000000001'
const PROP = '33333333-3333-4333-8333-000000000001'
const crew: ClockActor = { via: 'crew_link', orgId: 'org1', subId: 's1' }
const signedIn: ClockActor = { via: 'signed_in', orgId: 'org1', userId: U1 }
const LOT = { lat: 35.4087, lng: -80.5795 }

function seed(startAway: boolean | null) {
  return createFakeDb({
    orgs: [{ id: 'org1', timezone: TZ, settings: { afterPhotos: { startAway } } }],
    users: [{ id: U1, org_id: 'org1', full_name: 'Lead Larry', active: true }],
    sub_contractors: [{ id: 's1', org_id: 'org1', company_name: 'Sod Team', tracks_time: true, active: true }],
    crew_members: [{ id: 'cm1', org_id: 'org1', sub_id: 's1', user_id: U1, is_lead: true }],
    work_orders: [{ id: WO, org_id: 'org1', assigned_sub_id: 's1', job_id: JOB, status: 'scheduled', title: 'Sod — Lot 1' }],
    production_jobs: [{ id: JOB, org_id: 'org1', job_number: '26-0101', status: 'scheduled', billing_mode: 'fixed', property_id: PROP, lat: 10, lng: 10 }],
    properties: [{ id: PROP, org_id: 'org1', lat: LOT.lat, lng: LOT.lng }],
    time_entries: [],
    time_entry_changes: [],
    job_cost_lines: [],
    payroll_periods: [],
    payroll_rep_hours: [],
  })
}
let k = 0
function tap(extra: Record<string, unknown>): ClockTap {
  const at = localTimeToInstant('2026-06-10', '08:00', TZ)!
  const p = parseClockTap({ tapId: `away-${String(++k).padStart(8, '0')}`, action: 'clock_in', at: at.toISOString(), deviceNow: at.toISOString(), userIds: [U1], workOrderId: WO, ...extra })
  if ('error' in p) throw new Error(p.error)
  return p.tap
}
const work = (db: ReturnType<typeof seed>) => db.tables.time_entries.filter((e) => e.kind === 'work')
const now = localTimeToInstant('2026-06-10', '08:01', TZ)!

describe('start away from the lot', () => {
  it('more than 300 m from the LOT (the property, not the job pin) is flagged with the distance; the clock-in still stands', async () => {
    const db = seed(true)
    const r = await applyClockTap(db.client as never, crew, tap({ lat: 35.4123, lng: -80.5795 }), now)
    expect(r).toMatchObject({ ok: true, done: 1 })
    expect(work(db)[0]).toMatchObject({ start_flag: 'away', start_lat: 35.4123 })
    expect(Number(work(db)[0].start_distance_m)).toBeGreaterThan(300)
  })
  it('within 300 m: no flag; no phone location: "No location"', async () => {
    const near = seed(true)
    await applyClockTap(near.client as never, crew, tap({ lat: 35.4088, lng: -80.5795 }), now)
    expect(work(near)[0].start_flag ?? null).toBeNull()
    const none = seed(true)
    await applyClockTap(none.client as never, crew, tap({}), now)
    expect(work(none)[0]).toMatchObject({ start_flag: 'no_location' })
  })
  it('setting off: nothing flagged and no location stored (location only when the company asks)', async () => {
    const db = seed(false)
    await applyClockTap(db.client as never, crew, tap({ lat: 35.5, lng: -80.5 }), now)
    expect(work(db)[0].start_flag ?? null).toBeNull()
    expect(work(db)[0].start_lat ?? null).toBeNull()
  })
  it('never on a signed-in (job card) clock-in: crew link job starts only, and no location kept', async () => {
    const db = seed(true)
    await applyClockTap(db.client as never, signedIn, tap({ lat: 35.5, lng: -80.5 }), now)
    expect(work(db)).toHaveLength(1)
    expect(work(db)[0].start_flag ?? null).toBeNull()
    expect(work(db)[0].start_lat ?? null).toBeNull()
  })
  it('setting never saved (company default) is ON for every company (owner decision 2026-12-21)', async () => {
    const db = seed(null)
    await applyClockTap(db.client as never, crew, tap({}), now)
    expect(work(db)[0]).toMatchObject({ start_flag: 'no_location' })
    const far = seed(null)
    await applyClockTap(far.client as never, crew, tap({ lat: 35.4123, lng: -80.5795 }), now)
    expect(work(far)[0]).toMatchObject({ start_flag: 'away', start_lat: 35.4123 })
  })
  it('no afterPhotos object saved at all is ON too; an explicit false still wins', async () => {
    const db = seed(null)
    db.tables.orgs[0].settings = {}
    await applyClockTap(db.client as never, crew, tap({}), now)
    expect(work(db)[0]).toMatchObject({ start_flag: 'no_location' })
  })
  it('before the migration (no start_flag column) the tap still succeeds', async () => {
    const db = seed(true)
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const realFrom = client.from.bind(client)
    const wrapped = {
      ...client,
      from: (t: string) => {
        const q = realFrom(t)
        if (t !== 'time_entries') return q
        const realUpdate = (q.update as (v: Record<string, unknown>) => unknown).bind(q)
        q.update = (v: Record<string, unknown>) => {
          if ('start_flag' in v) {
            const fail = { error: { code: 'PGRST204', message: "Could not find the 'start_flag' column of 'time_entries'" } }
            const c: Record<string, unknown> = { then: (res: (x: unknown) => unknown) => res(fail) }
            for (const m of ['eq', 'is', 'in']) c[m] = () => c
            return c
          }
          return realUpdate(v)
        }
        return q
      },
    }
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const r = await applyClockTap(wrapped as never, crew, tap({ lat: 35.5, lng: -80.5 }), now)
    spy.mockRestore()
    expect(r).toMatchObject({ ok: true, done: 1 })
    expect(work(db)).toHaveLength(1)
  })
})
