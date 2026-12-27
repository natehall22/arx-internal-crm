/** @jest-environment node */
/**
 * One person reads the same status on the Directory list, their profile's "Now" line and their crew's member row: all three come
 * from the one load (lib/team-presence.ts). Hours never reach a field role.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { phoneLabel } from '@/lib/directory'

const ORG = 'org-a'
const ME = '11111111-1111-4111-8111-111111111111'
const TECH = '22222222-2222-4222-8222-222222222222'
const CREW = '33333333-3333-4333-8333-333333333333'
const status = { tier: 'on_job', text: 'On job · since 7:02 AM', tone: 'green', online: false, alert: false }
const viewer = { userId: ME, orgId: ORG, ownerLike: true, jobBoard: true, jobEdit: true, jobFinancials: true, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false }

jest.mock('@/lib/team-status-server', () => ({ loadTeamStatus: async () => ({ people: [{ userId: TECH, name: 'Jordan', role: 'Field Tech', hours: '31.0 h', status }] }), canSeeTeamHours: async () => true }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true }))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => viewer }))
jest.mock('@/lib/effective-permissions', () => ({ ...jest.requireActual('@/lib/effective-permissions'), resolveEffectivePermissionNames: async () => ({ fullAccess: true, permissionNames: new Set() }) }))
jest.mock('@/lib/builders-db', () => ({ resolveBuilderViewAccess: async () => null, loadBuilderContactRows: async () => [] }))
jest.mock('@/lib/reporting/period-metrics', () => ({ fetchPeriodMetricRows: async () => ({}), getContactDispositionIdSet: () => new Set(), summarizePeriodRows: () => ({ doors: 0, sits: 0, sales: 0 }) }))

import { cardStatuses, loadTeamPresence } from '@/lib/team-presence'
import { loadTeamProfile } from '@/lib/team-profile'
import { nextUp, scheduleOf } from '@/lib/team-schedule'

const db = () =>
  createFakeDb({
    orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
    users: [
      { id: ME, org_id: ORG, full_name: 'Amelia', role: 'owner', phone: '7045550101', active: true },
      { id: TECH, org_id: ORG, full_name: 'Jordan', role: 'field_tech', phone: null, active: true },
    ],
    sub_contractors: [{ id: CREW, org_id: ORG, company_name: 'Peak', tracks_time: true, active: true }],
    crew_members: [{ org_id: ORG, sub_id: CREW, user_id: TECH }],
    work_orders: [
      { id: 'w1', org_id: ORG, assigned_sub_id: CREW, job_id: 'j1', title: 'Today job', address: '1 A St', scheduled_date: '2026-11-03', scheduled_time_start: '07:00:00', status: 'scheduled' },
      { id: 'w2', org_id: ORG, assigned_sub_id: CREW, job_id: 'j2', title: 'Two day job', address: '2 B St', scheduled_date: '2026-11-02', install_days: 2, status: 'in_progress' },
      { id: 'w3', org_id: ORG, assigned_sub_id: CREW, job_id: 'j3', title: 'Yesterday only', address: '3 C St', scheduled_date: '2026-11-02', install_days: 1, status: 'scheduled' },
    ],
  }).client as never

const profileOf = (client: never, me: string, role: string, id: string) => loadTeamProfile(client, { authUser: { id: me }, profile: { id: me, org_id: ORG, role } }, id, new Date('2026-11-03T17:00:00Z'))

it('the list, the profile and the crew panel say the same', async () => {
  const client = db()
  const list = cardStatuses(await loadTeamPresence(client, { id: ME, org_id: ORG, role: 'owner' }, ME, { places: true, clockAlerts: true }))
  const person = (await profileOf(client, ME, 'owner', `staff:${TECH}`))!
  const crew = (await profileOf(client, ME, 'owner', `crew:${CREW}`))!
  expect([list[`staff:${TECH}`].status.text, person.presence!.text, crew.crew!.members[0].status!.text]).toEqual([status.text, status.text, status.text])
  expect(person.hours).toBe('31.0 h')
})

it('a crew member’s Today is the crew’s Today, the second day of a two-day job included', async () => {
  const client = db()
  const person = (await profileOf(client, ME, 'owner', `staff:${TECH}`))!
  const crew = (await profileOf(client, ME, 'owner', `crew:${CREW}`))!
  expect(person.schedule).toEqual(crew.schedule)
  expect(person.schedule!.map((s) => s.what).sort()).toEqual(['Today job', 'Two day job'])
})

it('your own card holds your own number: none saved stays empty, whatever anyone else has', async () => {
  const client = db()
  expect((await profileOf(client, TECH, 'field_tech', `staff:${TECH}`))!.mine).toEqual({ phone: '' })
  expect((await profileOf(client, ME, 'owner', `staff:${ME}`))!.mine).toEqual({ phone: '7045550101' })
})

it('only the asked-for record is read: an id of another kind opens nothing', async () => {
  expect(await profileOf(db(), ME, 'owner', `sub:${CREW}`)).toBeNull()
})

it('field roles get no hours: the real rule', async () => {
  const { canSeeTeamHours } = jest.requireActual('@/lib/team-status-server')
  for (const role of ['setter', 'canvasser', 'call_center', 'field_tech', 'sales_rep']) expect(await canSeeTeamHours(db(), { id: ME, org_id: ORG, role }, true)).toBe(false)
})

it('a number too short to dial is marked, a real one is formatted', () => {
  expect(phoneLabel('222222222')).toBe('222222222 (incomplete)')
  expect(phoneLabel('7045550101')).toBe('(704) 555-0101')
})

it('next today: the first thing still to start, from the same rows as the profile; names only for who may see places', () => {
  const rows = { today: '2026-11-03', zone: 'America/New_York', appointments: [{ closer_user_id: ME, scheduled_for: '2026-11-03T18:30:00Z', address_text: '9 Elm', status: 'scheduled' }], work: [{ assigned_sub_id: CREW, job_id: 'j1', title: 'Today job', address: '1 A St', scheduled_time_start: '07:00:00', status: 'scheduled' }] }
  const now = new Date('2026-11-03T17:00:00Z')
  const mine = (showPlace: boolean) => nextUp(scheduleOf(rows, { userId: ME, crewIds: [CREW] }, { showPlace, linkJobs: false }), now, rows.zone, false)
  expect(mine(true)).toBe('1:30 PM · Appointment · 9 Elm')
  expect(mine(false)).toBe('1:30 PM · Appointment')
  expect(nextUp(scheduleOf(rows, { userId: null, crewIds: [CREW] }, { showPlace: true, linkJobs: false }), now, rows.zone, false)).toBeNull()
})

it('Next never names work that is done, skipped, held or under way, nor untimed work while on the job or a break', () => {
  const now = new Date('2026-11-03T17:00:00Z')
  const line = (status: string, start: string | null, busy = false) => {
    const rows = { today: '2026-11-03', zone: 'America/New_York', appointments: [], work: [{ assigned_user_id: ME, title: 'Job A', status, scheduled_time_start: start }] }
    return nextUp(scheduleOf(rows, { userId: ME, crewIds: [] }, { showPlace: true, linkJobs: false }), now, rows.zone, busy)
  }
  for (const status of ['completed', 'skipped', 'on_hold', 'in_progress']) {
    expect(line(status, null)).toBeNull()
    expect(line(status, '15:00:00')).toBeNull()
  }
  expect(line('scheduled', null)).toBe('Today · Job A')
  expect(line('scheduled', null, true)).toBeNull()
  expect(line('scheduled', '15:00:00', true)).toBe('3:00 PM · Job A')
})

it('the live board carries only people with a card, and says when a read failed', async () => {
  const { loadTeamBoard } = await import('@/lib/team-board')
  const fake = createFakeDb({
    orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
    users: [
      { id: TECH, org_id: ORG, full_name: 'Jordan', role: 'field_tech', active: true, is_test_account: true },
      { id: ME, org_id: ORG, full_name: 'Amelia', role: 'owner', active: true },
    ],
    crew_members: [],
    work_orders: [],
    scheduled_appointments: [],
  })
  const load = () => loadTeamBoard(fake.client as never, { id: ME, org_id: ORG, role: 'owner' }, ME, { viewer: viewer as never, now: new Date('2026-11-03T17:00:00Z') })
  const board = (await load())!
  expect(board.statuses[`staff:${TECH}`]).toBeUndefined()
  expect(board.failed).toBeUndefined()

  const client = fake.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  const spy = jest.spyOn(client, 'from').mockImplementation((table: string) => {
    if (table === 'work_orders') throw new Error('down')
    return real(table)
  })
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {})
  expect((await load())!.failed).toBe(true)
  spy.mockRestore()
  quiet.mockRestore()
})

it('Next skips work whose job is Complete, Collected or Cancelled, even if the work order was never ticked off', async () => {
  const { loadTodayRows } = await import('@/lib/team-schedule')
  const now = new Date('2026-11-03T17:00:00Z')
  for (const [jobStatus, line] of [['complete', null], ['collected', null], ['cancelled', null], ['scheduled', 'Today · Job A']] as const) {
    const fake = createFakeDb({
      work_orders: [{ id: 'w', org_id: ORG, assigned_user_id: ME, job_id: 'j', title: 'Job A', status: 'scheduled', scheduled_date: '2026-11-03' }],
      production_jobs: [{ id: 'j', org_id: ORG, status: jobStatus }],
      scheduled_appointments: [],
    })
    const rows = await loadTodayRows(fake.client as never, ORG, 'America/New_York', now, { userIds: [ME], crewIds: [] })
    const items = scheduleOf(rows, { userId: ME, crewIds: [] }, { showPlace: true, linkJobs: false })
    expect(items).toHaveLength(1) // still on the profile's Today
    expect(nextUp(items, now, rows.zone, false)).toBe(line)
  }
})
