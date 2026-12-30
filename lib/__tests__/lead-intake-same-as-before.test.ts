/** @jest-environment node */
/**
 * What /api/webhooks/leads answered, saved, belled and emailed BEFORE its body moved into lib/lead-intake-create.ts (recorded on
 * main 0e92ee4f). The snapshot is the old behaviour: never update it to make a change pass.
 */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { resetPublicEstimateRateLimitForTests } from '@/lib/public-estimate-rate-limit'

const sendMail = jest.fn(async (_m: Record<string, unknown>) => ({}))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail }) } }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: () => 'crm@example.com' }))
let db: ReturnType<typeof createFakeDb>
let failLeads: string | null = null
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    return {
      ...client,
      from: (t: string) => {
        // The new tables as they are before migration 202612300300: not there. The webhook must not notice.
        if (t === 'lead_turned_away' || t === 'lead_source_old_links') {
          const gone = Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } })
          return { insert: () => gone, select: () => ({ eq: () => ({ maybeSingle: () => gone }) }) }
        }
        const q = client.from(t)
        if (failLeads && t === 'leads') q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '22001', message: failLeads } }) }) })
        return q
      },
    }
  },
}))

import { GET, OPTIONS, POST } from '@/app/api/webhooks/leads/route'

const ORG = '11111111-1111-4111-8111-111111111111'
const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'

const rotate = (args: Record<string, unknown>, t: Record<string, Array<Record<string, unknown>>>) => {
  const ptrs = (t.lead_routing_pointers ??= [])
  let p = ptrs.find((r) => r.scope === args.p_scope)
  if (!p) ptrs.push((p = { id: 'ptr', scope: args.p_scope, last_user_id: null }))
  const ids = args.p_user_ids as string[]
  p.last_user_id = ids[(ids.indexOf(p.last_user_id as string) + 1) % ids.length]
  return p.last_user_id
}
let attempts: Record<string, number> = {}
const takeAttempt = (args: Record<string, unknown>) => (attempts[String(args.p_key)] = (attempts[String(args.p_key)] ?? 0) + 1) <= (args.p_limit as number)

const source = (id: string, extra: Record<string, unknown> = {}) => ({
  id, org_id: ORG, name: `Source ${id}`, source_type: 'website', webhook_token: `tok-${id}`, webhook_enabled: true, is_active: true, total_leads_received: 4, ...extra,
})
function seed(settings: Record<string, unknown> = {}) {
  attempts = {}
  db = createFakeDb(
    {
      orgs: [{ id: ORG, settings }],
      lead_sources: [
        source('json', { default_campaign_id: 'camp-default', service_options: ['Weekly lawn care', 'Pressure washing'] }),
        source('mapped', { field_mapping: { name: 'who', phone: 'tel_no', email: 'mail', address: 'place', message: 'words', notes: 'memo', first_name: 'fn', last_name: 'ln' }, auto_assign_user_id: B }),
        source('public', { public_form: true, form_daily_cap: 3 }),
        source('off', { is_active: false }),
        source('hook-off', { webhook_enabled: false }),
      ],
      campaigns: [{ id: 'camp-default', org_id: ORG, name: 'Default', total_leads: 0 }, { id: 'camp-spring', org_id: ORG, name: 'Spring 50%_off', total_leads: 0 }],
      users: [
        { id: A, org_id: ORG, active: true, role: 'sales_rep', email: 'a@x.test' },
        { id: B, org_id: ORG, active: true, role: 'sales_rep', email: 'b@x.test' },
        { id: 'adm', org_id: ORG, role: 'admin', active: true, email: 'adm@x.test', created_at: '2026-01-01' },
      ],
    },
    { rpc: { lead_routing_next: rotate, portal_take_attempt: takeAttempt } }
  )
}

type Send = { source?: string | null; body?: unknown; raw?: string; headers?: Record<string, string>; ip?: string }
async function send({ source: s = 'json', body, raw, headers = {}, ip = '203.0.113.5' }: Send) {
  const res = await POST(
    new NextRequest(`https://crm.example/api/webhooks/leads${s ? `?token=tok-${s}` : ''}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://site.test', 'x-forwarded-for': ip, ...headers },
      body: raw ?? JSON.stringify(body),
    })
  )
  return { status: res.status, headers: Object.fromEntries(Array.from(res.headers.entries()).sort()), body: await res.text() }
}
const NOW = '2026-12-30T15:00:00.000Z'
/** Everything the request left behind, except tables that did not exist before this change. */
const left = () => ({
  leads: db.tables.leads ?? [],
  activities: db.tables.activities ?? [],
  notifications: db.tables.notifications ?? [],
  pointers: db.tables.lead_routing_pointers ?? [],
  sources: db.tables.lead_sources.map((x) => [x.id, x.total_leads_received, x.last_lead_at ?? null]),
  campaigns: db.tables.campaigns.map((c) => [c.id, c.total_leads]),
  mail: sendMail.mock.calls.map((c) => c[0]),
})

const ENV = { ...process.env }
beforeEach(() => {
  jest.useFakeTimers({ now: new Date(NOW), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'setTimeout', 'clearTimeout'] })
  process.env = { ...ENV, NEXT_PUBLIC_APP_URL: 'https://crm.example' }
  for (const k of ['WEBHOOK_SECRET', 'LEADS_WEBHOOK_SECRET', 'DEPLOYMENT_ORG_ID', 'APP_BASE_DOMAIN']) delete process.env[k]
  failLeads = null
  sendMail.mockClear()
  resetPublicEstimateRateLimitForTests()
  seed()
  for (const k of ['log', 'error', 'warn'] as const) jest.spyOn(console, k).mockImplementation(() => undefined)
})
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })
afterAll(() => { process.env = ENV })

const CASES: Record<string, Send> = {
  'full name, service, message': { body: { name: ' Pat Lee ', phone: '850-555-0100', email: 'p@x.test', address: '1 Oak St', service_requested: 'pressure  washing', message: 'Driveway' } },
  'first and last, split address, project, custom fields': { body: { firstName: 'Ana', lastName: 'Ruiz', phoneNumber: '1', street: '2 Elm', city: 'Destin', state: 'FL', postalCode: '32541', project_type: 'New', service: 'Gutters', notes: 'n', message: 'm', custom_fields: { gate: 'left', beds: 2 }, id: 'ext-9' } },
  'campaign by name with wildcards in it': { body: { name: 'C', campaign: 'spring 50%_off' } },
  'campaign by id, and one that is not this company’s': { body: { name: 'C', campaign_id: 'camp-other' } },
  'an empty body still makes a lead': { body: {} },
  'mapped fields': { source: 'mapped', body: { who: 'Mo', tel_no: '5', mail: 'mo@x.test', place: '9 Pine', words: 'hello', memo: 'memo text' } },
  'mapped first and last': { source: 'mapped', body: { fn: 'Jo', ln: 'Day' } },
  'html in the name': { body: { name: '<b>x</b>', phone: '"5"' } },
  'a name that is a number (throws inside)': { body: { name: 12345 } },
  'an array': { raw: '[1,2]' },
  'not json': { raw: 'name=Pat&phone=1' },
  'json null': { raw: 'null' },
  'unknown token': { source: 'nope', body: { name: 'x', phone: '5550100200' } },
  'source off': { source: 'off', body: { name: 'x', phone: '5550100200' } },
  'webhook off': { source: 'hook-off', body: { name: 'x', phone: '5550100200' } },
  'no token, company named in the body': { source: null, body: { org_id: ORG, firstName: 'x', phone: '5550100200' } },
  'token in the header': { source: null, headers: { 'x-webhook-token': 'tok-json' }, body: { name: 'Head' } },
  'form post with the trap empty': { body: { name: 'F', phone: '1', hp_check: '' } },
  'form post with the trap filled': { body: { name: 'F', phone: '1', hp_check: 'spam' } },
  'form post with nothing to reach': { body: { name: 'F', hp_check: '' } },
  'public source without the trap': { source: 'public', body: { name: 'F', phone: '5550100200' } },
  'public source, fine': { source: 'public', body: { name: 'F', phone: '5550100200', hp_check: '' } },
}

test.each(Object.entries(CASES))('%s', async (_name, input) => {
  expect({ answer: await send(input), left: left() }).toMatchSnapshot()
})

test('taking turns, over the daily cap, and over the visitor limit', async () => {
  seed({ leadIntake: { mode: 'rotate', userIds: [A, B], rules: [] } })
  const answers = []
  for (let i = 0; i < 4; i++) answers.push(await send({ source: 'public', body: { name: `N${i}`, phone: '5550100200', hp_check: '' }, ip: `198.51.100.${i}` }))
  for (let i = 0; i < 6; i++) answers.push(await send({ body: { name: `V${i}`, phone: '5550100200', hp_check: '' } }))
  expect({ answers, left: left() }).toMatchSnapshot()
})

test('the lead does not save', async () => {
  failLeads = 'value too long'
  expect({ answer: await send({ body: { name: 'x', phone: '5550100200' } }), left: left() }).toMatchSnapshot()
})

test('shared key on a one-company copy', async () => {
  process.env.WEBHOOK_SECRET = 'k'
  process.env.DEPLOYMENT_ORG_ID = ORG
  const answers = [
    await send({ source: null, headers: { 'x-api-key': 'bad' }, body: { name: 'x' } }),
    await send({ source: null, headers: { 'x-api-key': 'k' }, body: { name: 'x', org_id: 'other' } }),
    await send({ source: null, headers: { authorization: 'Bearer k' }, body: { name: 'Shared', phone: '1' } }),
  ]
  expect({ answers, left: left() }).toMatchSnapshot()
})

test('GET and OPTIONS', async () => {
  const get = await GET(new NextRequest('https://crm.example/api/webhooks/leads'))
  const pre = await OPTIONS(new NextRequest('https://crm.example/api/webhooks/leads', { method: 'OPTIONS', headers: { origin: 'https://site.test' } }))
  expect({ get: await get.json(), pre: [pre.status, Object.fromEntries(Array.from(pre.headers.entries()).sort())] }).toMatchSnapshot()
})
