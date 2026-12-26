/** @jest-environment node */
/** A lead save copies only the setter / closer it changed, only to open deals. A sold deal's credit is what people are paid on. */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
const owner = { id: 'boss', org_id: 'o', role: 'admin', is_super_admin: true, active: true, full_name: 'Boss', category_limit: null, custom_role_id: null }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'boss' }, profile: owner }) }))
jest.mock('@/lib/supabase/active-session', () => ({ sessionUserRefusal: async () => null, getActiveSessionUser: async () => ({ data: { user: { id: 'boss' } }, error: null }) }))
jest.mock('@/lib/supabase-api-request-auth', () => ({ ...jest.requireActual('@/lib/supabase-api-request-auth'), resolveApiRequestAuthUser: async () => ({ user: { id: 'boss' }, accessToken: 't' }), getAccessTokenFromApiRequest: () => 't' }))
jest.mock('@/lib/mfa-server', () => ({ ...jest.requireActual('@/lib/mfa-server'), getUserMfaChecked: async () => ({ data: { user: { id: 'boss' } } }) }))
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: async () => null }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: () => undefined }))

import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

import { NextRequest } from 'next/server'

import { PATCH as patchVisit } from '@/app/api/appointments/[id]/route'
import { PATCH as patchProject } from '@/app/api/projects/[id]/route'
import { creditChange, creditFromVisit, syncLeadCredit, syncLeadVisits, visitCreditForDeal, type CreditPeople } from '@/lib/lead-credit-sync'
import { reconcileStaleFormField } from '@/lib/stale-form-field'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const LEAD = { setter: 's1', closer: 'c1' }
function seed(over: Record<string, Row[]> = {}) {
  mockDb = createFakeDb({
    users: [owner, { id: 'c2', org_id: 'o', full_name: 'New Closer' }, { id: 'paid-c', org_id: 'o' }], orgs: [{ id: 'o', settings: {} }],
    leads: [{ id: 'l', org_id: 'o', owner_user_id: 's1', closer_user_id: 'c1' }],
    opportunities: [
      { id: 'signed', org_id: 'o', lead_id: 'l', setter_user_id: 'paid-s', owner_user_id: 'paid-c' },
      { id: 'job', org_id: 'o', lead_id: 'l', setter_user_id: 'paid-s', owner_user_id: 'paid-c' },
      { id: 'open', org_id: 'o', lead_id: 'l', setter_user_id: 's1', owner_user_id: 'c1' },
      { id: 'byhand', org_id: 'o', lead_id: 'l', setter_user_id: 'sX', owner_user_id: 'cX' },
      { id: 'elsewhere', org_id: 'o', lead_id: 'other', setter_user_id: 's1', owner_user_id: 'c1' },
    ],
    order_form_contracts: [{ id: 'k', org_id: 'o', opportunity_id: 'signed', status: 'completed', agreement_type: 'installation' }, { id: 'kv', org_id: 'o', opportunity_id: 'open', status: 'voided', agreement_type: 'installation' }],
    projects: [
      { id: 'p-signed', org_id: 'o', lead_id: 'l', opportunity_id: 'signed', owner_user_id: 'paid-c' }, { id: 'p-job', org_id: 'o', lead_id: 'l', opportunity_id: 'job', owner_user_id: 'paid-c' },
      { id: 'p-open', org_id: 'o', lead_id: 'l', opportunity_id: 'open', owner_user_id: 'c1' }, { id: 'p-loose', org_id: 'o', lead_id: 'l', opportunity_id: null, owner_user_id: 'c1' },
    ],
    production_jobs: [{ id: 'j1', org_id: 'o', project_id: 'p-signed', status: 'sold', salesperson_id: 'paid-c' }, { id: 'j2', org_id: 'o', project_id: 'p-job', status: 'collected', salesperson_id: 'paid-c' }, { id: 'j3', org_id: 'o', project_id: 'p-open', status: 'cancelled', salesperson_id: 'c1' }],
    scheduled_appointments: [
      { id: 'v-lead', org_id: 'o', lead_id: 'l', opportunity_id: null, status: 'scheduled', appointment_type: 'inspection', canvasser_user_id: 's1', closer_user_id: 'cV', scheduled_for: '2027-01-05T15:00:00Z' },
      { id: 'v-signed', org_id: 'o', lead_id: 'l', opportunity_id: 'signed', status: 'scheduled', appointment_type: 'inspection', canvasser_user_id: 'paid-s', closer_user_id: 'paid-c', scheduled_for: '2027-01-06T15:00:00Z' },
      { id: 'v-close', org_id: 'o', lead_id: 'l', opportunity_id: 'open', status: 'scheduled', appointment_type: 'close', canvasser_user_id: 's1', closer_user_id: 'c1' },
    ],
    pending_status_prompts: [], activities: [], notifications: [], ...over,
  })
  return mockDb.tables
}
/** What the lead page does with its form. */
async function save(submitted: Partial<CreditPeople>, lead: CreditPeople = LEAD) {
  const change = creditChange(lead, { ...lead, ...submitted })
  const r = await syncLeadCredit(mockDb.client as never, { orgId: 'o', leadId: 'l', change })
  await syncLeadVisits(mockDb.client as never, { orgId: 'o', leadId: 'l', change, kept: r.kept })
  return r
}
const people = (t: Record<string, Row[]>, id: string) => { const d = t.opportunities.find((o) => o.id === id)!; return [d.setter_user_id, d.owner_user_id] }
const sold = (t: Record<string, Row[]>) => JSON.stringify([people(t, 'signed'), people(t, 'job'), t.projects.slice(0, 2), t.production_jobs.slice(0, 2), t.scheduled_appointments[1]])

beforeEach(() => { for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

it('a notes-only save writes nothing, whatever the deals say', async () => {
  seed()
  expect(await save({})).toEqual({ changed: [], kept: [] })
  expect(mockDb.writes).toEqual([])
})

it('a changed setter reaches the open deals only, and only that field', async () => {
  const t = seed()
  const before = sold(t)
  expect(await save({ setter: 's2' })).toEqual({ changed: ['open', 'byhand'], kept: ['signed', 'job'] })
  expect(sold(t)).toBe(before)
  expect([people(t, 'open'), people(t, 'byhand'), people(t, 'elsewhere')]).toEqual([['s2', 'c1'], ['s2', 'cX'], ['s1', 'c1']])
  expect(t.projects.map((p) => p.owner_user_id)).toEqual(['paid-c', 'paid-c', 'c1', 'c1'])
  // The visit's own closer, moved on purpose, stays.
  expect(t.scheduled_appointments.map((v) => [v.canvasser_user_id, v.closer_user_id])).toEqual([['s2', 'cV'], ['paid-s', 'paid-c'], ['s1', 'c1']])
})

it('a changed or cleared closer reaches open deals, their project and the lead’s loose project; never a sold one', async () => {
  for (const closer of ['c2', null]) {
    const t = seed()
    const before = sold(t)
    await save({ closer })
    expect(sold(t)).toBe(before)
    expect([people(t, 'open'), people(t, 'byhand')]).toEqual([['s1', closer], ['sX', closer]])
    expect(t.projects.map((p) => p.owner_user_id)).toEqual(['paid-c', 'paid-c', closer, closer])
    expect(t.production_jobs.map((j) => j.salesperson_id)).toEqual(['paid-c', 'paid-c', closer])
  }
})

it('a stale form changes only what the person changed on it', async () => {
  // Opened when the setter was s1; a re-knock made it s9 since. They only cleared the closer.
  const now = { setter: 's9', closer: 'c1' }
  const setter = reconcileStaleFormField({ baseline: 's1', submitted: 's1', current: now.setter })
  const closer = reconcileStaleFormField({ baseline: 'c1', submitted: null, current: now.closer })
  expect(creditChange(now, { setter, closer })).toEqual({ closer: null })
  const t = seed()
  await save({ setter, closer }, now)
  expect(people(t, 'open')).toEqual(['s1', null])
})

it('a read that fails writes nothing; a deal signed in the same moment is put back', async () => {
  seed()
  const client = mockDb.client as unknown as { from: (t: string) => Record<string, unknown> }
  const from = client.from.bind(client)
  const down: Record<string, unknown> = new Proxy({}, { get: (_t, p) => (p === 'then' ? (r: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(r) : () => down) })
  client.from = (t) => (t === 'order_form_contracts' ? { select: () => down } : from(t))
  await expect(save({ setter: 's2' })).rejects.toThrow('down')
  expect(mockDb.writes).toEqual([])

  const t = seed()
  const c2 = mockDb.client as unknown as { from: (t: string) => Record<string, unknown> }
  const from2 = c2.from.bind(c2)
  let looks = 0
  c2.from = (name) => {
    if (name === 'order_form_contracts' && ++looks === 2) t.order_form_contracts.push({ id: 'k2', org_id: 'o', opportunity_id: 'open', status: 'completed', agreement_type: 'repair' })
    return from2(name)
  }
  expect((await save({ setter: 's2', closer: 'c2' })).kept).toContain('open')
  expect([people(t, 'open'), people(t, 'byhand')]).toEqual([['s1', 'c1'], ['s2', 'c2']])
  expect(t.projects[2].owner_user_id).toBe('c1')
})

it('moving a visit: its own open deal follows, a signed deal never does, even for an owner, and that is noted', async () => {
  const move = async (id: string) => (await patchVisit(new NextRequest('http://x.test/api', { method: 'PATCH', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}` }, body: JSON.stringify({ new_closer_id: 'c2' }) }), { params: { id } })) as Response
  let t = seed()
  const before = JSON.stringify([people(t, 'signed'), t.projects, t.production_jobs])
  expect((await move('v-signed')).status).toBe(200)
  expect(t.scheduled_appointments[1].closer_user_id).toBe('c2')
  expect(JSON.stringify([people(t, 'signed'), t.projects, t.production_jobs])).toBe(before)
  expect(t.activities.map((a) => a.body)).toContainEqual(expect.stringContaining('keeps its sale credit'))
  expect(people(t, 'open')).toEqual(['s1', 'c1']) // another deal on the lead is not this visit's
  t = seed()
  const s = sold(t)
  expect((await move('v-lead')).status).toBe(200)
  expect(sold(t)).toBe(s)
  expect([people(t, 'open'), t.projects[2].owner_user_id]).toEqual([['s1', 'c2'], 'c2'])
})

it('a logged visit result credits who ran and set it on an open deal, not over credit set by hand, never on a sold one', async () => {
  const visit = { closer_user_id: 'ran', canvasser_user_id: 'set' }
  expect(creditFromVisit({ setter_user_id: 's', owner_user_id: 'c' }, visit, 'lead', false)).toEqual({ owner_user_id: 'ran', setter_user_id: 'set' })
  expect(creditFromVisit({ setter_user_id: 's', owner_user_id: 'c' }, visit, 'lead', true)).toEqual({})
  expect(creditFromVisit({ setter_user_id: null, owner_user_id: 'c' }, visit, 'lead', true)).toEqual({ setter_user_id: 'set' })
  expect(creditFromVisit({ setter_user_id: 's', owner_user_id: 'ran' }, { closer_user_id: 'ran' }, 'lead', false)).toEqual({}) // the lead's setter only fills a blank
  const ask = (opportunityId: string) => visitCreditForDeal(mockDb.client as never, { orgId: 'o', opportunityId, visit, leadSetterId: 's1' })
  seed({ activities: [{ id: 'a', org_id: 'o', opportunity_id: 'byhand', type: 'note', body: 'Sale credit confirmed by Pat at contract signing. Setter: nobody → X.' }] })
  expect([await ask('signed'), await ask('job'), await ask('byhand'), await ask('open')]).toEqual([{}, {}, {}, { owner_user_id: 'ran', setter_user_id: 'set' }])
})

it('a sold project’s owner is changed on its deal, not on the project', async () => {
  const t = seed()
  const patch = async (id: string, body: Row) => ((await patchProject(new Request('http://x.test', { method: 'PATCH', body: JSON.stringify(body) }), { params: { id } })) as Response).status
  expect([await patch('p-signed', { owner_user_id: 'c2' }), await patch('p-signed', { notes: 'x', owner_user_id: 'paid-c' }), await patch('p-open', { owner_user_id: 'c2' })]).toEqual([409, 200, 200])
  expect([t.projects[0].owner_user_id, t.projects[2].owner_user_id]).toEqual(['paid-c', 'c2'])
})

/** Who may write the people a sale is paid to on an existing deal, project or job. A new writer fails here until it uses the shared ones. */
it('only the known writers change a deal’s setter / closer, a project’s owner or a job’s salesperson', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return f === '__tests__' ? [] : statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [] })
  const found = new Set<string>()
  for (const p of [...files('app'), ...files('lib'), ...files('components')]) {
    const src = readFileSync(p, 'utf8')
    for (const m of Array.from(src.matchAll(/from\('(opportunities|projects|production_jobs)'\)\s*\.update\(\{([^}]*)/g))) {
      if (/\b(owner_user_id|setter_user_id|salesperson_id)\b/.test(m[2])) found.add(p)
    }
    if (/\b\w*[uU]pdate\w*\.(owner_user_id|setter_user_id|salesperson_id) = /.test(src) && /from\('(opportunities|projects|production_jobs)'\)/.test(src)) found.add(p)
  }
  expect(Array.from(found).sort()).toEqual([
    'app/api/contracts/sign/route.ts', // the sale itself: the deal's closer onto its job
    'app/api/ops/jobs/route.ts', // Send to operations: the deal's own closer
    'app/leads/[id]/LeadView.tsx', // the lead's own row
    'lib/contracts/job-closer.ts', // a job made at the sale: the deal's closer onto its project
    'lib/contracts/uploaded-contract.ts', // the sale itself: the deal's confirmed closer
    'lib/deal-sale-credit.ts',
    'lib/lead-credit-sync.ts',
    'lib/payroll-attribution-sync.ts',
  ])
})
