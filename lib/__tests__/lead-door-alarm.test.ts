/** @jest-environment node */
/** Website leads that are turned away: written down for the right company, the owner told once, the person never lost, a test never counted. */
import { NextRequest } from 'next/server'

import { __resetCompanyLinksCacheForTests } from '@/lib/company-links'
import { resetPublicEstimateRateLimitForTests } from '@/lib/public-estimate-rate-limit'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const sendMail = jest.fn(async (_m: { to: string; subject: string; text: string }) => ({}))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail }) } }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: () => 'crm@example.com' }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
let fence: Record<string, unknown> = { kind: 'open' }
jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => fence, getRequestCompanyFence: async () => fence }))
let me: Record<string, unknown> | null = null
jest.mock('@/lib/auth', () => ({
  profileAllowedOnThisDeployment: () => true,
  requireAuthApi: async () => { if (!me) throw new Error('no'); return { profile: me } },
}))

import { GET as connectGet, POST as connectPost } from '@/app/api/lead-sources/connect/route'
import { DELETE, GET as sourcesGet, PATCH, PUT } from '@/app/api/lead-sources/route'
import { POST as webhook } from '@/app/api/webhooks/leads/route'
import { runLeadDoorWatch } from '@/lib/lead-doors-db'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const SITE = id(1), ZAP = id(2), PAGE = id(3), OWNER = id(11), REP = id(12), THEIRS = id(21)
const NOW = new Date('2026-12-30T15:00:00Z')
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString()
const ENV = { ...process.env }

/** The database fills created_at; the in-memory one does not. */
function stampCreatedAt() {
  const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
  const from = client.from
  client.from = (t) => {
    const q = from(t)
    const insert = q.insert as (p: unknown) => unknown
    q.insert = (p: Record<string, unknown> | Array<Record<string, unknown>>) => insert((Array.isArray(p) ? p : [p]).map((r) => ({ created_at: new Date().toISOString(), ...r })))
    return q
  }
}

let attempts: Record<string, number> = {}
let next = 100
const pointerMoves: unknown[] = []
beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'setTimeout', 'clearTimeout'] })
  process.env = { ...ENV, NEXT_PUBLIC_APP_URL: 'https://acme.example' }
  for (const k of ['WEBHOOK_SECRET', 'LEADS_WEBHOOK_SECRET', 'DEPLOYMENT_ORG_ID', 'APP_BASE_DOMAIN']) delete process.env[k]
  for (const k of ['log', 'error', 'warn'] as const) jest.spyOn(console, k).mockImplementation(() => undefined)
  attempts = {}
  pointerMoves.length = 0
  fence = { kind: 'open' }
  me = { id: OWNER, org_id: ORG, role: 'owner', active: true, email: 'owner@acme.test' }
  sendMail.mockClear()
  resetPublicEstimateRateLimitForTests()
  __resetCompanyLinksCacheForTests()
  db = createFakeDb(
    {
      orgs: [
        { id: ORG, name: 'Acme Lawn', timezone: 'America/New_York', settings: { requestPage: { sourceId: PAGE }, leadIntake: { mode: 'rotate', userIds: [REP, OWNER], rules: [] } } },
        { id: OTHER, name: 'Other Co', timezone: 'America/Chicago', settings: {} },
      ],
      lead_sources: [
        { id: SITE, org_id: ORG, name: 'Website form', source_type: 'website', webhook_token: 'tok-site', webhook_enabled: true, is_active: true, total_leads_received: 7, last_lead_at: null, default_campaign_id: 'camp', auto_assign_user_id: REP, field_mapping: { name: 'name' } },
        { id: ZAP, org_id: ORG, name: 'Zapier', source_type: 'other', webhook_token: 'tok-zap', webhook_enabled: true, is_active: true, total_leads_received: 0, last_lead_at: null },
        { id: PAGE, org_id: ORG, name: 'Request page', source_type: 'website', webhook_token: 'tok-page', webhook_enabled: false, public_form: true, is_active: true, last_lead_at: null },
        { id: THEIRS, org_id: OTHER, name: 'Their site', source_type: 'website', webhook_token: 'tok-theirs', webhook_enabled: true, is_active: true, last_lead_at: null },
      ],
      users: [
        { id: OWNER, org_id: ORG, role: 'owner', active: true, email: 'owner@acme.test', full_name: 'Olive Owner', created_at: '2026-01-01' },
        { id: REP, org_id: ORG, role: 'sales_rep', active: true, email: 'rep@acme.test', full_name: 'Rae Rep', created_at: '2026-01-02' },
        { id: id(22), org_id: OTHER, role: 'admin', active: true, email: 'admin@other.test', full_name: 'Otto', created_at: '2026-01-01' },
      ],
      campaigns: [{ id: 'camp', org_id: ORG, name: 'C', total_leads: 3 }],
    },
    {
      idFactory: () => id(next++),
      rpc: {
        portal_take_attempt: (a) => (attempts[String(a.p_key)] = (attempts[String(a.p_key)] ?? 0) + 1) <= (a.p_limit as number),
        lead_routing_next: (a) => { pointerMoves.push(a); return (a.p_user_ids as string[])[0] },
      },
    }
  )
  stampCreatedAt()
})
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })
afterAll(() => { process.env = ENV })

const send = (token: string | null, body: unknown, init: { type?: string; raw?: string } = {}) =>
  webhook(new NextRequest(`https://acme.example/api/webhooks/leads${token ? `?token=${token}` : ''}`, { method: 'POST', headers: { 'content-type': init.type ?? 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: init.raw ?? JSON.stringify(body) }))
const away = () => db.tables.lead_turned_away ?? []
const bells = () => (db.tables.notifications ?? []).filter((n) => n.type === 'lead_door_alert')
const watch = (at = new Date()) => runLeadDoorWatch(db.client as never, { id: ORG, settings: db.tables.orgs[0].settings, timezone: 'America/New_York' }, at)
const sources = (method: 'PATCH' | 'PUT', body: unknown) => (method === 'PATCH' ? PATCH : PUT)(new NextRequest('https://acme.example/api/lead-sources', { method, body: JSON.stringify(body) }))
const act = async (body: unknown) => { const r = await connectPost(new NextRequest('https://acme.example/api/lead-sources/connect', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, body: await r.json() } }
const screen = async () => (await connectGet()).json()
const PAT = { name: 'Pat Lee', phone: '850-555-0199', message: 'Please call' }

describe('written down, for the right company', () => {
  test('a replaced link names its source, and only a hash of it is kept', async () => {
    expect((await sources('PATCH', { id: SITE, regenerate_token: true })).status).toBe(200)
    const res = await send('tok-site', PAT)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Invalid webhook token' })
    expect(away()).toEqual([expect.objectContaining({ org_id: ORG, lead_source_id: SITE, source_name: 'Website form', reason: 'old_link', details: PAT })])
    expect(JSON.stringify(db.tables.lead_source_old_links)).not.toContain('tok-site')
  })
  test('a deleted source still has its name', async () => {
    await DELETE(new NextRequest(`https://acme.example/api/lead-sources?id=${SITE}`, { method: 'DELETE' }))
    await send('tok-site', PAT)
    expect(away()[0]).toMatchObject({ org_id: ORG, source_name: 'Website form', reason: 'old_link' })
  })
  test('no link at all but the company’s own id in the post (how one company’s forms failed for weeks), or the company’s address', async () => {
    expect((await send(null, { org_id: ORG, firstName: 'Ana', lastName: 'Ruiz', phone: '8505550123' })).status).toBe(503)
    expect(away()).toEqual([expect.objectContaining({ org_id: ORG, reason: 'unknown_link', details: { name: 'Ana Ruiz', phone: '8505550123' } })])
    fence = { kind: 'org', orgId: ORG, source: 'host' }
    await send('made-up', { ...PAT, org_id: OTHER }) // the address decides, not the post
    expect(away().map((r) => r.org_id)).toEqual([ORG, ORG])
  })
  test('a link nobody ever had, on no company’s address: nobody is bothered', async () => {
    await send('made-up', PAT)
    await send(null, { ...PAT, org_id: id(99) })
    expect(away()).toEqual([])
  })
  test('a tool that sends form fields instead of JSON', async () => {
    const res = await send('tok-zap', null, { type: 'application/x-www-form-urlencoded', raw: 'your-name=Pat+Lee&your-email=pat%40x.test&secret=abc' })
    expect(res.status).toBe(400)
    expect(away()).toEqual([expect.objectContaining({ reason: 'bad_format', lead_source_id: ZAP, details: { name: 'Pat Lee', email: 'pat@x.test' } })])
  })
  test('bots and posts with nobody to call are not', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', { ...PAT, hp_check: 'spam' })
    await send('tok-site', { name: 'Nobody' })
    await send('tok-site', {})
    expect(away()).toEqual([])
  })
  test('a flood adds at most twenty from one visitor', async () => {
    db.tables.lead_sources[0].is_active = false
    for (let i = 0; i < 30; i++) await send('tok-site', { ...PAT, phone: `85055501${10 + i}` })
    expect(away()).toHaveLength(20)
  })
})

describe('the owner is told once', () => {
  test('bell and email the first hour, nothing the next, whatever still comes', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    expect((await watch()).told).toBe(1)
    expect(bells()).toEqual([expect.objectContaining({ recipient_user_id: OWNER, org_id: ORG, link_url: '/admin/campaigns?tab=website' })])
    expect(sendMail.mock.calls.map((c) => c[0].to)).toEqual(['owner@acme.test'])
    expect(sendMail.mock.calls[0][0].text).toContain('Website form: turning leads away since Dec 30 (1 try)')
    expect(JSON.stringify([bells(), sendMail.mock.calls])).not.toMatch(/Pat Lee|555-0199/)
    await send('tok-site', PAT)
    await Promise.all([watch(), watch()])
    expect([bells().length, sendMail.mock.calls.length]).toEqual([1, 1])
  })
  test('two runs at the same moment tell once', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    await Promise.all([watch(), watch()])
    expect(bells()).toHaveLength(1)
  })
  test('neither the bell nor the email worked: the next hour tries again', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const from = client.from
    client.from = (t) => { const q = from(t); if (t === 'notifications') q.insert = async () => ({ error: { message: 'down' } }); return q }
    sendMail.mockRejectedValueOnce(new Error('smtp'))
    await expect(watch()).rejects.toThrow()
    client.from = from
    expect((await watch()).told).toBe(1)
  })
  test('a source gone quiet is told once per silence', async () => {
    db.tables.lead_sources[0].last_lead_at = ago(9)
    db.tables.leads = Array.from({ length: 30 }, (_, i) => ({ id: `l${i}`, org_id: ORG, lead_source_id: SITE, created_at: ago(9 + i * 2) }))
    expect((await watch()).told).toBe(1)
    expect((await watch()).told).toBe(0)
    expect(bells()[0]).toMatchObject({ title: 'A lead source has gone quiet' })
    expect((await screen()).doors.find((d: { id: string }) => d.id === SITE).status.words).toBe('Quiet. Last lead Dec 21')
  })
  test('old rows and the people in them are gone after 90 days', async () => {
    db.tables.lead_turned_away = [{ id: id(50), org_id: ORG, reason: 'off', created_at: ago(91), details: PAT }, { id: id(51), org_id: OTHER, reason: 'off', created_at: ago(91), details: PAT }]
    await watch()
    expect(away().map((r) => r.id)).toEqual([id(51)]) // each company's own run
  })
})

describe('the screen', () => {
  test('says what is wrong, shows who was turned away, and hands them back as a lead once', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    await send('tok-site', { ...PAT, message: 'Second try' })
    const before = await screen()
    expect(before.doors.find((d: { id: string }) => d.id === SITE).status.words).toBe('Turning leads away since Dec 30 (2 tries)')
    expect(before.people).toEqual([expect.objectContaining({ tries: 2, door: 'Website form', details: expect.objectContaining({ name: 'Pat Lee' }) })])
    const pid = before.people[0].id
    const both = await Promise.all([act({ action: 'add', id: pid }), act({ action: 'add', id: pid })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect(db.tables.leads).toEqual([expect.objectContaining({ org_id: ORG, homeowner_name: 'Pat Lee', lead_source_id: SITE, source: 'Website form' })])
    expect(db.tables.leads[0].notes).toMatch(/Second try[\s\S]*Please call|Please call[\s\S]*Second try/)
    expect((await screen()).people).toEqual([])
    expect(away().every((r) => r.details === null)).toBe(true)
  })
  test('"It’s fixed" ends the warning and keeps the people; Remove deletes what they typed', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    await act({ action: 'fixed' })
    const after = await screen()
    expect([after.hasTrouble, after.people.length]).toEqual([false, 1])
    await act({ action: 'remove', id: after.people[0].id })
    expect(JSON.stringify(away())).not.toContain('Pat')
  })
  test('admins and owners only; another company’s people and sources are not there', async () => {
    db.tables.lead_turned_away = [{ id: id(60), org_id: OTHER, lead_source_id: THEIRS, reason: 'off', created_at: ago(1), told_at: null, cleared_at: null, details: PAT }]
    const seen = JSON.stringify(await screen())
    expect(seen).not.toMatch(/Pat Lee|Their site|tok-/)
    expect((await act({ action: 'add', id: id(60) })).status).toBe(404)
    expect((await act({ action: 'test', id: THEIRS })).status).toBe(404)
    await act({ action: 'remove', id: id(60) })
    await act({ action: 'fixed' })
    expect(away()[0]).toMatchObject({ details: PAT, cleared_at: null })
    for (const role of ['regional_manager', 'sales_rep', 'operations', 'setter']) {
      me = { ...me, role }
      expect([(await connectGet()).status, (await act({ action: 'page', on: true })).status]).toEqual([403, 403])
    }
    me = null
    expect((await connectGet()).status).toBe(401)
  })
  test('before the database update: everything still loads, and it says nothing is counted yet', async () => {
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from
    const gone = { data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } }
    const missing: Record<string, unknown> = { then: (r: (v: unknown) => unknown) => Promise.resolve(gone).then(r), maybeSingle: async () => gone }
    for (const m of ['select', 'insert', 'update', 'delete', 'eq', 'lt', 'is', 'in', 'order', 'range']) missing[m] = () => missing
    client.from = (t) => (t === 'lead_turned_away' || t === 'lead_source_old_links' ? missing : from(t))
    expect((await sources('PATCH', { id: SITE, regenerate_token: true })).status).toBe(200)
    expect((await send('tok-site', PAT)).status).toBe(401)
    expect(await screen()).toMatchObject({ counting: false, people: [], hasTrouble: false })
    expect(await watch()).toEqual({ orgId: ORG, told: 0 })
  })
})

describe('"Send a test"', () => {
  beforeEach(() => { jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok')) })
  test('goes through the intake and leaves nothing: no lead, no count, nobody’s turn, no bell; only the tester is emailed', async () => {
    const before = JSON.stringify([db.tables.lead_sources, db.tables.campaigns])
    const saved: unknown[] = []
    const { status, body } = await act({ action: 'test', id: SITE })
    for (const w of db.writes) if (w.table === 'leads' && w.op === 'insert') saved.push(...w.rows)
    expect(status).toBe(200)
    expect(body.test).toEqual({ saved: true, removed: true, email: 'sent', goesTo: { name: 'Rae Rep', turns: 2 }, addressOpens: true })
    expect(saved).toEqual([expect.objectContaining({ org_id: ORG, lead_source_id: null, campaign_id: null, homeowner_name: 'Test request (removes itself)' })])
    expect(db.tables.leads).toEqual([])
    expect(JSON.stringify([db.tables.lead_sources, db.tables.campaigns])).toBe(before)
    expect([pointerMoves.length, (db.tables.notifications ?? []).length, (db.tables.activities ?? []).length]).toEqual([0, 0, 0])
    expect(sendMail.mock.calls.map((c) => [c[0].to, c[0].subject])).toEqual([['owner@acme.test', 'Test: Website form (inbound lead)']])
  })
  test('off: says so. A test that could not be deleted goes within the hour, and a real lead never does', async () => {
    db.tables.lead_sources[0].is_active = false
    expect(await act({ action: 'test', id: SITE })).toMatchObject({ status: 409 })
    db.tables.leads = [
      { id: 'left', org_id: ORG, homeowner_name: 'Test request (removes itself)', external_lead_id: 'capitol-test:1', lead_source_id: null },
      { id: 'real', org_id: ORG, homeowner_name: 'Pat', external_lead_id: 'capitol-test:2', lead_source_id: null },
      { id: 'other', org_id: OTHER, homeowner_name: 'Test request (removes itself)', external_lead_id: 'capitol-test:3', lead_source_id: null },
    ]
    await watch()
    expect(db.tables.leads.map((l) => l.id)).toEqual(['real', 'other'])
  })
  test('the address does not open: said', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('dns'))
    expect((await act({ action: 'test', id: SITE })).body.test.addressOpens).toBe(false)
  })
})

describe('lead sources', () => {
  test('Disable sends only the switch and keeps the campaign, the person and the field names', async () => {
    await sources('PUT', { id: SITE, is_active: false })
    expect(db.writes.filter((w) => w.table === 'lead_sources').pop()?.rows[0]).toBeDefined()
    const row = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(db.tables.lead_sources[0]).filter(([, v]) => v !== undefined))))
    expect(row.is_active).toBe(false)
    // `undefined` is left out of what is sent, so the database keeps these (the in-memory one shows undefined, never null).
    for (const k of ['default_campaign_id', 'auto_assign_user_id', 'field_mapping']) expect(db.tables.lead_sources[0][k]).not.toBeNull()
  })
  test('the request page’s own link is never shown, takes no posts, and only admins and owners switch it', async () => {
    const list = (await (await sourcesGet()).json()).leadSources
    expect(list.find((s: { id: string }) => s.id === PAGE)).toMatchObject({ webhook_token: null, request_page: true })
    expect((await send('tok-page', PAT)).status).toBe(403)
    me = { ...me, role: 'regional_manager' }
    expect((await sources('PUT', { id: PAGE, is_active: false })).status).toBe(403)
    expect((await sources('PUT', { id: SITE, is_active: false })).status).toBe(200)
  })
})
