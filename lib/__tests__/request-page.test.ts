/** @jest-environment node */
/** https://<company>/request: company from the address only, off until turned on, one lead per request, nothing of ours in the page. */
import { NextRequest } from 'next/server'

import { __resetCompanyHostCacheForTests } from '@/lib/company-host'
import { __resetCompanyLinksCacheForTests } from '@/lib/company-links'
import { isPublicPath } from '@/lib/public-paths'
import { resetPublicEstimateRateLimitForTests } from '@/lib/public-estimate-rate-limit'
import { cleanFrom, renderRequestPage, websiteButtonHtml } from '@/lib/request-page'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const sendMail = jest.fn(async (_m: { to: string; subject: string; text: string }) => ({}))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail }) } }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: () => 'crm@example.com' }))
let host = ''
jest.mock('next/headers', () => ({ headers: () => new Headers({ host }), cookies: () => ({ getAll: () => [], get: () => undefined }) }))
let db: ReturnType<typeof createFakeDb>
let failLeads = false
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    return { ...client, from: (t: string) => {
      const q = client.from(t)
      if (failLeads && t === 'leads') q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) })
      return q
    } }
  },
}))

import { GET, POST } from '@/app/request/route'
import { setRequestPage } from '@/lib/request-page-server'

const LAWN = '11111111-1111-4111-8111-111111111111'
const BUILDER = '22222222-2222-4222-8222-222222222222'
const TOKEN = 'secret-token-of-the-page-source'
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

/** On the live table (migration 202607220002): one lead per company and external id. */
const LEAD_ID_INDEX = { name: 'idx_leads_org_external_lead_id_unique', cols: ['org_id', 'external_lead_id'] }
let attempts: Record<string, number> = {}
const takeAttempt = (a: Record<string, unknown>) => (attempts[String(a.p_key)] = (attempts[String(a.p_key)] ?? 0) + 1) <= (a.p_limit as number)
const pageSource = (org: string, id: string, extra: Record<string, unknown> = {}) => ({ id, org_id: org, name: 'Request page', source_type: 'website', webhook_token: `${TOKEN}-${id}`, webhook_enabled: false, public_form: true, form_daily_cap: 50, is_active: true, service_options: ['Weekly mowing', 'Mulch & beds'], ...extra })

beforeEach(() => {
  process.env = { ...ENV, APP_BASE_DOMAIN: 'crm.test', NEXT_PUBLIC_APP_URL: 'https://crm.test', NEXT_PUBLIC_SUPABASE_URL: 'http://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
  delete process.env.DEPLOYMENT_ORG_ID
  host = 'green.crm.test'
  failLeads = false
  attempts = {}
  sendMail.mockClear()
  __resetCompanyHostCacheForTests()
  __resetCompanyLinksCacheForTests()
  resetPublicEstimateRateLimitForTests()
  for (const k of ['log', 'error', 'warn'] as const) jest.spyOn(console, k).mockImplementation(() => undefined)
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
    const sub = JSON.parse(String((init as RequestInit).body)).p_subdomain
    return new Response(JSON.stringify(sub === 'green' ? LAWN : sub === 'oak' ? BUILDER : null))
  })
  db = createFakeDb(
    {
      orgs: [
        { id: LAWN, name: 'Green Acres <Lawn>', phone: '(850) 555-0100', email: 'o@green.test', address: null, original_brand: false, subdomain: 'green', settings: { requestPage: { sourceId: 'src-lawn' }, look: { customerButton: '#2f6b3c' } } },
        { id: BUILDER, name: 'Oak Homes', phone: null, email: null, address: null, original_brand: false, subdomain: 'oak', settings: {} },
      ],
      lead_sources: [pageSource(LAWN, 'src-lawn')],
      users: [
        { id: 'lawn-admin', org_id: LAWN, role: 'admin', active: true, email: 'admin@green.test', created_at: '2026-01-01' },
        { id: 'oak-admin', org_id: BUILDER, role: 'admin', active: true, email: 'admin@oak.test', created_at: '2026-01-01' },
      ],
    },
    { rpc: { portal_take_attempt: takeAttempt }, unique: { lead_sources: [['org_id', 'name']], leads: [LEAD_ID_INDEX] } }
  )
  stampCreatedAt()
})
afterEach(() => jest.restoreAllMocks())
afterAll(() => { process.env = ENV })

const get = (query = '') => GET(new NextRequest(`https://${host}/request${query}`))
const post = (values: Record<string, string>, ip = '203.0.113.5') =>
  POST(new NextRequest(`https://${host}/request`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip }, body: new URLSearchParams({ hp_check: '', ...values }).toString() }))
const leads = () => db.tables.leads ?? []
const away = () => db.tables.lead_turned_away ?? []

describe('the page', () => {
  test('the company’s own name, phone, color and services; no script, no token, no ids, nothing of ours', async () => {
    const res = await get('?from=google')
    const html = await res.text()
    expect(res.status).toBe(200)
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(html).toContain('Green Acres &lt;Lawn&gt;')
    expect(html).toContain('href="tel:')
    expect(html).toContain('background:#2f6b3c')
    expect(html).toContain('<option>Mulch &amp; beds</option>')
    expect(html).toContain('name="from" value="google"')
    expect(html).toContain('noindex')
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toContain(TOKEN)
    expect(html).not.toContain(LAWN)
    expect(html).not.toContain('src-lawn')
    expect(html).not.toMatch(/\bARX\b|Capitol|roof|inspection|shingle/i)
    expect(html).not.toMatch(/agree|consent|text message/i)
  })
  test('a page that is off, or was never on, says so with the phone; an address that is no company names nobody', async () => {
    db.tables.lead_sources[0].is_active = false
    const off = await get()
    expect(off.status).toBe(404)
    expect(await off.text()).toMatch(/isn’t available[\s\S]*Call \(850\) 555-0100/)
    host = 'oak.crm.test'
    const never = await (await get()).text()
    expect(never).toContain('isn’t available')
    expect(never).not.toContain('<form')
    for (const h of ['nobody.crm.test', 'crm.test', 'localhost:3000']) {
      host = h
      const none = await get()
      expect(none.status).toBe(404)
      expect(await none.text()).not.toMatch(/Green Acres|Oak Homes/)
    }
  })
  test('a company nobody can sign in to takes no requests', async () => {
    db.tables.users[0].active = false
    expect((await get()).status).toBe(404)
  })
  test('company lookup down: try again, not "no such page"', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 500 }))
    expect((await get()).status).toBe(503)
  })
  test('open to signed-out people, and only this page', () => {
    expect([isPublicPath('/request'), isPublicPath('/request/x'), isPublicPath('/requests')]).toEqual([true, false, false])
  })
  test('links the company’s own privacy page, and only when it gave one', async () => {
    expect(await (await get()).text()).not.toMatch(/privacy/i)
    db.tables.org_sms = [{ org_id: LAWN, registration: { privacyUrl: 'https://green.test/privacy?a="b', ein: '12-3456789' } }]
    const html = await (await get()).text()
    expect(html).toContain('href="https://green.test/privacy?a=%22b"')
    expect(html).not.toContain('12-3456789')
    db.tables.org_sms[0].registration = { privacyUrl: 'javascript:alert(1)' }
    expect(await (await get()).text()).not.toMatch(/privacy|javascript/i)
  })
  test('what someone typed cannot break out of the page or the button code', () => {
    const evil = '"><script>x</script>\''
    const html = renderRequestPage({ name: evil, phone: evil, hasLogo: false, logoVersion: null, color: '"red', services: [evil] }, { kind: 'form', values: { name: evil, message: evil, from: evil, service_requested: evil }, problem: { text: evil } })
    expect(html).not.toMatch(/<script/i)
    expect(websiteButtonHtml(`https://x.test/"${evil}`, '#fff')).not.toMatch(/<script|color:#fff"/i)
  })
})

describe('a request', () => {
  test('makes one lead for THIS company, routed and told the usual way, and says which link brought them', async () => {
    const res = await post({ name: 'Pat Lee', phone: '850-555-0199', service_requested: 'weekly mowing', message: 'Front yard', from: 'Google', org_id: BUILDER, source: 'x' })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/request?sent=1')
    expect(leads()).toEqual([expect.objectContaining({ org_id: LAWN, homeowner_name: 'Pat Lee', lead_source_id: 'src-lawn', source: 'Request page', service_requested: 'Weekly mowing', utm_source: 'google', channel: 'inbound', owner_user_id: 'lawn-admin' })])
    expect(leads()[0].notes).toContain('Came from: Google')
    expect(db.tables.notifications).toEqual([expect.objectContaining({ recipient_user_id: 'lawn-admin', type: 'new_lead' })])
    expect(sendMail.mock.calls.map((c) => c[0].to)).toEqual(['admin@green.test'])
    expect(await (await get('?sent=1')).text()).toContain('Thanks. We got your request.')
  })
  test('something missing: the page again with what was typed, nothing saved or counted against the company', async () => {
    const res = await post({ name: 'Pat "P" Lee', message: 'Hello' })
    expect(res.status).toBe(400)
    const html = await res.text()
    expect(html).toContain('phone number or an email')
    expect(html).toContain('value="Pat &quot;P&quot; Lee"')
    expect(html).toContain('>Hello</textarea>')
    expect((await post({ name: 'Pat', phone: '12' })).status).toBe(400)
    expect((await post({ name: 'Pat', email: 'nope' })).status).toBe(400)
    expect([leads().length, away().length]).toEqual([0, 0])
  })
  test('a bot that fills the hidden field sees thanks; nothing is written', async () => {
    expect((await post({ name: 'Bot', phone: '8505550199', hp_check: 'x' })).status).toBe(303)
    expect([leads().length, away().length, sendMail.mock.calls.length]).toEqual([0, 0, 0])
  })
  test('the same request twice is one lead; a different one from the same person is another', async () => {
    const one = { name: 'Pat', phone: '8505550199', message: 'Mow' }
    await Promise.all([post(one), post(one)])
    await post(one)
    expect(leads()).toHaveLength(1)
    await post({ ...one, message: 'And the hedge' })
    expect(leads()).toHaveLength(2)
  })
  test('REVIEW same words again two days later', async () => {
    const one = { name: 'Pat', phone: '8505550199' }
    expect((await post(one)).status).toBe(303)
    db.tables.leads[0].created_at = new Date(Date.now() - 2 * 86_400_000).toISOString()
    attempts = {}
    const r = await post(one)
    expect([r.status, leads().length, away().map((x) => x.reason)]).toEqual([303, 2, []])
  }, 15_000)
  test('the id carries the day; two taps around midnight, or with the counter lost, are still one lead', async () => {
    const one = { name: 'Pat', phone: '8505550199' }
    const midnight = Date.parse('2027-01-05T00:00:00Z')
    const clock = jest.spyOn(Date, 'now').mockReturnValue(midnight - 1000)
    await post(one)
    leads()[0].created_at = new Date(midnight - 1000).toISOString()
    clock.mockReturnValue(midnight + 1000)
    expect((await post(one)).status).toBe(303)
    expect(leads()).toHaveLength(1)
    clock.mockReturnValue(midnight - 500)
    attempts = {} // the shared counter is gone: the database's own rule still holds
    expect((await post(one)).status).toBe(303)
    expect([leads().length, away().length]).toEqual([1, 0])
    clock.mockReturnValue(midnight + 200 * 86_400_000)
    attempts = {}
    await post(one)
    expect(new Set(leads().map((l) => l.external_lead_id)).size).toBe(2)
  }, 15_000)
  test('the lead saved and something after it failed: sent, not "could not be saved"', async () => {
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const from = client.from
    client.from = (t) => { if (t === 'notifications') throw new Error('down'); return from(t) }
    expect((await post({ name: 'Pat', phone: '8505550199' })).status).toBe(303)
    expect([leads().length, away().length]).toEqual([1, 0])
  })
  test('a first try that failed never counts as sent', async () => {
    const one = { name: 'Pat', phone: '8505550199' }
    failLeads = true
    expect((await post(one)).status).toBe(303) // kept for the owner
    expect(away()).toEqual([expect.objectContaining({ org_id: LAWN, reason: 'save_failed', details: expect.objectContaining({ name: 'Pat', phone: '8505550199' }) })])
    failLeads = false
    expect((await post(one)).status).toBe(303)
    expect(leads()).toHaveLength(1)
  }, 10_000)
  test('nothing could be kept: the person is told, with the phone', async () => {
    failLeads = true
    const from = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from
    ;(db.client as unknown as { from: unknown }).from = (t: string) => (t === 'lead_turned_away' ? { insert: async () => ({ error: { code: 'PGRST205', message: 'no table' } }) } : from(t))
    const res = await post({ name: 'Pat', phone: '8505550199' })
    expect(res.status).toBe(500)
    expect(await res.text()).toMatch(/was not sent[\s\S]*\(850\) 555-0100/)
  })
  test('six in ten minutes from one place: refused with the phone, and listed; the day’s limit keeps the person', async () => {
    for (let i = 0; i < 5; i++) expect((await post({ name: `P${i}`, phone: `850555010${i}` })).status).toBe(303)
    const sixth = await post({ name: 'Six', phone: '8505550106' })
    expect(sixth.status).toBe(429)
    expect(await sixth.text()).toContain('Please call (850) 555-0100')
    db.tables.lead_sources[0].form_daily_cap = 5
    expect((await post({ name: 'Seven', phone: '8505550107' }, '198.51.100.7')).status).toBe(303)
    expect(leads()).toHaveLength(5)
    expect(away().map((r) => r.reason)).toEqual(['visitor_limit', 'daily_cap'])
  })
  test('a flood: ten emails in the hour, one that says there are many, then none', async () => {
    for (let i = 0; i < 14; i++) await post({ name: `P${i}`, phone: `85055502${10 + i}` }, `198.51.100.${i}`)
    expect(leads()).toHaveLength(14)
    expect(sendMail).toHaveBeenCalledTimes(11)
    expect(sendMail.mock.calls[10][0].subject).toContain('many new requests')
  })
  test('turned off while the form was open: the person is told to call and kept for the owner', async () => {
    db.tables.lead_sources[0].is_active = false
    expect((await post({ name: 'Pat', phone: '8505550199' })).status).toBe(404)
    expect(leads()).toHaveLength(0)
    expect(away()).toEqual([expect.objectContaining({ reason: 'off', lead_source_id: 'src-lawn' })])
  })
  test('too long, or not a form at all', async () => {
    expect((await POST(new NextRequest(`https://${host}/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).status).toBe(400)
    await post({ name: 'x'.repeat(400), phone: '8505550199', message: 'y'.repeat(5000) })
    expect([String(leads()[0].homeowner_name).length, String((leads()[0].raw_payload as { message: string }).message).length]).toEqual([120, 2000])
  })
})

describe('turning it on', () => {
  test('makes one source that takes no webhook posts; two taps at once still make one; off and on keep it', async () => {
    host = 'oak.crm.test'
    const admin = db.client as never
    const both = await Promise.all([setRequestPage(admin, BUILDER, true, 'oak-admin'), setRequestPage(admin, BUILDER, true, 'oak-admin')])
    expect(both).toEqual([{ error: null }, { error: null }])
    const mine = () => db.tables.lead_sources.filter((s) => s.org_id === BUILDER)
    expect(mine()).toEqual([expect.objectContaining({ name: 'Request page', webhook_enabled: false, public_form: true, is_active: true, form_daily_cap: 50 })])
  })
  test('the company already has its own source by that name: left alone', async () => {
    db.tables.lead_sources.push({ id: 'theirs', org_id: BUILDER, name: 'Request page', webhook_enabled: true, public_form: false, is_active: true })
    expect(await setRequestPage(db.client as never, BUILDER, true, 'oak-admin')).toEqual({ error: null })
    expect(db.tables.lead_sources.find((s) => s.id === 'theirs')).toMatchObject({ webhook_enabled: true, public_form: false })
    expect(db.tables.lead_sources.filter((s) => s.org_id === BUILDER).map((s) => s.name)).toEqual(['Request page', 'Request page (2)'])
  })
})

test('where people came from: short plain words only', () => {
  expect([' Google ', 'yard sign', 'a'.repeat(31), '<b>', '=cmd()', '', null, 'x_y'].map(cleanFrom)).toEqual(['google', 'yard-sign', null, null, null, null, null, 'x-y'])
})
