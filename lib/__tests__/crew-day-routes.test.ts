/** @jest-environment node */
/** The crew day routes: a token reaches only its own crew's visits, re-checked on every call; no price field ever leaves. */
const mockCrew = jest.fn()
const mockVisit = jest.fn()
const mockRecord = jest.fn()
const mockMoney = jest.fn()
const mockTap = jest.fn()
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: (...a: unknown[]) => mockCrew(...a) }))
jest.mock('@/lib/service-plans-db', () => ({ loadCrewVisit: (...a: unknown[]) => mockVisit(...a) }))
jest.mock('@/lib/visit-collections-db', () => ({ recordPendingCollection: (...a: unknown[]) => mockRecord(...a), loadCrewMoney: (...a: unknown[]) => mockMoney(...a) }))
jest.mock('@/lib/visit-checklist-db', () => ({ tapVisitChecklist: (...a: unknown[]) => mockTap(...a) }))
const mockAuth = jest.fn()
const mockSession = jest.fn()
jest.mock('@/lib/auth', () => ({ getAuthContext: () => mockAuth(), sessionState: () => mockSession() }))

import { POST as collect } from '@/app/api/crew/day/[token]/visits/[id]/collect/route'
import { POST as checklist } from '@/app/api/crew/day/[token]/visits/[id]/checklist/route'
import { GET as status } from '@/app/api/crew/day/[token]/status/route'

const req = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const P = (token = 't1', id = 'v1') => ({ params: { token, id } })
const CREW = { orgId: 'o1', subId: 's1' }

beforeEach(() => {
  jest.resetAllMocks()
  mockCrew.mockImplementation(async (_a: unknown, t: string) => (t === 't1' ? CREW : null))
  mockVisit.mockImplementation(async (_a: unknown, _c: unknown, id: string) => (id === 'v1' ? { id: 'v1', customerId: 'c1' } : null))
  mockMoney.mockResolvedValue({ v1: { dueCents: 7000, pendingCents: 2000, canPayOnline: true } })
  mockRecord.mockResolvedValue({ ok: true })
  mockTap.mockResolvedValue({ ok: true, checklist: [] })
})

describe('crew collect route', () => {
  it('a bad or dead token is 404 and records nothing', async () => {
    const r = await collect(req({ amount: '10', method: 'cash' }), P('nope'))
    expect(r.status).toBe(404)
    expect(mockRecord).not.toHaveBeenCalled()
  })
  it("another crew's (or unknown) visit is 404 and records nothing", async () => {
    const r = await collect(req({ amount: '10', method: 'cash' }), P('t1', 'other'))
    expect(r.status).toBe(404)
    expect(mockRecord).not.toHaveBeenCalled()
  })
  it('a bad amount is 400; a good one records a pending row scoped to the token crew, and only the owed number comes back', async () => {
    expect((await collect(req({ amount: '-5', method: 'cash' }), P())).status).toBe(400)
    const r = await collect(req({ amount: '10', method: 'cash' }), P())
    expect(r.status).toBe(200)
    expect(mockRecord).toHaveBeenCalledWith({}, 'o1', expect.objectContaining({ subId: 's1', visitId: 'v1', customerId: 'c1' }))
    const body = await r.json()
    expect(Object.keys(body.money).sort()).toEqual(['canPayOnline', 'dueCents', 'pendingCents'])
    expect(JSON.stringify(body)).not.toMatch(/price|cost|profit|margin|commission|phone|email/i)
  })
  it("a refusal from the writer (over what's owed) passes through with its status", async () => {
    mockRecord.mockResolvedValueOnce({ ok: false, status: 409, error: 'More than owed' })
    expect((await collect(req({ amount: '9999', method: 'cash' }), P())).status).toBe(409)
  })
})

describe('crew checklist route', () => {
  it('dead token and foreign visit are 404 and write nothing', async () => {
    expect((await checklist(req({ label: 'Mow', done: true }), P('nope'))).status).toBe(404)
    expect((await checklist(req({ label: 'Mow', done: true }), P('t1', 'other'))).status).toBe(404)
    expect(mockTap).not.toHaveBeenCalled()
  })
})

/**
 * A signed-in crew lead's "My day" (app/my-day): the token `me.<crew id>` resolves only for the session's own LEAD of that
 * active crew in the session's company. No crew_day_links row is ever read or written for it; texted tokens are unchanged.
 */
describe('resolveCrewDay: me.<crew> for a signed-in lead', () => {
  const { resolveCrewDay } = jest.requireActual('@/lib/service-plans-db') as typeof import('@/lib/service-plans-db')
  const ORG = '0a0a0a0a-0000-4000-8000-00000000000a'
  const OTHER_ORG = '0b0b0b0b-0000-4000-8000-00000000000b'
  const CREW = '11111111-0000-4000-8000-000000000001'
  const CREW2 = '11111111-0000-4000-8000-000000000002'
  const OTHER_CREW = '22222222-0000-4000-8000-000000000001'
  const LEAD = 'aaaaaaaa-0000-4000-8000-000000000001'
  const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000002'
  const OTHER_LEAD = 'bbbbbbbb-0000-4000-8000-000000000001'
  const TEXTED = 'T'.repeat(32)
  type Row = Record<string, unknown>
  let tables: Record<string, Row[]>
  const touched: string[] = []
  /** Rows filtered by every .eq(); records every table read and every write. */
  const fake = () => ({
    from(table: string) {
      touched.push(table)
      const filters: Array<[string, unknown]> = []
      const rows = () => (tables[table] ?? []).filter((r) => filters.every(([k, v]) => r[k] === v))
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push([k, v]), q),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        upsert: () => { throw new Error(`write to ${table}`) },
        insert: () => { throw new Error(`write to ${table}`) },
        update: () => { throw new Error(`write to ${table}`) },
      }
      return q
    },
  })
  const signedIn = (id: string, org = ORG, active = true) => mockAuth.mockResolvedValue({ authUser: { id }, profile: { id, org_id: org, active } })
  const me = (sub: string) => `me.${sub}`

  beforeEach(() => {
    touched.length = 0
    tables = {
      crew_members: [
        { org_id: ORG, sub_id: CREW, user_id: LEAD, is_lead: true },
        { org_id: ORG, sub_id: CREW, user_id: MEMBER, is_lead: false },
        { org_id: ORG, sub_id: CREW2, user_id: OTHER_LEAD, is_lead: true },
        { org_id: OTHER_ORG, sub_id: OTHER_CREW, user_id: OTHER_LEAD, is_lead: true },
      ],
      sub_contractors: [
        { org_id: ORG, id: CREW, company_name: 'Crew One', active: true },
        { org_id: ORG, id: CREW2, company_name: 'Crew Two', active: true },
        { org_id: OTHER_ORG, id: OTHER_CREW, company_name: 'Other Co Crew', active: true },
      ],
      crew_day_links: [{ org_id: ORG, sub_id: CREW, token: TEXTED, expires_at: new Date(Date.now() + 86_400_000).toISOString() }],
    }
  })

  it("the lead resolves their own crew, in their own company, without touching crew links", async () => {
    signedIn(LEAD)
    expect(await resolveCrewDay(fake() as never, me(CREW))).toEqual({ orgId: ORG, subId: CREW, crewName: 'Crew One', userId: LEAD })
    expect(touched).not.toContain('crew_day_links')
  })
  it('a member who is not lead, a lead of another crew, and a lead in another company are refused', async () => {
    signedIn(MEMBER)
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
    signedIn(OTHER_LEAD)
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
    // Another company's lead naming that company's own crew while signed in here (wrong org) — and naming it from its own org.
    signedIn(OTHER_LEAD, ORG)
    expect(await resolveCrewDay(fake() as never, me(OTHER_CREW))).toBeNull()
    signedIn(LEAD, OTHER_ORG)
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
  })
  it('no session, a deactivated user, an auth failure, and a turned-off crew are refused', async () => {
    mockAuth.mockResolvedValue(null)
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
    signedIn(LEAD, ORG, false)
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
    mockAuth.mockRejectedValue(new Error('Service unavailable'))
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
    signedIn(LEAD)
    tables.sub_contractors[0].active = false
    expect(await resolveCrewDay(fake() as never, me(CREW))).toBeNull()
  })
  it('malformed me. tokens are refused before any read', async () => {
    signedIn(LEAD)
    for (const t of ['me.', 'me.not-a-uuid', `me.${CREW}x`, `ME.${CREW}.x`, `me.${CREW} `]) expect(await resolveCrewDay(fake() as never, t)).toBeNull()
    expect(touched).toEqual([])
  })
  it('a texted token is unchanged: it resolves with no session at all, and the session never widens it', async () => {
    mockAuth.mockResolvedValue(null)
    expect(await resolveCrewDay(fake() as never, TEXTED)).toEqual({ orgId: ORG, subId: CREW, crewName: 'Crew One' })
    expect(mockAuth).not.toHaveBeenCalled()
    signedIn(LEAD)
    expect(await resolveCrewDay(fake() as never, 'U'.repeat(32))).toBeNull()
  })
})

describe('crew status route: My day signed out', () => {
  const ME = 'me.11111111-0000-4000-8000-000000000001'
  it('a me. link with no session says signedOut (the page sends them to sign in, not "ask for a new link")', async () => {
    mockAuth.mockResolvedValue(null)
    mockSession.mockResolvedValue('signed_out')
    expect(await (await status(new Request('http://x'), { params: { token: ME } })).json()).toEqual({ active: false, signedOut: true })
  })
  it('a session cookie for a deactivated or another company\'s person is not "signed out"', async () => {
    mockAuth.mockResolvedValue(null)
    mockSession.mockResolvedValue('refused')
    expect(await (await status(new Request('http://x'), { params: { token: ME } })).json()).toEqual({ active: false })
  })
  it('a me. link refused while signed in, and a dead texted link, are plain inactive', async () => {
    mockAuth.mockResolvedValue({ profile: { id: 'u', org_id: 'o', active: true } })
    mockSession.mockResolvedValue('ok')
    expect(await (await status(new Request('http://x'), { params: { token: ME } })).json()).toEqual({ active: false })
    mockAuth.mockResolvedValue(null)
    expect(await (await status(new Request('http://x'), { params: { token: 'nope' } })).json()).toEqual({ active: false })
    expect(await (await status(new Request('http://x'), { params: { token: 't1' } })).json()).toEqual({ active: true })
  })
})
