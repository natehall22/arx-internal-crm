/** What a Team page status may say: the company setting, places, and the forgot-to-clock-out hours. */
const load = jest.fn()
jest.mock('@/lib/team-status-server', () => ({ loadTeamStatus: (...a: unknown[]) => load(...a), canSeeTeamHours: async () => true }))
// Hours have their own rule (canSeeTeamHours: payroll admins with money on), mocked here as yes.
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true }))

import { loadTeamPresence } from '@/lib/team-presence'

const admin = (settings: unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings }, error: null }) }) }) }) }) as never
const me = { id: 'u1', org_id: 'o1', role: 'setter' }

beforeEach(() => {
  load.mockReset()
  load.mockResolvedValue({ people: [{ userId: 'u2', name: 'A', role: '', hours: null, status: { tier: 'on_job', text: 'Clocked in 14h — forgot to clock out?', tone: 'red', online: false, alert: true } }] })
})

it('company setting off = no status for anyone', async () => {
  expect(await loadTeamPresence(admin({ dashboardCards: { teamStatus: false } }), me, 'u1', { places: true, clockAlerts: true })).toBeNull()
  expect(load).not.toHaveBeenCalled()
})

it('without places or alerts: job names are not read, the long clock reads "Clocked in"', async () => {
  const out = await loadTeamPresence(admin({}), me, 'u1', { places: false, clockAlerts: false })
  expect(load.mock.calls[0][3]).toEqual({ hideWhere: true, withHours: true, timeClock: true })
  expect(out!.byUser.get('u2')).toMatchObject({ text: 'Clocked in', alert: false })
})
