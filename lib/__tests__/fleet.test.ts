/** @jest-environment node */
/**
 * Fleet & equipment (owner decisions 2026-12-22): kind-specific fields, a status nobody types (problem > due > clocked in >
 * assigned > shop), service by date OR miles OR hours (whichever first, company day), one Task per piece / due item / due day,
 * the crew's "All good" and "Something's wrong" (one log + one Task, resends are no-ops), a repair closes the problem, no money
 * anywhere, "Before you roll" machine matching, add several, swap, and the Today lines.
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
// The stored picture's bytes (lib/storage-head.ts reads them over the network): FAKE_HEADS per path.
jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => false }))
jest.mock('@/lib/today-crews', () => ({
  loadCrewWork: async () => ({
    bookings: [
      { id: 'w1', jobId: 'j1', start: '2026-12-22', installDays: 1, time: '8:00 AM', where: 'Lot 12, Summerfield', crewKey: '00000000-0000-4000-8000-000000000050', crew: 'Crew A', pill: 'scheduled', trade: null },
      { id: 'w2', jobId: 'j2', start: '2026-12-22', installDays: 1, time: '7:00 AM', where: 'Lot 9', crewKey: '00000000-0000-4000-8000-000000000050', crew: 'Crew A', pill: 'done', trade: null },
    ],
    jobs: [],
    visits: [],
  }),
}))

import { readFileSync } from 'fs'
import { join } from 'path'

import type { SupabaseClient } from '@supabase/supabase-js'

import { beforeYouRoll, crewDueSoon, dueItems, fleetStatus, guessKind, KIND_FIELDS, parseEquipmentInput, parseLogInput, parseSeveral, swapCandidate, type CrewGear, type FleetFacts } from '@/lib/equipment'
import { assignManyEquipment, createSeveralEquipment, ensureEquipmentServiceTasks, fleetTaskId, fleetTaskItems, listEquipment, serviceTaskId, updateEquipment, type StockActor } from '@/lib/equipment-db'
import { FAKE_HEADS } from '@/lib/test-helpers/storage-head-fake'
import { addEquipmentLog, attachProblemPhoto, crewAllGood, crewReportProblem, ensureProblemTasks, listEquipmentLogs, loadCrewChecks, loadCrewFleet, loadFleetNeedsYou, registerProblemPhoto } from '@/lib/equipment-logs-db'
import { buildNeedsYouStrip } from '@/lib/needs-you-strip'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { zonedInstant } from '@/lib/timezone'

const ORG = '11111111-1111-4111-8111-111111111111'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OWNER, OPS, LEAD, TRUCK, TRAILER, MOWER, WASHER, TRUCK5, ITEM_MOWER, ITEM_WASHER] = [1, 2, 3, 10, 11, 12, 13, 14, 30, 31].map(id)
const CREW_A = id(50)
const CREW_B = id(51)
// Tue Dec 22 2026, 10:00 AM in New York.
const NOW = new Date('2026-12-22T15:00:00Z')
const TODAY = '2026-12-22'

const blank = { kind: null, serial: null, notes: null, holder_user_id: null, service_every_days: null, service_due_on: null, last_serviced_on: null, service_assignee_user_id: null, service_task_due_on: null, service_task_id: null, active: true, plate: null, vin: null, registration_expires_on: null, insurance_expires_on: null, odometer: null, hour_meter: null, service_every_miles: null, service_every_hours: null, last_service_odometer: null, last_service_hours: null, crew_sub_id: null, machine_item_id: null, service_task_key: null, registration_task_due_on: null, insurance_task_due_on: null }

let seq = 900
function make(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
      users: [
        { id: OWNER, org_id: ORG, active: true, full_name: 'Owner', role: 'owner', created_at: '2026-01-01' },
        { id: OPS, org_id: ORG, active: true, full_name: 'Office', role: 'operations', created_at: '2026-02-01' },
        { id: LEAD, org_id: ORG, active: true, full_name: 'Juan', role: 'field_tech', created_at: '2026-03-01' },
      ],
      sub_contractors: [
        { id: CREW_A, org_id: ORG, company_name: 'Crew A', active: true, tracks_time: true },
        { id: CREW_B, org_id: ORG, company_name: 'Crew B', active: true, tracks_time: true },
      ],
      crew_members: [{ id: id(60), org_id: ORG, sub_id: CREW_A, user_id: LEAD, is_lead: true }],
      equipment: [
        { ...blank, id: TRUCK, org_id: ORG, name: 'Truck 3', asset_kind: 'vehicle', plate: 'ABC123', odometer: 14_800, service_every_miles: 5000, last_service_odometer: 10_000, last_serviced_on: '2026-09-01', registration_expires_on: '2027-01-02', crew_sub_id: CREW_A },
        { ...blank, id: TRAILER, org_id: ORG, name: 'Trailer B', asset_kind: 'trailer', crew_sub_id: CREW_A },
        { ...blank, id: MOWER, org_id: ORG, name: 'Mower 2', asset_kind: 'machine', machine_item_id: ITEM_MOWER, hour_meter: 95, service_every_hours: 50, last_service_hours: 50, crew_sub_id: CREW_A },
        { ...blank, id: WASHER, org_id: ORG, name: 'Washer 03', asset_kind: 'machine', machine_item_id: ITEM_WASHER, crew_sub_id: CREW_B },
        { ...blank, id: TRUCK5, org_id: ORG, name: 'Truck 5', asset_kind: 'vehicle' },
      ],
      equipment_logs: [],
      time_entries: [],
      pricebook_items: [
        { id: ITEM_MOWER, org_id: ORG, name: 'Mower', unit: 'hour', active: true, is_labor: false },
        { id: ITEM_WASHER, org_id: ORG, name: 'Pressure washer', unit: 'hour', active: true, is_labor: false },
      ],
      reminders: [], notifications: [], ai_audit_log: [], customers: [], production_jobs: [], referral_partners: [], properties: [], leads: [], custom_roles: [],
      ...extra,
    },
    { idFactory: () => id(seq++) }
  )
}
const owner: StockActor = { id: OWNER, orgId: ORG, manage: true }
const crewA = { orgId: ORG, subId: CREW_A, crewName: 'Crew A' }
const admin = (db: ReturnType<typeof make>) => db.client as unknown as SupabaseClient
const facts = (o: Partial<FleetFacts>): FleetFacts => ({ assetKind: null, serviceDueOn: null, serviceEveryMiles: null, serviceEveryHours: null, odometer: null, hourMeter: null, lastServiceOdometer: null, lastServiceHours: null, registrationExpiresOn: null, insuranceExpiresOn: null, ...o })

describe('kinds and their fields', () => {
  test('each kind has only its own fields; saving a kind clears the others', async () => {
    expect(KIND_FIELDS.tool).toEqual([])
    expect(KIND_FIELDS.trailer).toEqual(['plate', 'registrationExpiresOn'])
    expect(KIND_FIELDS.machine).toContain('hourMeter')
    expect(KIND_FIELDS.vehicle).not.toContain('hourMeter')
    expect(parseEquipmentInput({ name: 'X', assetKind: 'boat' }, { requireName: true })).toMatchObject({ ok: false })
    expect(parseEquipmentInput({ name: 'X', plate: ' abc 1 ', odometer: '12,500' }, { requireName: true })).toEqual({ ok: true, value: { name: 'X', plate: 'ABC 1', odometer: 12500 } })
    const db = make()
    expect(await updateEquipment(admin(db), owner, TRUCK, { assetKind: 'trailer' }, NOW)).toEqual({ ok: true })
    const t = db.tables.equipment.find((e) => e.id === TRUCK)!
    expect(t).toMatchObject({ asset_kind: 'trailer', plate: 'ABC123', odometer: null, service_every_miles: null, vin: null })
  })

  test('a new miles interval starts from today’s odometer', async () => {
    const db = make()
    await updateEquipment(admin(db), owner, TRUCK5, { odometer: 30000, serviceEveryMiles: 5000 }, NOW)
    expect(db.tables.equipment.find((e) => e.id === TRUCK5)).toMatchObject({ odometer: 30000, service_every_miles: 5000, last_service_odometer: 30000 })
  })
})

describe('status (never typed)', () => {
  const f = facts({ assetKind: 'vehicle', serviceDueOn: '2026-12-01' })
  const problem = (canUse: boolean) => ({ id: 'p', canUse, note: 'brakes', reportedBy: 'Juan', loggedOn: TODAY })
  test('priority: out of service > needs attention > service due > out on jobs > assigned > shop', () => {
    expect(fleetStatus(f, TODAY, { openProblems: [problem(true), problem(false)], clockedIn: true, assignedTo: 'Crew A' })).toEqual({ status: 'out_of_service', why: 'Out of service: brakes, reported by Juan Tue' })
    expect(fleetStatus(f, TODAY, { openProblems: [problem(true)], clockedIn: true, assignedTo: 'Crew A' }).status).toBe('needs_attention')
    expect(fleetStatus(f, TODAY, { openProblems: [], clockedIn: true, assignedTo: 'Crew A' })).toEqual({ status: 'service_due', why: 'Service was due Dec 1' })
    const ok = facts({ assetKind: 'vehicle' })
    expect(fleetStatus(ok, TODAY, { openProblems: [], clockedIn: true, assignedTo: 'Crew A' })).toEqual({ status: 'out_on_jobs', why: 'Out on jobs with Crew A' })
    expect(fleetStatus(ok, TODAY, { openProblems: [], clockedIn: false, assignedTo: 'Crew A' }).status).toBe('assigned')
    expect(fleetStatus(ok, TODAY, { openProblems: [], clockedIn: true, assignedTo: null }).status).toBe('in_shop')
  })

  test('time clock: clocked in today → out on jobs; clocked out or no clock → assigned; yesterday’s forgotten clock does not count', async () => {
    const mk = (entries: Array<Record<string, unknown>>) => make({ time_entries: entries })
    const statusOf = async (db: ReturnType<typeof make>) => {
      const l = await listEquipment(admin(db), owner, NOW, { places: false })
      return l.ready ? l.rows.find((r) => r.id === TRAILER)!.status : null
    }
    // The lead (a crew member) clocked in on a job at 7 AM.
    expect(await statusOf(mk([{ id: id(70), org_id: ORG, user_id: LEAD, sub_id: null, kind: 'work', started_at: '2026-12-22T12:00:00Z', ended_at: null, removed_at: null }]))).toBe('out_on_jobs')
    // Clocked out.
    expect(await statusOf(mk([{ id: id(70), org_id: ORG, user_id: LEAD, sub_id: CREW_A, kind: 'work', started_at: '2026-12-22T12:00:00Z', ended_at: '2026-12-22T14:00:00Z', removed_at: null }]))).toBe('assigned')
    // No clock today.
    expect(await statusOf(mk([]))).toBe('assigned')
    // Started yesterday evening (New York) and never stopped.
    expect(await statusOf(mk([{ id: id(70), org_id: ORG, user_id: LEAD, sub_id: CREW_A, kind: 'work', started_at: '2026-12-22T03:00:00Z', ended_at: null, removed_at: null }]))).toBe('assigned')
    // Only "day started" (shift), no job: not out on jobs.
    expect(await statusOf(mk([{ id: id(70), org_id: ORG, user_id: LEAD, sub_id: CREW_A, kind: 'shift', started_at: '2026-12-22T12:00:00Z', ended_at: null, removed_at: null }]))).toBe('assigned')
  })

  test('"today" starts at the company’s midnight on both DST days', () => {
    expect(zonedInstant('2026-03-08', '00:00', 'America/New_York').toISOString()).toBe('2026-03-08T05:00:00.000Z')
    expect(zonedInstant('2026-03-09', '00:00', 'America/New_York').toISOString()).toBe('2026-03-09T04:00:00.000Z')
    expect(zonedInstant('2026-11-01', '00:00', 'America/New_York').toISOString()).toBe('2026-11-01T04:00:00.000Z')
    expect(zonedInstant('2026-11-02', '00:00', 'America/New_York').toISOString()).toBe('2026-11-02T05:00:00.000Z')
  })

  test('the card shows where the crew is on today’s schedule (next stop, from the one today’s-work reader)', async () => {
    const l = await listEquipment(admin(make()), owner, NOW)
    expect(l.ready && l.rows.find((r) => r.id === TRUCK)!.today).toBe('Lot 12, Summerfield · 8:00 AM')
    // Machines don't get the line (they ride along).
    expect(l.ready && l.rows.find((r) => r.id === MOWER)!.today).toBeNull()
  })
})

describe('due: whichever first, on the company day', () => {
  test('date, miles and hours; the reached one wins', () => {
    const truck = facts({ assetKind: 'vehicle', serviceDueOn: '2027-03-01', serviceEveryMiles: 5000, lastServiceOdometer: 10000, odometer: 15100 })
    expect(dueItems(truck, TODAY)[0]).toMatchObject({ item: 'service', by: 'miles', due: true, text: 'Service at 15,000 mi (now 15,100 mi)' })
    const early = { ...truck, odometer: 12000, serviceDueOn: '2026-12-20' }
    expect(dueItems(early, TODAY)[0]).toMatchObject({ by: 'date', due: true })
    expect(dueItems(facts({ assetKind: 'machine', serviceEveryHours: 50, lastServiceHours: 50, hourMeter: 95 }), TODAY)[0]).toMatchObject({ by: 'hours', due: false, soon: true })
    // Hours never apply to a vehicle (kind decides the meter).
    expect(dueItems(facts({ assetKind: 'vehicle', serviceEveryHours: 50, lastServiceHours: 0, hourMeter: 99 }), TODAY)).toEqual([])
    // Registration on a tool is not a field: ignored.
    expect(dueItems(facts({ assetKind: 'tool', registrationExpiresOn: '2026-12-01' }), TODAY)).toEqual([])
    expect(dueItems(facts({ assetKind: 'trailer', registrationExpiresOn: TODAY }), TODAY)[0]).toMatchObject({ item: 'registration', due: true, text: 'Registration expires today' })
  })

  test('the day is the company’s: 10 PM in New York on Dec 22 is still Dec 22', async () => {
    const db = make()
    db.tables.equipment.find((e) => e.id === TRUCK5)!.service_due_on = '2026-12-23'
    const late = new Date('2026-12-23T03:00:00Z')
    const l = await listEquipment(admin(db), owner, late, { places: false })
    expect(l.ready && l.today).toBe('2026-12-22')
    expect(l.ready && l.rows.find((r) => r.id === TRUCK5)!.status).toBe('in_shop')
  })

  test('crew "coming due": within 7 days or 10% of the interval', () => {
    expect(crewDueSoon(facts({ assetKind: 'machine', serviceEveryHours: 50, lastServiceHours: 50, hourMeter: 96 }), TODAY)).toBe('service in 4 h')
    expect(crewDueSoon(facts({ assetKind: 'machine', serviceEveryHours: 50, lastServiceHours: 50, hourMeter: 80 }), TODAY)).toBeNull()
    expect(crewDueSoon(facts({ serviceDueOn: '2026-12-28' }), TODAY)).toBe('service due Dec 28')
  })
})

describe('Tasks: one per piece, due item and due day', () => {
  test('meter service and registration each make ONE Task; re-runs make none', async () => {
    const db = make()
    const t = db.tables.equipment.find((e) => e.id === TRUCK)!
    t.odometer = 15_200
    expect(await ensureEquipmentServiceTasks(admin(db), ORG, NOW)).toEqual({ made: 2, skipped: 0 })
    const ids = db.tables.reminders.map((r) => r.id).sort()
    expect(ids).toEqual([fleetTaskId(ORG, TRUCK, 'service', '2026-09-01|miles:15000'), fleetTaskId(ORG, TRUCK, 'registration', '2027-01-02')].sort())
    expect(db.tables.reminders.map((r) => r.body).sort()).toEqual(['Registration expires Jan 2: Truck 3', 'Service due: Truck 3'])
    expect(await ensureEquipmentServiceTasks(admin(db), ORG, NOW)).toEqual({ made: 0, skipped: 0 })
    expect(await ensureEquipmentServiceTasks(admin(db), ORG, new Date('2026-12-23T15:00:00Z'))).toEqual({ made: 0, skipped: 0 })
    expect(db.tables.reminders).toHaveLength(2)
    // A lost claim never makes a second Task (the derived id refuses it).
    t.registration_task_due_on = null
    expect(await ensureEquipmentServiceTasks(admin(db), ORG, NOW)).toEqual({ made: 0, skipped: 1 })
    expect(db.tables.reminders).toHaveLength(2)
  })

  test('date and miles both due in one cycle: ONE service Task; insurance gets its own', async () => {
    const r = { ...blank, id: TRUCK, org_id: ORG, name: 'Truck 3', asset_kind: 'vehicle', odometer: 16000, service_every_miles: 5000, last_service_odometer: 10000, last_serviced_on: '2026-09-01', service_due_on: '2026-12-20', insurance_expires_on: '2026-12-30' }
    const items = fleetTaskItems(ORG, r as never, TODAY)
    expect(items.map((i) => i.claim)).toEqual(['service_task_due_on', 'insurance_task_due_on'])
    expect(items[0].taskId).toBe(serviceTaskId(ORG, TRUCK, '2026-12-20'))
    // Once the meter Task was made this cycle, the date does not make another.
    expect(fleetTaskItems(ORG, { ...r, service_task_key: '2026-09-01|miles:15000' } as never, TODAY).map((i) => i.claim)).toEqual(['insurance_task_due_on'])
    // Papers more than 14 days out: no Task yet.
    expect(fleetTaskItems(ORG, { ...r, service_due_on: null, odometer: 11000, insurance_expires_on: '2027-02-01' } as never, TODAY)).toEqual([])
  })

  test('the Settings fleet person gets Tasks for a piece with no service person', async () => {
    const db = make()
    db.tables.orgs[0].settings = { fleet: { taskUserId: OPS } }
    db.tables.equipment.find((e) => e.id === TRAILER)!.registration_expires_on = '2026-12-25'
    await ensureEquipmentServiceTasks(admin(db), ORG, NOW)
    expect(db.tables.reminders.find((r) => r.body === 'Registration expires Dec 25: Trailer B')?.assignee_user_id).toBe(OPS)
  })
})

describe('crew phone', () => {
  test('"All good" logs one Inspection per rig piece (not machines); a resend logs nothing; readings move the meter up', async () => {
    const db = make()
    expect(await crewAllGood(admin(db), crewA, TODAY, { [TRUCK]: '15,050' }, NOW)).toEqual({ ok: true, logged: 2, alreadyChecked: 0 })
    expect(db.tables.equipment_logs.map((l) => [l.equipment_id, l.kind, l.crew_sub_id]).sort()).toEqual([[TRAILER, 'inspection', CREW_A], [TRUCK, 'inspection', CREW_A]].sort())
    expect(db.tables.equipment.find((e) => e.id === TRUCK)!.odometer).toBe(15050)
    expect(await crewAllGood(admin(db), crewA, TODAY, {}, NOW)).toEqual({ ok: true, logged: 0, alreadyChecked: 2 })
    expect(db.tables.equipment_logs).toHaveLength(2)
    const view = await loadCrewFleet(admin(db), crewA, [], NOW)
    expect(view?.checkedAt).toBeTruthy()
    expect((await loadCrewChecks(admin(db), ORG, NOW)).map((c) => [c.crewName, !!c.checkedAt])).toEqual([['Crew A', true]])
    // The trailer is swapped to Crew B the same day: B's check is its own row, not a silent duplicate.
    db.tables.equipment.find((e) => e.id === TRAILER)!.crew_sub_id = CREW_B
    expect(await crewAllGood(admin(db), { orgId: ORG, subId: CREW_B, crewName: 'Crew B' }, TODAY, {}, NOW)).toEqual({ ok: true, logged: 1, alreadyChecked: 0 })
  })

  test('"Something’s wrong" → one problem + ONE Task (+ bell); a resend changes nothing; only this crew’s pieces', async () => {
    const db = make()
    const tap = id(800)
    expect(await crewReportProblem(admin(db), crewA, { tapId: tap, equipmentId: TRUCK, canUse: false, note: 'brakes grinding' }, TODAY, NOW)).toEqual({ ok: true, id: tap })
    expect(db.tables.reminders).toHaveLength(1)
    expect(db.tables.reminders[0]).toMatchObject({ id: fleetTaskId(ORG, TRUCK, 'problem', tap), assignee_user_id: OWNER, body: 'Out of service: Truck 3 — brakes grinding' })
    expect(db.tables.notifications.filter((n) => n.type === 'reminder_assigned')).toHaveLength(1)
    expect(await crewReportProblem(admin(db), crewA, { tapId: tap, equipmentId: TRUCK, canUse: false, note: 'brakes grinding' }, TODAY, NOW)).toEqual({ ok: true, id: tap })
    expect(db.tables.equipment_logs).toHaveLength(1)
    expect(db.tables.reminders).toHaveLength(1)
    expect(await crewReportProblem(admin(db), crewA, { tapId: id(801), equipmentId: WASHER, canUse: true }, TODAY, NOW)).toMatchObject({ ok: false, status: 404 })
    const l = await listEquipment(admin(db), owner, NOW, { places: false })
    expect(l.ready && l.rows.find((r) => r.id === TRUCK)).toMatchObject({ status: 'out_of_service', why: 'Out of service: brakes grinding, reported by Crew A Tue' })
  })

  test('a repair closes the problem; the crew card then says fixed; the status is back', async () => {
    const db = make()
    const tap = id(810)
    await crewReportProblem(admin(db), crewA, { tapId: tap, equipmentId: TRUCK, canUse: true, note: 'tail light' }, TODAY, NOW)
    expect(await addEquipmentLog(admin(db), { id: LEAD, orgId: ORG, manage: false }, TRUCK, { kind: 'repair', resolves: [tap] }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(await addEquipmentLog(admin(db), owner, TRUCK, { kind: 'service', resolves: [tap] }, NOW)).toMatchObject({ ok: false, status: 400 })
    const fix = await addEquipmentLog(admin(db), owner, TRUCK, { kind: 'repair', note: 'New bulb', resolves: [tap] }, NOW)
    expect(fix).toMatchObject({ ok: true, closed: 1 })
    expect(db.tables.equipment_logs.find((l) => l.id === tap)?.resolved_at).toBeTruthy()
    const l = await listEquipment(admin(db), owner, NOW, { places: false })
    expect(l.ready && l.rows.find((r) => r.id === TRUCK)!.status).not.toBe('needs_attention')
    const view = await loadCrewFleet(admin(db), crewA, [], NOW)
    expect(view?.fixed).toEqual(['Truck 3: tail light — fixed'])
    // The problem's Task is done, with the repair on it.
    const task = db.tables.reminders.find((r) => r.id === fleetTaskId(ORG, TRUCK, 'problem', tap))!
    expect(task.done_at).toBeTruthy()
    expect(String(task.body)).toMatch(/\nFixed: New bulb$/)
  })

  test('a picture: only the reporter’s own open report, recorded only once it is really stored (an image, not too big), never overwritten', async () => {
    const db = make()
    const files: Record<string, { size: number; mimetype: string }> = {}
    const storage = {
      from: () => ({
        createSignedUploadUrl: async () => ({ data: { token: 'tok' }, error: null }),
        list: async (folder: string, o: { search: string }) => ({ data: Object.entries(files).filter(([k]) => k === `${folder}/${o.search}`).map(([k, m]) => ({ name: k.split('/').pop(), metadata: m })), error: null }),
        remove: async (paths: string[]) => { for (const p of paths) delete files[p]; return { error: null } },
      }),
    }
    const a = new Proxy(admin(db) as object, { get: (t, k) => (k === 'storage' ? storage : (t as Record<string | symbol, unknown>)[k]) }) as unknown as SupabaseClient
    const tap = id(820)
    // Before the report arrives: the upload may start; recording waits for the report.
    expect(await registerProblemPhoto(a, ORG, TRAILER, tap, { crewSubId: CREW_A, userId: null })).toMatchObject({ photoId: tap, storagePath: `${ORG}/equipment/${TRAILER}/${tap}.jpg` })
    files[`${ORG}/equipment/${TRAILER}/${tap}.jpg`] = { size: 900_000, mimetype: 'image/jpeg' }
    FAKE_HEADS[`${ORG}/equipment/${TRAILER}/${tap}.jpg`] = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    expect(await attachProblemPhoto(a, ORG, TRAILER, tap)).toBe('no_row')
    await crewReportProblem(a, crewA, { tapId: tap, equipmentId: TRAILER, canUse: true, note: 'flat tire', photo: true }, TODAY, NOW)
    expect(db.tables.equipment_logs[0].photo_path).toBeUndefined()
    expect(await attachProblemPhoto(a, ORG, TRAILER, tap)).toBe('ok')
    expect(db.tables.equipment_logs[0].photo_path).toBe(`${ORG}/equipment/${TRAILER}/${tap}.jpg`)
    // Recorded: no second upload; another crew never; too big is removed.
    expect(await registerProblemPhoto(a, ORG, TRAILER, tap, { crewSubId: CREW_A, userId: null })).toMatchObject({ ok: false, status: 409 })
    expect(await registerProblemPhoto(a, ORG, TRAILER, tap, { crewSubId: CREW_B, userId: null })).toMatchObject({ ok: false, status: 403 })
    const big = id(822)
    await crewReportProblem(a, crewA, { tapId: big, equipmentId: TRAILER, canUse: true }, TODAY, NOW)
    files[`${ORG}/equipment/${TRAILER}/${big}.jpg`] = { size: 40_000_000, mimetype: 'image/jpeg' }
    expect(await attachProblemPhoto(a, ORG, TRAILER, big)).toBe('bad')
    expect(files[`${ORG}/equipment/${TRAILER}/${big}.jpg`]).toBeUndefined()
    // An SVG named .jpg and claimed as image/jpeg is refused by its bytes and removed.
    const svg = id(823)
    await crewReportProblem(a, crewA, { tapId: svg, equipmentId: TRAILER, canUse: true }, TODAY, NOW)
    files[`${ORG}/equipment/${TRAILER}/${svg}.jpg`] = { size: 900, mimetype: 'image/jpeg' }
    FAKE_HEADS[`${ORG}/equipment/${TRAILER}/${svg}.jpg`] = new Uint8Array(Array.from('<svg onload="x()"/>').map((c) => c.charCodeAt(0)))
    expect(await attachProblemPhoto(a, ORG, TRAILER, svg)).toBe('bad')
    expect(files[`${ORG}/equipment/${TRAILER}/${svg}.jpg`]).toBeUndefined()
  })

  test('a resend still makes the Task if the first try lost it; the morning sweep catches any left', async () => {
    const db = make()
    const tap = id(830)
    await crewReportProblem(admin(db), crewA, { tapId: tap, equipmentId: TRUCK, canUse: true, note: 'mirror' }, TODAY, NOW)
    db.tables.reminders.length = 0
    await crewReportProblem(admin(db), crewA, { tapId: tap, equipmentId: TRUCK, canUse: true, note: 'mirror' }, TODAY, NOW)
    expect(db.tables.reminders.map((r) => r.id)).toEqual([fleetTaskId(ORG, TRUCK, 'problem', tap)])
    expect(db.tables.equipment_logs).toHaveLength(1)
    db.tables.reminders.length = 0
    expect(await ensureProblemTasks(admin(db), ORG, NOW)).toEqual({ made: 1 })
    expect(await ensureProblemTasks(admin(db), ORG, NOW)).toEqual({ made: 0 })
  })

  test('a Service log resets the interval from its reading', async () => {
    const db = make()
    expect(await addEquipmentLog(admin(db), owner, MOWER, { kind: 'service', meter: '101.5' }, NOW)).toMatchObject({ ok: true })
    expect(db.tables.equipment.find((e) => e.id === MOWER)).toMatchObject({ last_serviced_on: TODAY, last_service_hours: 101.5, hour_meter: 101.5 })
  })
})

describe('no money in fleet', () => {
  test('no cost, vendor or receipt column, field or log key', async () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612220090_fleet.sql'), 'utf8').replace(/--.*$/gm, '')
    expect(sql).not.toMatch(/cost|vendor|receipt/i)
    expect(parseLogInput({ kind: 'fuel' }, null)).toMatchObject({ ok: false })
    expect(parseLogInput({ kind: 'inspection', cost: 50, vendor: 'X' }, null)).toEqual({ ok: true, value: { kind: 'inspection', loggedOn: null, meter: null, note: null, resolves: [] } })
    const db = make()
    await addEquipmentLog(admin(db), owner, TRUCK, { kind: 'inspection', cost: 50 }, NOW)
    const keys = Object.keys(db.tables.equipment_logs[0])
    expect(keys.some((k) => /cost|vendor/.test(k))).toBe(false)
    const hist = await listEquipmentLogs(admin(db), owner, TRUCK, NOW)
    expect(hist.ok && Object.keys(hist.logs[0]).some((k) => /cost|vendor/.test(k))).toBe(false)
  })
})

describe('field roles see their crew’s gear only', () => {
  test('a crew member sees the crew’s pieces, never another crew’s, never the service person', async () => {
    const db = make()
    db.tables.equipment.find((e) => e.id === TRUCK)!.service_assignee_user_id = OPS
    const l = await listEquipment(admin(db), { id: LEAD, orgId: ORG, manage: false }, NOW, { places: false })
    expect(l.ready && l.rows.map((r) => r.id).sort()).toEqual([TRUCK, TRAILER, MOWER].sort())
    expect(l.ready && l.rows.every((r) => r.serviceAssigneeId === null)).toBe(true)
  })
})

describe('Before you roll', () => {
  const gear = (o: Partial<CrewGear>): CrewGear => ({ id: 'g', name: 'G', assetKind: 'machine', machineItemId: null, status: 'assigned', why: 'With Crew A', dueSoon: null, asksReading: false, meter: null, ...o })
  test('machines needed vs assigned: missing and out of service are the only lines; the summary counts', () => {
    const r = beforeYouRoll({
      gear: [
        gear({ id: 't', name: 'Truck 3', assetKind: 'vehicle' }),
        gear({ id: 'b', name: 'Trailer B', assetKind: 'trailer' }),
        gear({ id: 'm', name: 'Mower 2', machineItemId: 'mow' }),
        gear({ id: 'w', name: 'Washer 03', machineItemId: 'wash', status: 'out_of_service', why: 'Out of service: pump, reported by Juan Tue' }),
      ],
      needed: [{ itemId: 'mow', name: 'mower' }, { itemId: 'wash', name: 'pressure washer' }, { itemId: 'blow', name: 'blower' }],
      loadItems: 6,
    })
    expect(r.summary).toBe('Truck 3 + Trailer B · Mower 2 · Load: 6 items')
    expect(r.problems).toEqual([
      { tone: 'bad', text: 'Washer 03 out of service (pump)' },
      { tone: 'warn', text: 'Needs a blower, none assigned' },
    ])
    expect(r.rig.map((g) => g.id)).toEqual(['t', 'b'])
  })
  test('nothing wrong → no problem lines; due soon sits behind a tap', () => {
    const r = beforeYouRoll({ gear: [gear({ name: 'Truck 3', assetKind: 'vehicle', dueSoon: 'service due Dec 28' })], needed: [], loadItems: 0 })
    expect(r.problems).toEqual([])
    expect(r.summary).toBe('Truck 3')
    expect(r.dueSoon).toEqual(['Truck 3: service due Dec 28'])
  })
  test('the crew page gets the needed machines with their names, and asks for a reading only when it is due one', async () => {
    const db = make()
    const view = await loadCrewFleet(admin(db), crewA, [ITEM_MOWER], NOW)
    expect(view?.needed).toEqual([{ itemId: ITEM_MOWER, name: 'Mower' }])
    expect(view?.gear.find((g) => g.id === TRUCK)?.asksReading).toBe(true)
    expect(view?.gear.find((g) => g.id === TRAILER)?.asksReading).toBe(false)
    expect(view?.checkedAt).toBeNull()
  })
})

describe('office helpers', () => {
  test('add several: kinds guessed, idempotent on name', async () => {
    expect(guessKind('Truck 3')).toBe('vehicle')
    expect(guessKind('Zero-turn mower')).toBe('machine')
    expect(guessKind('Ladder 28 ft')).toBe('tool')
    expect(parseSeveral('Truck 9, vehicle\n\nmower 4\nMOWER 4')).toEqual({ ok: true, rows: [{ name: 'Truck 9', assetKind: 'vehicle' }, { name: 'mower 4', assetKind: 'machine' }] })
    const db = make()
    expect(await createSeveralEquipment(admin(db), owner, 'Truck 9\nTruck 3\nTrailer C', NOW)).toEqual({ ok: true, added: 2, skipped: ['Truck 3'] })
    expect(await createSeveralEquipment(admin(db), owner, 'Truck 9\nTrailer C', NOW)).toEqual({ ok: true, added: 0, skipped: ['Truck 9', 'Trailer C'] })
    expect(db.tables.equipment.find((e) => e.name === 'Trailer C')?.asset_kind).toBe('trailer')
  })

  test('assign several at once, and undo puts each piece back', async () => {
    const db = make()
    const r = await assignManyEquipment(admin(db), owner, [TRUCK5, WASHER], { crewId: CREW_A }, NOW)
    expect(r).toMatchObject({ ok: true, done: 2 })
    expect(db.tables.equipment.filter((e) => e.crew_sub_id === CREW_A).map((e) => e.id)).toEqual(expect.arrayContaining([TRUCK5, WASHER]))
    if (!r.ok) throw new Error('no')
    const perPiece = Object.fromEntries(r.before.map((b) => [b.id, { holderId: b.holderId, crewId: b.crewId }]))
    await assignManyEquipment(admin(db), owner, [TRUCK5, WASHER], perPiece, NOW)
    expect(db.tables.equipment.find((e) => e.id === WASHER)?.crew_sub_id).toBe(CREW_B)
    expect(db.tables.equipment.find((e) => e.id === TRUCK5)?.crew_sub_id).toBeNull()
  })

  test('swap: a same-kind piece in the shop with nothing due', () => {
    const base = { assetKind: 'vehicle' as const, dueSoon: false, crewId: null, holderId: null, status: 'in_shop' as const }
    const down = { ...base, id: 'a', name: 'Truck 3', crewId: 'c', status: 'out_of_service' as const }
    expect(swapCandidate(down, [down, { ...base, id: 'b', name: 'Truck 5' }, { ...base, id: 'c', name: 'Truck 1', dueSoon: true }, { ...base, id: 'd', name: 'Mower', assetKind: 'machine' as const }])?.id).toBe('b')
    expect(swapCandidate(down, [down])).toBeNull()
  })

  test('Today: out of service makes the line red; late rig checks are one line', () => {
    expect(buildNeedsYouStrip({ serviceDue: { count: 2, down: 1, href: '/equipment?show=needs' }, rigUnchecked: { crews: ['Crew A'] } })).toEqual([
      { key: 'service-due', label: 'Equipment items need you', count: 2, href: '/equipment?show=needs', tone: 'bad' },
      { key: 'rig-check', label: 'Crew A hasn’t checked their rig', count: 1, tone: 'warn' },
    ])
    expect(buildNeedsYouStrip({ rigUnchecked: { crews: ['A', 'B'] } })[0].label).toBe('2 crews haven’t checked their rig')
  })

  test('a crew clocked in 30+ minutes without its check is late; one that checked is not', async () => {
    const db = make({ time_entries: [{ id: id(70), org_id: ORG, user_id: LEAD, sub_id: CREW_A, kind: 'work', started_at: '2026-12-22T14:00:00Z', ended_at: null, removed_at: null }] })
    expect((await loadCrewChecks(admin(db), ORG, NOW))[0]).toMatchObject({ crewName: 'Crew A', late: true })
    expect((await loadCrewChecks(admin(db), ORG, new Date('2026-12-22T14:20:00Z')))[0].late).toBe(false)
    expect(await loadFleetNeedsYou(admin(db), ORG, NOW)).toMatchObject({ lateCrews: ['Crew A'] })
    await crewAllGood(admin(db), crewA, TODAY, {}, NOW)
    expect((await loadCrewChecks(admin(db), ORG, NOW))[0]).toMatchObject({ late: false })
    expect(await loadFleetNeedsYou(admin(db), ORG, NOW)).toMatchObject({ lateCrews: [] })
  })
})
