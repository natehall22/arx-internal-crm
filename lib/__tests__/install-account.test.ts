/** @jest-environment node */
/** The install-scheduling account picker: owners only, same company, active, calendar connected, no move while installs are booked. */
import { buildCalendarShareInstructions } from '@/lib/calendar-share-instructions'

let profile: Record<string, unknown> = { id: 'owner', org_id: 'org-1', role: 'owner', is_super_admin: true, active: true }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'owner' }, profile }) }))
jest.mock('@/lib/online-payments/access', () => ({ crossSiteWrite: () => false }))

const connections: Record<string, { provider: 'google' | 'microsoft'; expires_at: string; account_email: string | null }> = {}
jest.mock('@/lib/calendar/connection', () => ({
  getCalendarConnectionStatus: async (_a: unknown, id: string) => connections[id] ?? null,
  calendarConnectedUserIds: async (_a: unknown, ids: string[]) => new Set(ids.filter((i) => connections[i])),
}))
let future: number | null = 0
jest.mock('@/lib/calendar/switch-guard', () => ({ upcomingInstallEventCount: async () => future }))

const USERS = [
  { id: '11111111-1111-4111-8111-111111111111', org_id: 'org-1', full_name: 'Dee', email: 'dee@x.test', active: true },
  { id: '22222222-2222-4222-8222-222222222222', org_id: 'org-1', full_name: 'Gone', email: 'gone@x.test', active: false },
  { id: '33333333-3333-4333-8333-333333333333', org_id: 'org-2', full_name: 'Other', email: 'o@x.test', active: true },
  { id: '44444444-4444-4444-8444-444444444444', org_id: 'org-1', full_name: 'NoCal', email: 'n@x.test', active: true },
]
const [DEE, GONE, OTHER, NOCAL] = USERS.map((u) => u.id)
let orgRow: { install_scheduling_user_id: string | null }
const updates: unknown[] = []
const fakeAdmin = {
  from(table: string) {
    const filters: Record<string, unknown> = {}
    const b: any = {
      select: () => b,
      order: () => b,
      eq: (k: string, v: unknown) => { filters[k] = v; return b },
      update: (v: unknown) => { updates.push(v); return b },
      maybeSingle: async () => ({ data: table === 'orgs' ? orgRow : USERS.find((u) => Object.entries(filters).every(([k, v]) => (u as any)[k] === v)) ?? null }),
      then: (res: (v: unknown) => unknown) => res(table === 'users'
        ? { data: USERS.filter((u) => Object.entries(filters).every(([k, v]) => (u as any)[k] === v)), error: null }
        : { error: null }),
    }
    return b
  },
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => fakeAdmin }))

import { GET, PUT } from '@/app/api/admin/subs/install-account/route'

const put = (userId: unknown) => PUT(new Request('http://x.test/api/admin/subs/install-account', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }) as never)

beforeEach(() => {
  profile = { id: 'owner', org_id: 'org-1', role: 'owner', is_super_admin: true, active: true }
  for (const k of Object.keys(connections)) delete connections[k]
  connections[DEE] = { provider: 'microsoft', expires_at: 'x', account_email: 'dee@outlook.test' }
  connections[GONE] = { provider: 'google', expires_at: 'x', account_email: null }
  connections[OTHER] = { provider: 'google', expires_at: 'x', account_email: null }
  orgRow = { install_scheduling_user_id: null }
  future = 0
  updates.length = 0
})

describe('PUT install account', () => {
  it('refuses anyone who is not an owner', async () => {
    profile = { ...profile, role: 'admin', is_super_admin: false }
    expect((await put(DEE)).status).toBe(403)
    expect(updates).toHaveLength(0)
  })
  it('refuses a person of another company', async () => {
    expect((await put(OTHER)).status).toBe(404)
    expect(updates).toHaveLength(0)
  })
  it('refuses an inactive person', async () => {
    expect((await put(GONE)).status).toBe(400)
    expect(updates).toHaveLength(0)
  })
  it('refuses a person with no calendar connected', async () => {
    expect((await put(NOCAL)).status).toBe(400)
    expect(updates).toHaveLength(0)
  })
  it('refuses a malformed id', async () => {
    expect((await put('nope')).status).toBe(400)
  })
  it('saves a connected, active person of this company', async () => {
    expect((await put(DEE)).status).toBe(200)
    expect(updates).toEqual([{ install_scheduling_user_id: DEE }])
  })
  it('refuses to move off the current account while installs are booked', async () => {
    orgRow = { install_scheduling_user_id: '55555555-5555-4555-8555-555555555555' }
    future = 2
    const res = await put(DEE)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/2 upcoming installs/)
    expect(updates).toHaveLength(0)
  })
  it('fails closed when the install count cannot be read', async () => {
    orgRow = { install_scheduling_user_id: '55555555-5555-4555-8555-555555555555' }
    future = null
    expect((await put(DEE)).status).toBe(500)
    expect(updates).toHaveLength(0)
  })
  it('moves when no installs are booked, and re-picking the same person writes nothing', async () => {
    orgRow = { install_scheduling_user_id: '55555555-5555-4555-8555-555555555555' }
    expect((await put(DEE)).status).toBe(200)
    expect(updates).toHaveLength(1)
    updates.length = 0
    orgRow = { install_scheduling_user_id: DEE }
    future = 5
    expect((await put(DEE)).status).toBe(200)
    expect(updates).toHaveLength(0)
  })
})

describe('GET install account', () => {
  it('owners get the list of active, connected people of their company only', async () => {
    const body = await (await GET()).json()
    expect(body.canChange).toBe(true)
    expect(body.options.map((o: { userId: string }) => o.userId)).toEqual([DEE])
    expect(body.options[0]).toMatchObject({ provider: 'microsoft', accountEmail: 'dee@outlook.test' })
  })
  it('others see the current account but no list', async () => {
    profile = { ...profile, role: 'operations', is_super_admin: false }
    orgRow = { install_scheduling_user_id: DEE }
    const body = await (await GET()).json()
    expect(body.canChange).toBe(false)
    expect(body.options).toEqual([])
    expect(body.current).toMatchObject({ userId: DEE, provider: 'microsoft' })
  })
  it('says why a saved account no longer works', async () => {
    orgRow = { install_scheduling_user_id: NOCAL }
    expect((await (await GET()).json()).currentProblem).toMatch(/no calendar connected/)
  })
})

describe('share instructions', () => {
  it('with no account there are no steps and no placeholder', () => {
    const r = buildCalendarShareInstructions(null, 'Acme', null)
    expect(r.ready).toBe(false)
    expect(JSON.stringify(r)).not.toMatch(/\[|\]/)
    expect(r).toMatchObject({ reason: 'no_account' })
    expect(r.ready ? '' : r.message).toMatch(/Pick who crews share with first/)
  })
  it('an account with no address gives no steps either', () => {
    expect(buildCalendarShareInstructions('  ', 'Acme', 'microsoft')).toMatchObject({ ready: false, reason: 'no_address' })
  })
  it('Outlook steps for an Outlook account, Google steps for Google, each naming the kind', () => {
    const o = buildCalendarShareInstructions('a@b.test', 'Acme', 'microsoft')
    const g = buildCalendarShareInstructions('a@b.test', 'Acme', 'google')
    expect(o.ready && o.text).toMatch(/Outlook on the web/)
    expect(o.ready && o.text).toMatch(/same kind of calendar as Acme: Outlook\./)
    expect(o.ready && o.text).toContain('a@b.test')
    expect(g.ready && g.text).toMatch(/Google Calendar \(calendar\.google\.com\)/)
    expect(g.ready && g.text).toMatch(/same kind of calendar as Acme: Google\./)
    expect(o.ready && o.text).not.toMatch(/\[/)
  })
})
