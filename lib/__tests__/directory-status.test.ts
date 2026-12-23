/** @jest-environment node */
/**
 * One person reads the same status on the Directory list, their profile's "Now" line and their crew's member row: all three come
 * from the one load (lib/team-presence.ts). Hours never reach a field role.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { directoryGroups, isWorkingNow } from '@/lib/directory'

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

it('working now first, then A-Z; a filtered list is one plain A-Z group', () => {
  const rows = [{ id: '1', name: 'bo' }, { id: '2', name: 'Al' }, { id: '3', name: 'Cy' }]
  const groups = directoryGroups(rows, { sections: true, working: (e) => e.id === '3' })
  expect(groups.map((g) => [g.title, g.rows.map((r) => r.name)])).toEqual([['Working now', ['Cy']], ['A', ['Al']], ['B', ['bo']]])
  expect(directoryGroups(rows, { sections: false, working: () => true })[0].rows.map((r) => r.name)).toEqual(['Al', 'bo', 'Cy'])
  expect(isWorkingNow({ tier: 'offline', alert: false })).toBe(false)
  expect(isWorkingNow({ tier: 'on_job', alert: false })).toBe(true)
})
