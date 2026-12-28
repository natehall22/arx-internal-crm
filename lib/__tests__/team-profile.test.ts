/** @jest-environment node */
/**
 * Team page profile panel, per role: field roles get contact details only (no numbers, deals, places or manage buttons), managers
 * get the work sections, only admins / owners get the manage buttons; company scope; a card not on your own list does not open.
 * Plus the own-phone route and what a status may say.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import type { ThreadViewer } from '@/lib/threads/visibility'

const viewerMock = { current: null as ThreadViewer | null }
const presenceArgs: Array<{ places: boolean; clockAlerts: boolean }> = []
const teamStatus = { people: [] as unknown[] }
const dbRef = { current: null as ReturnType<typeof createFakeDb> | null }
const authRef = { current: null as unknown }

jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => viewerMock.current }))
jest.mock('@/lib/effective-permissions', () => ({ ...jest.requireActual('@/lib/effective-permissions'), resolveEffectivePermissionNames: async () => ({ fullAccess: false, permissionNames: new Set(['customers:view']) }) }))
jest.mock('@/lib/builders-db', () => ({ resolveBuilderViewAccess: async () => null, loadBuilderContactRows: async () => [] }))
jest.mock('@/lib/team-presence', () => ({ loadTeamPresence: async (_a: unknown, _p: unknown, _u: unknown, o: { places: boolean; clockAlerts: boolean }) => (presenceArgs.push(o), { people: [], byUser: new Map() }) }))
jest.mock('@/lib/reporting/period-metrics', () => ({
  fetchPeriodMetricRows: async () => ({}),
  getContactDispositionIdSet: () => new Set(),
  summarizePeriodRows: () => ({ doors: 40, sits: 5, sales: 2 }),
}))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!authRef.current) throw new Error('Unauthorized'); return authRef.current } }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => dbRef.current!.client }))

import { teamAccessOf } from '@/lib/team-access'
import { loadTeamProfile } from '@/lib/team-profile'
import { PATCH } from '@/app/api/me/phone/route'
import { refuseStaffContact } from '@/lib/signing/in-person'

const ORG = 'org-a'
const ME = '11111111-1111-4111-8111-111111111111'
const REP = '22222222-2222-4222-8222-222222222222'
const SUB = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'
const NOW = new Date('2026-11-02T18:00:00Z')

const v = (o: Partial<ThreadViewer> = {}): ThreadViewer => ({ userId: ME, orgId: ORG, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false, ...o })
const viewers: Record<string, ThreadViewer> = {
  owner: v({ ownerLike: true, jobBoard: true }),
  sales_manager: v({ managerLike: true }),
  sales_rep: v({ closerLike: true }),
  setter: v({ setterLike: true, fieldRoleLike: true }),
  canvasser: v({ setterLike: true, fieldRoleLike: true }),
  call_center: v({ insideSales: true, fieldRoleLike: true }),
  field_tech: v({ fieldRoleLike: true }),
}

const seed = () => ({
  orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
  users: [
    { id: ME, org_id: ORG, full_name: 'Me', role: 'owner', phone: '7045550100', active: true },
    { id: REP, org_id: ORG, full_name: 'Rep', role: 'sales_rep', phone: '7045550101', active: true },
    { id: OTHER, org_id: 'org-b', full_name: 'Elsewhere', role: 'admin', phone: '7045550999', active: true },
  ],
  sub_contractors: [{ id: SUB, org_id: ORG, company_name: 'Peak', phone: '7045550103', active: true }],
  scheduled_appointments: [
    { id: 'a1', org_id: ORG, closer_user_id: REP, status: 'scheduled', scheduled_for: '2026-11-02T15:00:00Z', address_text: '1 Secret St' },
    { id: 'a2', org_id: 'org-b', closer_user_id: REP, status: 'scheduled', scheduled_for: '2026-11-02T16:00:00Z', address_text: 'Other company' },
  ],
  work_orders: [{ id: 'w1', org_id: ORG, assigned_sub_id: SUB, job_id: 'j1', title: 'Roof job', address: '2 Crew Rd', scheduled_date: '2026-11-02', status: 'scheduled' }],
  opportunities: [
    { id: 'd1', org_id: ORG, owner_user_id: REP, status: 'open', address_text: '3 Deal Dr' },
    { id: 'd2', org_id: ORG, owner_user_id: REP, status: 'won', address_text: 'Closed' },
  ],
  activities: [
    { id: 'n1', org_id: ORG, user_id: REP, type: 'call', created_at: '2026-11-02T14:00:00Z', body: 'SECRET WORDS', audience: 'sales', deleted_at: null },
    { id: 'n2', org_id: ORG, user_id: REP, type: 'note', created_at: '2026-11-02T13:00:00Z', body: 'x', audience: 'private', deleted_at: null },
  ],
})

beforeEach(() => {
  dbRef.current = createFakeDb(seed())
  authRef.current = null
  presenceArgs.length = 0
  teamStatus.people = []
})

const open = (role: string, id: string) => {
  viewerMock.current = viewers[role]
  return loadTeamProfile(dbRef.current!.client as never, { authUser: { id: ME }, profile: { id: ME, org_id: ORG, role } }, id, NOW)
}

describe('what each role sees on another rep', () => {
  it.each(['setter', 'canvasser', 'call_center', 'field_tech'])('%s: contact and times only', async (role) => {
    const p = (await open(role, `staff:${REP}`))!
    expect(p.entry.phone).toBe('7045550101')
    expect(p).toMatchObject({ numbers: null, deals: null, activity: null, admin: null, mine: null })
    expect(p.schedule).toEqual([{ time: '10:00 AM', what: 'Appointment', where: null, href: null }])
    expect(JSON.stringify(p)).not.toMatch(/Secret St|Deal Dr|SECRET WORDS/)
    expect(presenceArgs).toEqual([{ places: false, clockAlerts: false, now: NOW }])
  })

  it('another closer: no numbers, deals or places', async () => {
    const p = (await open('sales_rep', `staff:${REP}`))!
    expect(p).toMatchObject({ numbers: null, deals: null, activity: null, admin: null })
    expect(p.schedule![0].where).toBeNull()
  })

  it('manager: numbers, open deals and activity (no words, no private notes), no manage buttons', async () => {
    const p = (await open('sales_manager', `staff:${REP}`))!
    expect(p.numbers).toEqual({ doors: 40, sits: 5, sales: 2 })
    expect(p.deals).toEqual({ count: 1, rows: [{ label: '3 Deal Dr', href: '/opportunities/d1' }] })
    expect(p.activity).toEqual([{ label: 'Logged a call', at: 'Nov 2, 9:00 AM', href: null }])
    expect(JSON.stringify(p)).not.toContain('SECRET WORDS')
    expect(p.schedule).toEqual([{ time: '10:00 AM', what: 'Appointment', where: '1 Secret St', href: null }])
    expect(p.admin).toBeNull()
  })

  it('owner: manage buttons and pay plan too', async () => {
    const p = (await open('owner', `staff:${REP}`))!
    expect(p.admin).toEqual({ editHref: `/admin/users?edit=${REP}`, resetTwoStep: true, deactivate: true, payHref: '/admin/comp-plans' })
  })

  it('your own card: your number, no manage buttons', async () => {
    const p = (await open('setter', `staff:${ME}`))!
    expect(p.mine).toEqual({ phone: '7045550100' })
    expect(p.admin).toBeNull()
  })
})

describe('crew card', () => {
  it('office sees the job and its link; a field role sees neither', async () => {
    const boss = (await open('owner', `sub:${SUB}`))!
    expect(boss.schedule).toEqual([{ time: 'Today', what: 'Roof job', where: '2 Crew Rd', href: '/ops/jobs/j1' }])
    expect(boss.crew!.photos).toEqual([])
    expect(boss.scheduleIsCrews).toBe(true)
    const field = (await open('field_tech', `sub:${SUB}`))!
    expect(field.schedule).toEqual([{ time: 'Today', what: 'Job', where: null, href: null }])
    expect(field.crew!.photos).toBeNull()
  })
})

describe('company scope', () => {
  it('another company’s person, or a made up card, does not open', async () => {
    expect(await open('owner', `staff:${OTHER}`)).toBeNull()
    expect(await open('owner', 'staff:nope')).toBeNull()
    expect(await open('owner', '')).toBeNull()
  })
})

describe('team access', () => {
  const access = (role: string, limited = false) => teamAccessOf({ viewer: viewers[role], role, field: viewers[role].fieldRoleLike === true, limited })
  it('the field-role deny runs before any grant', () => {
    const all = teamAccessOf({ viewer: viewers.owner, role: 'owner', field: true, limited: false })
    expect(Object.values(all).some(Boolean)).toBe(false)
  })
  it('a category-limited person gets no places, deals or crew work', () => {
    expect(access('owner', true)).toMatchObject({ places: false, records: false, crewWork: false, numbers: false })
  })
})

describe('PATCH /api/me/phone', () => {
  const call = (body: unknown) => PATCH(new Request('http://x/api/me/phone', { method: 'PATCH', body: JSON.stringify(body) }) as never)
  const phoneOf = (id: string) => (dbRef.current!.tables.users.find((u) => u.id === id) as { phone: string | null }).phone

  it('signed out = 401', async () => {
    expect((await call({ phone: '7045550188' })).status).toBe(401)
  })
  it('writes only your own row, whatever the request names', async () => {
    authRef.current = { profile: { id: ME, org_id: ORG } }
    expect((await call({ phone: '(704) 555-0188', id: REP })).status).toBe(200)
    expect(phoneOf(ME)).toBe('704-555-0188')
    expect(phoneOf(REP)).toBe('7045550101')
  })
  it('records old and new, and a number you removed still counts as staff for the signing guard', async () => {
    authRef.current = { profile: { id: ME, org_id: ORG } }
    expect((await call({ phone: '' })).status).toBe(200)
    expect(phoneOf(ME)).toBeNull()
    expect(dbRef.current!.tables.permission_audit).toEqual([expect.objectContaining({ target_user_id: ME, actor_user_id: ME, permission_name: 'own_phone', before_state: '7045550100', after_state: null })])
    // The guard's history read is by time; the fake database has no column default for it.
    dbRef.current!.tables.permission_audit[0].created_at = new Date().toISOString()
    const ring = { actorUserId: ME, actorName: 'Me', link: '/x', what: 'a form' }
    const out = await refuseStaffContact(dbRef.current!.client as never, ORG, { email: null, phone: '(704) 555-0100' }, ring)
    expect(out).toMatchObject({ ok: false, code: 'staff_contact' })
    expect(await refuseStaffContact(dbRef.current!.client as never, ORG, { email: null, phone: '7045550155' }, ring)).toEqual({ ok: true })
  })
  it('refuses junk and a support session', async () => {
    authRef.current = { profile: { id: ME, org_id: ORG } }
    expect((await call({ phone: 'call me' })).status).toBe(400)
    authRef.current = { profile: { id: ME, org_id: ORG }, support: {} }
    expect((await call({ phone: '7045550188' })).status).toBe(403)
  })
})
