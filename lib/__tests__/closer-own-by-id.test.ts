/** @jest-environment node */
/**
 * Closers read and change only their OWN leads, deals and projects by id, whichever sales role slug they hold. The rule is one gate
 * (dealHiddenFrom / projectHiddenFrom / mayReadLead); these run the real routes. Everyone else keeps what they had.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
let me: Record<string, unknown> = {}
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: me.id }, profile: me }) }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ data: { user: { id: me.id } }, error: null }) }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/scheduling-create-permission', () => ({ userHasSchedulingCreate: async () => true }))
jest.mock('@/lib/files/files-object', () => ({ ...jest.requireActual('@/lib/files/files-object'), signFilesObject: async () => 'https://files.test/x' }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { NextRequest } from 'next/server'

import { GET as closeContext } from '@/app/api/close-appointments/context/route'
import { POST as closeSubmit } from '@/app/api/close-appointments/submit/route'
import { GET as projectContract } from '@/app/api/jobs/[id]/contract/route'
import { PATCH as leadCategory } from '@/app/api/leads/[id]/category/route'
import { POST as leadDeal } from '@/app/api/leads/[id]/opportunity/route'
import { POST as leadSchedule } from '@/app/api/leads/[id]/schedule-inspection/route'
import { POST as uploadContract } from '@/app/api/opportunities/[id]/contract/route'
import { dealHiddenFrom, projectHiddenFrom } from '@/lib/category-scope'
import { mayReadLead } from '@/lib/contact-scope'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'o'
const user = (id: string, role: string, over = {}) => ({ id, org_id: ORG, role, is_super_admin: false, category_limit: null, custom_role_id: null, active: true, ...over })

function seed(as: Record<string, unknown>) {
  me = as
  mockDb = createFakeDb(
    {
      users: [as], orgs: [{ id: ORG, settings: {} }],
      leads: [{ id: 'l-mine', org_id: ORG, owner_user_id: 'setter', closer_user_id: 'me' }, { id: 'l-other', org_id: ORG, owner_user_id: 'other' }],
      opportunities: [
        { id: 'd-mine', org_id: ORG, owner_user_id: 'me', status: 'open', address_text: '1 A St', lead_id: 'l-mine' },
        { id: 'd-other', org_id: ORG, owner_user_id: 'other', status: 'open', address_text: '2 B St', lead_id: 'l-other' },
        { id: 'd-booked', org_id: ORG, owner_user_id: 'other', status: 'open' },
      ],
      scheduled_appointments: [{ id: 's', org_id: ORG, opportunity_id: 'd-booked', closer_user_id: 'me' }],
      close_appointments: ['mine', 'other', 'booked'].map((x) => ({ id: `c-${x}`, org_id: ORG, opportunity_id: `d-${x}` })),
      projects: [
        { id: 'p-mine', org_id: ORG, opportunity_id: 'd-mine', owner_user_id: 'x', contract_pdf_path: 'org/o/a.pdf' },
        { id: 'p-other', org_id: ORG, opportunity_id: 'd-other', owner_user_id: 'other', contract_pdf_path: 'org/o/b.pdf' },
        { id: 'p-owned', org_id: ORG, opportunity_id: null, owner_user_id: 'me', contract_pdf_path: 'org/o/c.pdf' },
      ],
    },
    // The database's rule (arx_private.lead_mine) for these rows: the lead's owner or closer.
    { rpc: { my_lead_ids: (a, t) => (a.p_ids as string[]).filter((id) => t.leads.some((l) => l.id === id && [l.owner_user_id, l.closer_user_id].includes(a.p_user as string))) } }
  )
}

const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const req = (method: string, url = 'http://x.test/api', body?: unknown) => new NextRequest(url, { method, headers: { cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const at = (id: string) => ({ params: { id } })

const answer = (p: Promise<unknown>) => p as Promise<Response>
/** Each route by record id, on someone's `mine` or `other` record. */
const ROUTES: Array<[string, (which: string) => Promise<Response>]> = [
  ['close-appointments/context', (w) => answer(closeContext(req('GET', `http://x.test/api?opportunity_id=d-${w}&id=c-${w}`)))],
  ['close-appointments/submit', (w) => answer(closeSubmit(req('POST', undefined, { opportunity_id: `d-${w}`, close_appointment_id: `c-${w}`, outcome: 'insurance_follow_up', follow_up_date: '2027-01-05' })))],
  ['jobs/[id]/contract', (w) => answer(projectContract(req('GET'), at(`p-${w}`)))],
  ['leads/[id]/category', (w) => answer(leadCategory(req('PATCH', undefined, {}), at(`l-${w}`)))],
  ['leads/[id]/opportunity', (w) => answer(leadDeal(req('POST'), at(`l-${w}`)))],
  ['leads/[id]/schedule-inspection', (w) => answer(leadSchedule(req('POST', undefined, {}), at(`l-${w}`)))],
  ['opportunities/[id]/contract', (w) => answer(uploadContract({ formData: async () => new FormData() } as unknown as NextRequest, at(`d-${w}`)))],
]

beforeEach(() => { for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

describe.each(ROUTES)('%s', (_n, call) => {
  it.each(['rep', 'sales_rep', 'closer'])('%s: another closer\'s record is not found and nothing is written; their own gets past the gate', async (role) => {
    seed(user('me', role))
    expect((await call('other')).status).toBe(404)
    expect(mockDb.writes).toEqual([])
    expect((await call('mine')).status).not.toBe(404)
  })
  it.each([['manager', user('m', 'sales_manager')], ['office', user('m', 'operations')], ['owner who sells', user('m', 'sales_rep', { is_super_admin: true })]])('%s: unchanged, any record', async (_w, as) => {
    seed(as)
    expect((await call('other')).status).not.toBe(404)
  })
})

describe('the one gate', () => {
  it('a closer keeps a deal they run the appointment on, and a project they own with no deal', async () => {
    seed(user('me', 'sales_rep'))
    const p = me as never
    expect(await dealHiddenFrom(mockDb.client as never, p, 'd-booked')).toBe(false)
    expect(await projectHiddenFrom(mockDb.client as never, p, 'p-owned')).toBe(false)
    expect(await projectHiddenFrom(mockDb.client as never, p, 'p-other')).toBe(true)
    expect(await dealHiddenFrom(mockDb.client as never, p, 'no-such-deal')).toBe(true)
  })
  it('a setter booking a deal for a closer is not a closer: no new limit, no query', async () => {
    seed(user('setter', 'setter'))
    expect(await dealHiddenFrom(mockDb.client as never, me as never, 'd-other')).toBe(false)
    expect((await leadSchedule(req('POST', undefined, {}), at('l-other'))).status).toBe(400) // past the gate: only the date is missing
  })
  it('a lead read by id follows the same rule', async () => {
    seed(user('me', 'sales_rep'))
    expect(await mayReadLead(mockDb.client as never, me as never, 'l-mine')).toBe(true)
    expect(await mayReadLead(mockDb.client as never, me as never, 'l-other')).toBe(false)
  })
})

/** A closer is rep, sales_rep or closer. Naming only some of them is how the others got in. */
describe('no route tests for `rep` alone', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [] })
  const ALONE = [/\brole\b[^\n;{}]{0,40}?[!=]==?\s*['"]rep['"]/i, /['"]rep['"]\s*[!=]==?[^\n;]{0,40}\brole\b/i, /\.(eq|neq)\(\s*['"]role['"]\s*,\s*['"]rep['"]/]
  const bad = (src: string) => ALONE.some((re) => re.test(src)) || (src.match(/\[[^\][]*['"]rep['"][^\][]*\]/g) ?? []).some((list) => /setter|canvasser|sales_rep|closer|manager/.test(list) && !(/['"]sales_rep['"]/.test(list) && /['"]closer['"]/.test(list)))
  it('catches the forms it is for', () => {
    for (const s of ["if (profile.role === 'rep') {", "if (profile.role !== 'rep' && x)", "String(profile.role).toLowerCase() === 'rep'", ".eq('role', 'rep')", "['rep', 'sales_rep', 'setter'].includes(role)"]) expect([s, bad(s)]).toEqual([s, true])
    for (const s of ["if (kind === 'rep')", "new Set(['rep', 'sales_rep', 'closer'])", "[['rep', 'Rep'], ['jobs', 'Jobs']]"]) expect([s, bad(s)]).toEqual([s, false])
  })
  it('app/api and app/leads are clean', () => {
    expect([...files('app/api'), ...files('app/leads')].filter((f) => bad(readFileSync(f, 'utf8')))).toEqual([])
  })
})
