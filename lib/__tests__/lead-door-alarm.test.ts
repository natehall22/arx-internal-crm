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
import { deleteOldTurnedAway, runLeadDoorWatch } from '@/lib/lead-doors-db'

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
      unique: { leads: [{ name: 'idx_leads_org_external_lead_id_unique', cols: ['org_id', 'external_lead_id'] }] },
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

const send = (token: string | null, body: unknown, init: { type?: string; raw?: string; origin?: string; ip?: string } = {}) =>
  webhook(new NextRequest(`https://acme.example/api/webhooks/leads${token ? `?token=${token}` : ''}`, { method: 'POST', headers: { 'content-type': init.type ?? 'application/json', 'x-forwarded-for': init.ip ?? '203.0.113.9', ...(init.origin ? { origin: init.origin } : {}) }, body: init.raw ?? JSON.stringify(body) }))
const away = () => db.tables.lead_turned_away ?? []
const bells = () => (db.tables.notifications ?? []).filter((n) => n.type === 'lead_door_alert')
const watch = (at = new Date()) => runLeadDoorWatch(db.client as never, { id: ORG, settings: db.tables.orgs[0].settings, timezone: 'America/New_York' }, at)
const sources = (method: 'PATCH' | 'PUT', body: unknown) => (method === 'PATCH' ? PATCH : PUT)(new NextRequest('https://acme.example/api/lead-sources', { method, body: JSON.stringify(body) }))
const act = async (body: unknown) => { const r = await connectPost(new NextRequest('https://acme.example/api/lead-sources/connect', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, body: await r.json() } }
const screen = async () => (await connectGet(new NextRequest('https://acme.example/api/lead-sources/connect'))).json()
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
    await send('made-up', PAT)
    await send('made-up', { ...PAT, org_id: ORG })
    expect(away().map((r) => r.org_id)).toEqual([ORG, ORG, ORG])
  })
  test('a post that names another company is written down for nobody', async () => {
    await sources('PATCH', { id: ZAP, regenerate_token: true })
    await send('tok-zap', { ...PAT, org_id: OTHER }) // an old link of ours, their id
    fence = { kind: 'org', orgId: ORG, source: 'host' }
    for (const key of ['org_id', 'orgId', 'organization_id']) await send('made-up', { ...PAT, [key]: OTHER })
    await send(null, { ...PAT, org_id: 'their-name' })
    await send(null, { ...PAT, org_id: ORG, organization_id: OTHER })
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', { ...PAT, org_id: OTHER })
    fence = { kind: 'org', orgId: OTHER, source: 'host' }
    await send('tok-zap', PAT) // our old link, posted at their address
    fence = { kind: 'closed', reason: 'unknown_company' }
    await send(null, { ...PAT, org_id: ORG })
    expect(away()).toEqual([])
  })
  test('the old links could not be read: written down for nobody, not guessed from the address', async () => {
    fence = { kind: 'org', orgId: ORG, source: 'host' }
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from
    client.from = (t) => (t === 'lead_source_old_links' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) }) } : from(t))
    expect((await send('tok-gone', PAT)).status).toBe(401)
    expect(away()).toEqual([])
  })
  test('a sender trying again with the same id, or a failure after the lead is saved, is not "could not be saved"', async () => {
    expect((await send('tok-site', { ...PAT, id: 'ext-1' })).status).toBe(200)
    const again = await send('tok-site', { ...PAT, id: 'ext-1' })
    expect([again.status, await again.json()]).toEqual([500, { error: 'Failed to create lead' }])
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from
    client.from = (t) => { if (t === 'notifications') throw new Error('down'); return from(t) }
    const after = await send('tok-site', { ...PAT, id: 'ext-2' })
    expect([after.status, await after.json()]).toEqual([500, { error: 'Failed to process lead' }])
    expect([db.tables.leads.length, away().length]).toEqual([2, 0])
  })
  test('a website that sends one id for everyone: the next person is kept and the owner told; a true retry stays silent', async () => {
    const form = (who: Record<string, unknown>) => send('tok-site', { id: 'contact-form', ...who })
    expect((await form({ name: 'Pat', phone: '850-555-0199', email: 'pat@x.test' })).status).toBe(200)
    db.tables.leads[0].phone = '(850) 555-0000' // the office corrected it since
    db.tables.leads[0].email = null
    await form({ name: 'Pat', phone: '+1 (850) 555-0199' }) // same phone, as first sent
    await form({ name: 'Pat', phone: '8505550000', email: 'new@x.test' }) // same phone, as it is now
    await form({ name: 'Pat', email: 'PAT@x.test', phone: '8505550777' }) // same email
    await form({ name: 'Nobody to compare' })
    expect(away()).toEqual([])
    const other = await form({ name: 'Ana', phone: '8505550222', email: 'ana@x.test' })
    expect([other.status, await other.json()]).toEqual([500, { error: 'Failed to create lead' }])
    expect(away()).toEqual([expect.objectContaining({ org_id: ORG, lead_source_id: SITE, reason: 'same_id', details: expect.objectContaining({ name: 'Ana', phone: '8505550222' }) })])
    expect((await watch()).told).toBe(1)
    expect(bells()[0].body).toContain('Your website sends the same id for everyone, so only the first person gets through.')
    expect((await act({ action: 'add', id: (await screen()).people[0].id })).status).toBe(200)
    expect(db.tables.leads.map((l) => l.homeowner_name)).toEqual(['Pat', 'Ana'])
  })
  test('the same id on a lead of ANOTHER company says nothing here, and a lead that can’t be read records nothing', async () => {
    db.tables.leads = [{ id: 'theirs', org_id: OTHER, external_lead_id: 'contact-form', phone: '1' }]
    expect((await send('tok-site', { id: 'contact-form', ...PAT })).status).toBe(200)
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const from = client.from
    client.from = (t) => { const q = from(t); if (t === 'leads') q.maybeSingle = async () => ({ data: null, error: { message: 'timeout' } }); return q }
    await send('tok-site', { id: 'contact-form', name: 'Ana', phone: '8505550222' })
    expect(away()).toEqual([])
  })
  test('a stranger with the company’s id fills only a small part of the list, and a real website still gets in and is told', async () => {
    for (let i = 0; i < 40; i++) await send(null, { ...PAT, org_id: ORG, phone: `85055501${10 + i}` }, { ip: `198.51.100.${i}` })
    expect(away().filter((r) => r.reason !== 'not_kept')).toHaveLength(22) // the two the alarm needs, and the day's 20
    await watch()
    for (const n of [1, 2]) await send(null, { ...PAT, org_id: ORG, phone: `850555020${n}` }, { origin: 'https://www.acme.example', ip: `192.0.2.${n}` })
    expect((await watch(new Date(NOW.getTime() + 3_600_000))).told).toBe(1)
    expect(bells().pop()!.body).toContain('www.acme.example: turning leads away')
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', { name: 'Real Person', phone: '8505550300' }, { ip: '192.0.2.9' })
    expect((await screen()).people[0].details.name).toBe('Real Person')
  })
const full = (n: number, extra: (i: number) => Record<string, unknown> = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({ id: `x${String(i).padStart(4, '0')}`, org_id: ORG, lead_source_id: null, source_name: null, reason: 'unknown_link', sent_from: 'junk.test', created_at: new Date(NOW.getTime() - 86_400_000 + i * 1000).toISOString(), told_at: ago(0), fixed_at: null, handled_at: null, details: { name: 'Junk', phone: '8505559999' }, ...extra(i) }))
  const junkIds = () => away().filter((r) => String(r.id).startsWith('x')).map((r) => r.id)
  const real = (n: number) => send(null, { org_id: ORG, name: `Real ${n}`, phone: `850555030${n}` }, { origin: 'https://www.acme.example', ip: `192.0.2.${n}` })
  const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000)

  test('junk fills the list, then a real website breaks: it is written, and the owner is told within the hour', async () => {
    db.tables.orgs[0].settings = { ...(db.tables.orgs[0].settings as object), brand: { website: 'acme.example' } }
    // Four made-up websites were told already: the three new ones a week are used up.
    db.tables.lead_turned_away = full(300, (i) => ({ sent_from: `junk${i % 4}.test` }))
    for (const n of [1, 2]) await real(n)
    expect(away()).toHaveLength(300 + 1) // and the mark that junk was left out
    expect(junkIds()).toHaveLength(298)
    expect(junkIds()).not.toContain('x0000') // the oldest went
    expect((await watch(later(1))).told).toBe(1)
    expect(bells()[0].body).toContain('www.acme.example: turning leads away')
    expect((await screen()).notEveryone).toMatch(/not everyone/)
  })
  test('junk fills the list, then a source breaks: told within the hour, with today’s limits used up too', async () => {
    db.tables.lead_turned_away = full(2000, (i) => ({ sent_from: `junk${i % 9}.test` }))
    db.tables.lead_sources[0].is_active = false
    for (const k of [`leadaway:${ORG}:${SITE}:off`]) attempts[k] = 1000
    await send('tok-site', PAT)
    expect(away().filter((r) => r.reason === 'off')).toHaveLength(1)
    expect((await watch(later(1))).told).toBe(1)
  })
  test('two at once into a full list: two in, two out', async () => {
    db.tables.lead_turned_away = full(300)
    await Promise.all([real(1), real(2)])
    expect([away().filter((r) => r.sent_from === 'www.acme.example').length, junkIds().length]).toEqual([2, 298])
    db.tables.lead_turned_away = full(299)
    await Promise.all([real(3), real(4)])
    expect(junkIds()).toHaveLength(298) // one place was free
  })
  test('full of real people nobody has handled: none of them goes; the new one is refused and the screen says so', async () => {
    db.tables.lead_sources[0].is_active = false
    db.tables.lead_turned_away = full(2000, (i) => ({ lead_source_id: SITE, source_name: 'Website form', reason: 'off', sent_from: null, details: { name: `P${i}`, phone: String(8505550000 + i) } }))
    await send('tok-site', PAT)
    expect(junkIds()).toHaveLength(2000)
    expect(away().filter((r) => r.reason === 'off')).toHaveLength(2000)
    expect((await screen()).notEveryone).toMatch(/not everyone/)
    // One of them is handled: that row makes the room.
    db.tables.lead_turned_away.find((r) => r.id === 'x0700')!.handled_at = ago(0)
    await send('tok-site', PAT)
    expect(junkIds()).not.toContain('x0700')
    expect(away().filter((r) => r.reason === 'off')).toHaveLength(2000)
    // A new kind of refusal is stored even now.
    await sources('PATCH', { id: ZAP, regenerate_token: true })
    await send('tok-zap', PAT)
    expect(away().filter((r) => r.reason === 'old_link')).toHaveLength(1)
  }, 20_000)
  test('only rows the alarm counts are counted: old ones, and ones from before the last lead, do not use up the place', async () => {
    const row = (n: number, reason: string, days: number, extra = {}) => ({ id: id(700 + n), org_id: ORG, lead_source_id: SITE, source_name: 'Website form', reason, sent_from: null, created_at: ago(days), told_at: ago(days), fixed_at: null, handled_at: null, details: PAT, ...extra })
    db.tables.lead_turned_away = [row(1, 'off', 40), row(2, 'daily_cap', 5)]
    db.tables.leads = [{ id: 'l1', org_id: ORG, lead_source_id: SITE, channel: 'inbound', external_lead_id: null, created_at: ago(4) }]
    for (const r of ['off', 'daily_cap']) attempts[`leadaway:${ORG}:${SITE}:${r}`] = 1000
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    expect(away().filter((r) => r.reason === 'off')).toHaveLength(2)
    await send('tok-site', PAT) // one is there now: today's limit holds again
    expect(away().filter((r) => r.reason === 'off')).toHaveLength(2)
    Object.assign(db.tables.lead_sources[0], { is_active: true, public_form: true, form_daily_cap: 1 })
    attempts[`leadform-day:${SITE}`] = 1
    for (const ip of ['192.0.2.1', '192.0.2.2']) await send('tok-site', { ...PAT, hp_check: '' }, { ip })
    expect(away().filter((r) => r.reason === 'daily_cap')).toHaveLength(2)
  })
  test('strangers use up the 60 a day: the company’s own website still gets in, another one does not', async () => {
    db.tables.orgs[0].settings = { ...(db.tables.orgs[0].settings as object), brand: { website: 'https://acme.example/home' } }
    for (const n of [1, 2]) await real(n)
    for (const n of [1, 2]) await send(null, { ...PAT, org_id: ORG }, { origin: 'https://other.test', ip: `198.51.100.${n}` })
    attempts[`leadaway:${ORG}:unknown-all`] = 60
    await real(3)
    await send(null, { ...PAT, org_id: ORG }, { origin: 'https://other.test', ip: '198.51.100.3' })
    const from = (site: string) => away().filter((r) => r.sent_from === site).length
    expect([from('www.acme.example'), from('other.test')]).toEqual([3, 2])
  })
  test('after "It’s fixed" the next refusal is written although today’s limit is used up', async () => {
    db.tables.lead_sources[0].is_active = false
    for (let i = 0; i < 21; i++) await send('tok-site', { ...PAT, phone: `85055501${10 + i}` })
    expect(away().filter((r) => r.reason === 'off')).toHaveLength(20)
    await watch()
    await act({ action: 'fixed' })
    await send('tok-site', PAT)
    expect((await watch(later(1))).told).toBe(1)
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
    expect(away().filter((r) => r.reason !== 'not_kept')).toHaveLength(20)
    expect((await screen()).notEveryone).toMatch(/not everyone/)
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
  test('the bell did not save: no email, nothing marked, and the next hour tries again', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const from = client.from
    client.from = (t) => { const q = from(t); if (t === 'notifications') q.insert = async () => ({ error: { message: 'down' } }); return q }
    await expect(watch()).rejects.toThrow()
    expect([sendMail.mock.calls.length, away()[0].told_at ?? null]).toEqual([0, null])
    client.from = from
    expect((await watch(new Date(NOW.getTime() + 3_600_000))).told).toBe(1)
  })
  test('cut off between the bell and the mark: the next hour marks it and says nothing twice', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    await watch()
    away()[0].told_at = null
    expect((await watch(new Date(NOW.getTime() + 3_600_000))).told).toBe(0)
    expect([bells().length, away()[0].told_at]).toEqual([1, new Date(NOW.getTime() + 3_600_000).toISOString()])
  })
  test('it goes on for a week: one reminder, worded as one', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    await watch()
    for (let day = 1; day <= 8; day++) {
      jest.setSystemTime(new Date(NOW.getTime() + day * 86_400_000))
      attempts = {}
      await send('tok-site', PAT)
      await watch()
    }
    expect(bells().map((b) => b.title)).toEqual(['Your website leads are being turned away', 'Reminder: your website leads are still being turned away'])
    expect(sendMail.mock.calls.pop()![0].text).toContain('still turning leads away since Dec 30')
  })
  test('REVIEW fixed, then it happens again an hour later', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT); await watch()
    await act({ action: 'fixed' })
    await send('tok-site', { ...PAT, phone: '8505550111' })
    expect((await watch(new Date(Date.now() + 3600000))).told).toBe(1)
  })
  test('"It’s fixed" covers what was on the screen, not what came in since', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT)
    const seenAt = (await screen()).asOf
    jest.setSystemTime(new Date(NOW.getTime() + 60_000))
    await send('tok-site', { ...PAT, phone: '8505550111' })
    await act({ action: 'fixed', seenAt })
    expect((await screen()).hasTrouble).toBe(true)
  })
  test('a source gone quiet is told once per silence', async () => {
    db.tables.lead_sources[0].last_lead_at = null // the stored counter is not what counts
    db.tables.leads = Array.from({ length: 30 }, (_, i) => ({ id: `l${i}`, org_id: ORG, lead_source_id: SITE, channel: 'inbound', created_at: ago(9 + i * 2) }))
    expect((await watch()).told).toBe(1)
    expect((await watch(new Date(NOW.getTime() + 3_600_000))).told).toBe(0)
    expect(bells()[0]).toMatchObject({ title: 'A lead source has gone quiet' })
    expect((await screen()).doors.find((d: { id: string }) => d.id === SITE).status.words).toBe('Quiet. Last lead Dec 21')
  })
  test('a source whose webhook is off is never "quiet"; few leads are said, and a lead typed in by hand proves nothing', async () => {
    db.tables.lead_sources[0].webhook_enabled = false
    db.tables.leads = [
      ...Array.from({ length: 30 }, (_, i) => ({ id: `l${i}`, org_id: ORG, lead_source_id: SITE, channel: 'inbound', created_at: ago(9 + i * 2) })),
      { id: 'z1', org_id: ORG, lead_source_id: ZAP, channel: 'inbound', created_at: ago(3) },
      { id: 'z2', org_id: ORG, lead_source_id: ZAP, channel: null, created_at: ago(1) },
      { id: 'z3', org_id: ORG, lead_source_id: ZAP, channel: 'inbound', external_lead_id: 'turned-away:1', created_at: ago(0) },
    ]
    expect((await watch()).told).toBe(0)
    const doors = (await screen()).doors as Array<{ id: string; status: { words: string; note?: string } }>
    expect(doors.find((d) => d.id === ZAP)!.status).toMatchObject({ words: 'Working. Last lead Dec 27', note: expect.stringContaining('Too few leads') })
  })
test('old rows and the people in them are gone after 90 days, in every company', async () => {
    db.tables.lead_turned_away = [{ id: id(50), org_id: ORG, reason: 'off', created_at: ago(91), details: PAT }, { id: id(51), org_id: OTHER, reason: 'off', created_at: ago(91), details: PAT }, { id: id(52), org_id: OTHER, reason: 'off', created_at: ago(89), details: PAT }]
    db.tables.users = [] // nobody left to sign in anywhere
    await deleteOldTurnedAway(db.client as never, NOW)
    expect(away().map((r) => r.id)).toEqual([id(52)])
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
  test('REVIEW add one person ends the alarm for the others', async () => {
    db.tables.lead_sources[0].is_active = false
    await send('tok-site', PAT); await send('tok-site', { name: 'Q', phone: '8505550111' })
    jest.setSystemTime(new Date(NOW.getTime() + 60000))
    const p = (await screen()).people
    await act({ action: 'add', id: p[0].id })
    const s = await screen()
    expect([s.hasTrouble, s.people.length]).toEqual([true, 1])
    expect(db.tables.lead_sources[0]).toMatchObject({ last_lead_at: null, total_leads_received: 7 })
  })
  test('nothing sent, null or a list: a clean 400', async () => {
    for (const body of [null, [], 'x', 5]) expect((await act(body)).status).toBe(400)
  })
  test('more people than fit: the next page shows them', async () => {
    db.tables.lead_turned_away = Array.from({ length: 70 }, (_, i) => ({ id: id(500 + i), org_id: ORG, lead_source_id: SITE, reason: 'off', created_at: ago(1), told_at: null, fixed_at: null, details: { name: `P${i}`, phone: `85055501${10 + i}` } }))
    const one = await screen()
    expect([one.people.length, one.morePeople]).toEqual([50, 20])
    const two = await (await connectGet(new NextRequest('https://acme.example/x?people=100'))).json()
    expect([two.people.length, two.morePeople]).toEqual([70, 0])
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
    db.tables.lead_turned_away = [{ id: id(60), org_id: OTHER, lead_source_id: THEIRS, reason: 'off', created_at: ago(1), told_at: null, fixed_at: null, details: PAT }]
    const seen = JSON.stringify(await screen())
    expect(seen).not.toMatch(/Pat Lee|Their site|tok-/)
    expect((await act({ action: 'add', id: id(60) })).status).toBe(404)
    expect((await act({ action: 'test', id: THEIRS })).status).toBe(404)
    await act({ action: 'remove', id: id(60) })
    await act({ action: 'fixed' })
    expect(away()[0]).toMatchObject({ details: PAT, fixed_at: null })
    for (const role of ['regional_manager', 'sales_rep', 'operations', 'setter']) {
      me = { ...me, role }
      expect([(await connectGet(new NextRequest('https://acme.example/x'))).status, (await act({ action: 'page', on: true })).status]).toEqual([403, 403])
    }
    me = null
    expect((await connectGet(new NextRequest('https://acme.example/x'))).status).toBe(401)
  })
  test('before the database update: everything still loads, and it says nothing is counted yet', async () => {
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from
    const gone = { data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } }
    const missing: Record<string, unknown> = { then: (r: (v: unknown) => unknown) => Promise.resolve(gone).then(r), maybeSingle: async () => gone }
    for (const m of ['select', 'insert', 'update', 'delete', 'eq', 'lt', 'is', 'in', 'not', 'order', 'range']) missing[m] = () => missing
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
  test('both tabs say the same last lead and count, from the leads: the stored counter can say 0 and it is not 0', async () => {
    db.tables.lead_sources[1].total_leads_received = 0
    db.tables.leads = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, org_id: ORG, lead_source_id: ZAP, channel: 'inbound', created_at: ago(2 + i) })),
      { id: 'h', org_id: ORG, lead_source_id: ZAP, channel: 'inbound', external_lead_id: 'turned-away:9', created_at: ago(0) },
      { id: 'o', org_id: OTHER, lead_source_id: ZAP, channel: 'inbound', created_at: ago(0) },
    ]
    const find = <T extends { id: string }>(list: T[], x: string) => list.find((s) => s.id === x)!
    const list = (await (await sourcesGet()).json()).leadSources as Array<{ id: string; leads_count: number; last_lead_day: string | null }>
    expect(find(list, ZAP)).toMatchObject({ leads_count: 12, last_lead_day: 'Dec 28' })
    expect(find((await screen()).doors as Array<{ id: string; status: { words: string } }>, ZAP).status.words).toBe('Working. Last lead Dec 28')
    expect(find(list, SITE)).toMatchObject({ leads_count: 0, last_lead_day: null })
    expect(db.tables.lead_sources[1].total_leads_received).toBe(0)
  })
  test('more leads than one answer holds are still all counted; a failed count is not 0', async () => {
    db.tables.leads = [...Array.from({ length: 1005 }, (_, i) => ({ id: `e${i}`, org_id: ORG, lead_source_id: ZAP, channel: 'inbound', created_at: ago(2) })), { id: 'h', org_id: ORG, lead_source_id: ZAP, channel: 'inbound', external_lead_id: 'turned-away:9', created_at: ago(1) }]
    const count = async () => ((await (await sourcesGet()).json()).leadSources as Array<{ id: string; leads_count: number | null }>).find((s) => s.id === ZAP)!.leads_count
    expect(await count()).toBe(1005)
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from
    client.from = (t) => { if (t === 'leads') throw new Error('down'); return from(t) }
    expect(await count()).toBeNull()
  })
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
    expect((await DELETE(new NextRequest(`https://acme.example/api/lead-sources?id=${PAGE}`, { method: 'DELETE' }))).status).toBe(403)
    expect(db.tables.lead_sources.some((x) => x.id === PAGE)).toBe(true)
    expect((await sources('PUT', { id: SITE, is_active: false })).status).toBe(200)
  })
})
