/** @jest-environment node */
/**
 * Closers read and change only their OWN leads, deals and projects by id, whichever sales role slug they hold. The rule is one gate
 * (dealHiddenFrom / projectHiddenFrom / mayReadLead); these run the real routes. Everyone else keeps what they had.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
let me: Record<string, unknown> = {}
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => mockDb.client, createServerClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: me.id }, profile: me }) }))
jest.mock('@/lib/supabase/active-session', () => ({ sessionUserRefusal: async () => null, getActiveSessionUser: async () => ({ data: { user: { id: me.id } }, error: null }) }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/scheduling-create-permission', () => ({ userHasSchedulingCreate: async () => true }))
jest.mock('@/lib/files/files-object', () => ({ ...jest.requireActual('@/lib/files/files-object'), signFilesObject: async () => 'https://files.test/x' }))
jest.mock('@/lib/org-features-server', () => ({ ...jest.requireActual('@/lib/org-features-server'), orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/mfa-server', () => ({ ...jest.requireActual('@/lib/mfa-server'), getUserMfaChecked: async () => ({ data: { user: { id: me.id } } }) }))
jest.mock('@/lib/supabase-api-request-auth', () => ({ ...jest.requireActual('@/lib/supabase-api-request-auth'), resolveApiRequestAuthUser: async () => ({ user: { id: me.id }, accessToken: 't' }), getAccessTokenFromApiRequest: () => 't' }))
jest.mock('@/lib/effective-permissions', () => ({ ...jest.requireActual('@/lib/effective-permissions'), resolveEffectivePermissionNames: async () => ({ fullAccess: false, permissionNames: new Set(['customers:view', 'customers:edit', 'opportunities:edit']) }) }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { NextRequest } from 'next/server'

import { GET as closeContext } from '@/app/api/close-appointments/context/route'
import { POST as closeSubmit } from '@/app/api/close-appointments/submit/route'
import { GET as projectContract } from '@/app/api/jobs/[id]/contract/route'
import { PATCH as leadCategory } from '@/app/api/leads/[id]/category/route'
import { GET as appointmentRead, PATCH as appointmentPatch } from '@/app/api/appointments/[id]/route'
import { PATCH as customerPatch } from '@/app/api/customers/[id]/route'
import { POST as reschedule } from '@/app/api/inspections/reschedule/route'
import { POST as scheduleClose } from '@/app/api/inspections/schedule-close/route'
import { POST as inspectionStatus } from '@/app/api/inspections/status/route'
import { GET as reportRead } from '@/app/api/inspection-reports/[id]/route'
import { DELETE as measurementDelete, GET as measurementRead } from '@/app/api/measurements/[id]/route'
import { GET as proposalRead } from '@/app/api/proposals/[id]/route'
import { GET as quoteLinkRead } from '@/app/api/proposals/[id]/quote-link/route'
import { GET as signingLink } from '@/app/api/signing-link/[kind]/[id]/route'
import { POST as leadDeal } from '@/app/api/leads/[id]/opportunity/route'
import { POST as leadSchedule } from '@/app/api/leads/[id]/schedule-inspection/route'
import { POST as uploadContract } from '@/app/api/opportunities/[id]/contract/route'
import { dealHiddenFrom, projectHiddenFrom, proposalHiddenFrom } from '@/lib/category-scope'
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
        { id: 'd-mine', org_id: ORG, owner_user_id: 'me', status: 'open', address_text: '1 A St', lead_id: 'l-mine', customer_id: 'cu-mine' },
        { id: 'd-other', org_id: ORG, owner_user_id: 'other', status: 'open', address_text: '2 B St', lead_id: 'l-other', customer_id: 'cu-other' },
        { id: 'd-booked', org_id: ORG, owner_user_id: 'other', status: 'open' },
      ],
      scheduled_appointments: [
        { id: 's', org_id: ORG, opportunity_id: 'd-booked', closer_user_id: 'me' },
        { id: 's-mine', org_id: ORG, lead_id: 'l-mine', closer_user_id: 'someone', status: 'completed', scheduled_for: '2026-12-30T15:00:00Z' },
        { id: 's-other', org_id: ORG, lead_id: 'l-other', closer_user_id: 'other', opportunity_id: 'd-other', status: 'scheduled', scheduled_for: '2026-12-30T15:00:00Z' },
      ],
      customers: ['mine', 'other'].map((x) => ({ id: `cu-${x}`, org_id: ORG, name: x })),
      roof_measurements: ['mine', 'other'].map((x) => ({ id: `m-${x}`, org_id: ORG, opportunity_id: `d-${x}`, created_by: 'x' })),
      inspection_reports: ['mine', 'other'].map((x) => ({ id: `r-${x}`, org_id: ORG, opportunity_id: `d-${x}`, doc: {}, status: 'draft' })),
      proposals: [
        { id: 'q-mine', org_id: ORG, opportunity_id: 'd-mine', created_by: 'other', status: 'sent' },
        { id: 'q-other', org_id: ORG, opportunity_id: 'd-other', created_by: 'other', status: 'sent' },
        { id: 'q-made', org_id: ORG, opportunity_id: 'd-other', created_by: 'me', status: 'draft' },
      ],
      order_form_contracts: ['mine', 'other'].map((x) => ({ id: `k-${x}`, org_id: ORG, opportunity_id: `d-${x}`, created_by: 'x', status: 'pending_customer', signing_token: `t-${x}` })),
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
/** Past the gate: whatever the route says next, it is not "not found", "not allowed" or a crash. */
const passed = (status: number) => ![401, 403, 404].includes(status) && status < 500
/** Each route by record id, on someone's `mine` or `other` record. */
const ROUTES: Array<[string, (which: string) => Promise<Response>]> = [
  ['close-appointments/context', (w) => answer(closeContext(req('GET', `http://x.test/api?opportunity_id=d-${w}&id=c-${w}`)))],
  ['close-appointments/submit', (w) => answer(closeSubmit(req('POST', undefined, { opportunity_id: `d-${w}`, close_appointment_id: `c-${w}`, outcome: 'insurance_follow_up', follow_up_date: '2027-01-05' })))],
  ['jobs/[id]/contract', (w) => answer(projectContract(req('GET'), at(`p-${w}`)))],
  ['leads/[id]/category', (w) => answer(leadCategory(req('PATCH', undefined, {}), at(`l-${w}`)))],
  ['leads/[id]/opportunity', (w) => answer(leadDeal(req('POST'), at(`l-${w}`)))],
  ['leads/[id]/schedule-inspection', (w) => answer(leadSchedule(req('POST', undefined, {}), at(`l-${w}`)))],
  ['appointments/[id] GET', (w) => answer(appointmentRead(req('GET'), at(`s-${w}`)))],
  ['appointments/[id] PATCH', (w) => answer(appointmentPatch(req('PATCH', undefined, {}), at(`s-${w}`)))],
  ['inspections/reschedule', (w) => answer(reschedule(req('POST', undefined, { original_appointment_id: `s-${w}`, new_scheduled_for: '2027-01-05T10:00' })))],
  ['inspections/schedule-close', (w) => answer(scheduleClose(req('POST', undefined, { original_appointment_id: `s-${w}`, scheduled_for: '2027-01-05T10:00' })))],
  ['inspections/status', (w) => answer(inspectionStatus(req('POST', undefined, { appointment_id: `s-${w}`, outcome: 'not_home' })))],
  ['inspections/status by lead', (w) => answer(inspectionStatus(req('POST', undefined, { lead_id: `l-${w}`, outcome: 'not_home' })))],
  ['measurements/[id] GET', (w) => answer(measurementRead(req('GET'), at(`m-${w}`)))],
  ['measurements/[id] DELETE', (w) => answer(measurementDelete(req('DELETE'), at(`m-${w}`)))],
  ['inspection-reports/[id]', (w) => answer(reportRead(req('GET'), at(`r-${w}`)))],
  ['customers/[id] PATCH', (w) => answer(customerPatch(req('PATCH', undefined, {}), at(`cu-${w}`)))],
  ['proposals/[id]', (w) => answer(proposalRead(req('GET'), at(`q-${w}`)))],
  ['proposals/[id]/quote-link', (w) => answer(quoteLinkRead(req('GET'), at(`q-${w}`)))],
  ['signing-link/contract/[id]', (w) => answer(signingLink(req('GET'), { params: { kind: 'contract', id: `k-${w}` } }))],
  ['opportunities/[id]/contract', (w) => answer(uploadContract(req('POST', undefined, {}), at(`d-${w}`)))],
]

beforeEach(() => { for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

describe.each(ROUTES)('%s', (_n, call) => {
  it.each(['rep', 'sales_rep', 'closer'])('%s: another closer\'s record is not found and nothing is written; their own gets past the gate', async (role) => {
    seed(user('me', role))
    expect((await call('other')).status).toBe(404)
    expect(mockDb.writes).toEqual([])
    expect(passed((await call('mine')).status)).toBe(true)
  })
  it.each([['manager', user('m', 'sales_manager')], ['office', user('m', 'operations')], ['owner who sells', user('m', 'sales_rep', { is_super_admin: true })]])('%s: unchanged, any record', async (_w, as) => {
    seed(as)
    expect(passed((await call('other')).status)).toBe(true)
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
  it('a quote: one they made or one on their deal, also with a work category limit', async () => {
    for (const limit of [null, ['__none']]) {
      seed(user('me', 'sales_rep', { category_limit: limit }))
      const hidden = (id: string) => proposalHiddenFrom(mockDb.client as never, me as never, id)
      expect([limit, await hidden('q-mine'), await hidden('q-made'), await hidden('q-other')]).toEqual([limit, false, false, true])
      expect((await answer(proposalRead(req('GET'), at('q-mine')))).status).toBe(200)
      expect((await answer(proposalRead(req('GET'), at('q-made')))).status).toBe(200)
    }
  })
  it('inside sales and setters keep moving visits they book for a closer', async () => {
    for (const role of ['setter', 'inside_sales', 'canvasser']) {
      seed(user('setter', role))
      expect((await answer(appointmentPatch(req('PATCH', undefined, {}), at('s-other')))).status).not.toBe(404)
      expect((await answer(reschedule(req('POST', undefined, { original_appointment_id: 's-other', new_scheduled_for: '2027-01-05T10:00' })))).status).not.toBe(404)
    }
  })
  it('a visit whose owner cannot be read is refused and nothing is written, even with an own lead named beside it', async () => {
    for (const over of [{}, { category_limit: ['roofing'] }]) {
      seed(user('me', 'sales_rep', over))
      const client = mockDb.client as unknown as { from: (t: string) => Record<string, unknown> }
      const from = client.from.bind(client)
      const down: Record<string, unknown> = { select: () => down, eq: () => down, maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }
      client.from = (t) => (t === 'scheduled_appointments' ? down : from(t))
      expect((await answer(inspectionStatus(req('POST', undefined, { appointment_id: 's-other', lead_id: 'l-mine', outcome: 'not_home' })))).status).toBe(503)
      expect(mockDb.writes).toEqual([])
    }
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

/** Every route that takes a sales record's id asks a shared gate. A new one without it fails here until it does (or says why not). */
describe('sales routes by id ask a shared gate', () => {
  const DIRS = ['opportunities', 'leads', 'proposals', 'measurements', 'inspections', 'appointments', 'close-appointments', 'customers', 'inspection-reports', 'projects', 'change-orders', 'contracts', 'signing/[kind]', 'signing-link', 'referrals', 'jobs', 'ops/jobs', 'invoices']
  const GATE = /\b((deal|project|job|proposal|customer|record)HiddenFrom|(salesDoc|appointment|lead)HiddenFromCloser|mayReadLead|dealInViewerScope|assertRepCanAccessReport|billingRouteAuth|projectToolsAuth|fundingAccess|billsAccess|lotWorkGate|laborGate|recordScopeOf|loadCustomerForCaller|resolveCustomerAccess)\(/
  /** Not by a sales record's id, or closed to closers altogether. */
  const EXEMPT: Record<string, string> = {
    'proposals/[id]/line-items/[itemId]': 'admins only',
    'inspections/outcomes': 'company settings, no record id',
    'close-appointments/outcomes': 'company settings, no record id',
    'inspections/dismiss-prompt': 'the caller’s own prompt only (closer_user_id = me)',
    'customers/[id]/portal-link': 'owners only',
    'customers/[id]/portal-invite': 'seesCompanyRecords: never a closer',
    'customers/[id]/portal-signout': 'seesCompanyRecords: never a closer',
    'referrals/[id]/status': 'referral managers only',
    'contracts/sign': 'the customer’s signing token is the credential',
    'change-orders/sign': 'the customer’s signing token is the credential',
  }
  const routes = () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : f === 'route.ts' ? [p] : [] })
    const byId = (key: string) => key.includes('[') || /^(inspections|close-appointments)\//.test(key) || /^(contracts|change-orders)\/[a-z-]+$/.test(key)
    return DIRS.flatMap((d) => walk(join('app/api', d))).map((p) => ({ key: p.replace(/^app\/api\//, '').replace(/\/route\.ts$/, ''), src: readFileSync(p, 'utf8') })).filter((r) => byId(r.key) && !r.key.includes('[token]'))
  }
  it('all of them do', () => {
    expect(routes().filter((r) => !GATE.test(r.src) && !EXEMPT[r.key]).map((r) => r.key)).toEqual([])
  })
  it('the list is live: quotes, measurements, inspections and appointments are in it, and no exemption is stale', () => {
    const keys = routes().map((r) => r.key)
    for (const k of ['proposals/[id]/quote-link', 'proposals/[id]/create-project', 'measurements/[id]', 'inspections/status', 'inspections/schedule-close', 'inspections/reschedule', 'appointments/[id]', ...Object.keys(EXEMPT)]) expect(keys).toContain(k)
  })
  it('a route that picks its own user columns reads the id the gate compares', () => {
    const all = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? all(p) : f === 'route.ts' ? [p] : [] })
    expect(all('app/api').filter((p) => { const s = readFileSync(p, 'utf8'); return GATE.test(s) && /select\(`(?!id, )[^`]*\borg_id, [^`]*limitCol/.test(s) })).toEqual([])
  })
})
