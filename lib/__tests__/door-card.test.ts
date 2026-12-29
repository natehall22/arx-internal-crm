/** @jest-environment node */
/**
 * "Save a card at the door": the rep's step (app/api/canvass/door-card), the customer's save-card page, and the whole money path from
 * Done to Stripe, over an in-memory database with the REAL sale, card, charge and permission code. Stubbed: sign-in, the company's
 * address, the invoice email and Stripe's own answers (the shapes of API version 2024-06-20, over `fetch`).
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ORG, OTHER, REP, REP2, CUSTOMER, SALE, PLAN, VISIT, APPROVAL, DEAL, OTHER_SALE, SUB, TEMPLATE] = Array.from({ length: 13 }, (_, i) => id(i + 1))
const TOKEN = 'q'.repeat(43)
const OTHER_TOKEN = 'z'.repeat(43)
const ACCT = 'acct_ACME123'

type Row = Record<string, unknown>
let db: ReturnType<typeof createFakeDb>
let auth: unknown
let onlineOn = true
let auditDown = false
const mockEmail = jest.fn()

jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!auth) throw new Error('Unauthorized'); return auth } }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://acme.crm.test', tryOrgAppUrl: async () => 'https://acme.crm.test' }))
jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => null }))
jest.mock('@/lib/company-host', () => ({ ...jest.requireActual('@/lib/company-host'), fenceAllowsOrg: () => true }))
jest.mock('@/lib/org-features', () => ({
  ...jest.requireActual('@/lib/org-features'),
  loadOrgFeatures: async () => ({ ...jest.requireActual('@/lib/org-features').DEFAULT_ORG_FEATURES, softWash: true, servicePlans: true, canvassing: true, onlinePayments: onlineOn }),
}))
jest.mock('@/lib/org-features-server', () => ({ getOrgFeatureState: async () => ({ features: {}, profileId: 'roofing' }), isOrgFeatureOn: async () => true }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({ name: 'Acme Lawn', casualName: 'Acme', phone: '', email: '' }) }))
jest.mock('@/lib/ai-connector/audit', () => {
  const actual = jest.requireActual('@/lib/ai-connector/audit')
  return { ...actual, writeAudit: (...a: unknown[]) => (auditDown ? Promise.reject(new Error('down')) : actual.writeAudit(...a)) }
})
const mockMail: Array<{ to: string; text: string }> = []
jest.mock('@/lib/customer-message-channels', () => {
  const actual = jest.requireActual('@/lib/customer-message-channels')
  return { ...actual, emailChannel: { ...actual.emailChannel, available: () => true, send: async (to: string, m: { text: string }) => (mockMail.push({ to, text: m.text }), { ok: true }) } }
})
jest.mock('@/lib/invoice-email', () => ({ ON_MASTER_INVOICE: 'x', sendCustomerInvoice: (...a: unknown[]) => mockEmail(...a) }))

import { PATCH as settingsPATCH } from '@/app/api/admin/online-payments/route'
import { GET, POST } from '@/app/api/canvass/door-card/route'
import { GET as sellGET } from '@/app/api/canvass/soft-wash/route'
import { POST as payPOST } from '@/app/api/pay/[token]/route'
import { recordCustomerInvoicePayment, voidInvoice } from '@/lib/invoices'
import { chargeInvoiceAutopay, runAutopayRetries, sendCustomerInvoiceOnline } from '@/lib/online-payments/autopay'
import { loadOnlinePayments } from '@/lib/online-payments/accounts'
import { companyAsksForCard, loadDoorSale, removePaidDoorCard } from '@/lib/online-payments/door-card'
import { doorCardScope, withDoorCardMark } from '@/lib/online-payments/door-card-mark'
import { createPaymentLink, hashLinkToken, resolvePaymentLink } from '@/lib/online-payments/links'
import { loadPayPageView } from '@/lib/online-payments/public'
import { fulfillCheckoutSession } from '@/lib/online-payments/record'
import { saveCardLinkFor } from '@/lib/quotes/recurring-plans'
import { sendApprovalConfirmation } from '@/lib/quotes/send'
import { SOFT_WASH_DEFAULT_TERMS, withSavedCardTerms } from '@/lib/soft-wash'
import { applyVisitAction } from '@/lib/service-plans-db'
import { setSoftWashShare } from '@/lib/soft-wash-money'
import { FAKE_PAYMENT_RPC } from '@/lib/test-helpers/fake-payment-rpc'

const soon = () => new Date(Date.now() + 3_600_000).toISOString()
const card = (over: Row = {}): Row => ({ id: 'card1', org_id: ORG, customer_id: CUSTOMER, account_id: ACCT, stripe_customer_id: 'cus_1', payment_method_id: 'pm_old', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2049, autopay: true, consent_at: '2026-01-01', consent_text: 'I authorize Acme Lawn to charge this card for my service invoices', removed_at: null, ...over })
const doorCard = (over: Row = {}): Row => card({ payment_method_id: 'pm_door', autopay: false, consent_text: withDoorCardMark({ id: SALE, cents: 30_000, taxed: false }, 'I authorize…'), ...over })

function seed(over: Record<string, Row[]> = {}, o: { cents?: number; taxable?: boolean; off?: boolean } = {}) {
  const cents = o.cents ?? 30_000
  db = createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Acme Lawn', timezone: 'America/New_York', settings: { softWash: { templateId: TEMPLATE }, onlinePayments: { cardAtSigning: o.off ? undefined : true } } }, { id: OTHER, name: 'Other', settings: { softWash: { templateId: TEMPLATE } } }],
      payment_accounts: [{ id: 'pa1', org_id: ORG, account_id: ACCT, livemode: false, status: 'active', charges_enabled: true, payouts_enabled: true, details_submitted: true, disconnected_at: null, updated_at: '2026-01-01' }],
      customers: [{ id: CUSTOMER, org_id: ORG, name: 'Existing Person', email: 'pat@example.com', phone: '7045550100', tax_exempt: false }],
      properties: [{ id: 'p1', org_id: ORG, customer_id: CUSTOMER, address_text: '1 Oak St' }],
      sub_contractors: [{ id: SUB, org_id: ORG, company_name: 'Wash Sub' }],
      proposals: [
        { id: SALE, org_id: ORG, proposal_number: 'P-101', created_by: REP, opportunity_id: DEAL, estimate_source_key: 'softwash:abcdefgh' },
        { id: OTHER_SALE, org_id: OTHER, proposal_number: 'P-9', created_by: REP, opportunity_id: null, estimate_source_key: 'softwash:zzzzzzzz' },
      ],
      quote_links: [
        { id: 'ql1', org_id: ORG, proposal_id: SALE, token_hash: hashLinkToken(TOKEN), expires_at: soon(), revoked_at: null, first_opened_at: null },
        { id: 'ql2', org_id: OTHER, proposal_id: OTHER_SALE, token_hash: hashLinkToken(OTHER_TOKEN), expires_at: soon(), revoked_at: null, first_opened_at: null },
      ],
      quote_approvals: [{ id: APPROVAL, org_id: ORG, proposal_id: SALE, snapshot: { customer: { name: 'Pat Doe' }, recurring: [{ chosen: true, oneVisit: { subId: null }, priceCents: cents, startDate: '2027-01-05' }] } }],
      opportunities: [{ id: DEAL, org_id: ORG, status: 'won', owner_user_id: REP }],
      service_plans: [{ id: PLAN, org_id: ORG, customer_id: CUSTOMER, property_id: 'p1', name: 'Soft wash', billing_basis: 'per_visit', price: cents / 100, taxable: o.taxable ?? false, quote_approval_id: APPROVAL, one_off: true, status: 'active', ended_at: null }],
      service_plan_changes: [],
      work_orders: [{ id: VISIT, org_id: ORG, work_order_type: 'service_visit', visit_step: 'service', status: 'scheduled', service_plan_id: PLAN, customer_id: CUSTOMER, property_id: 'p1', scheduled_date: '2027-01-05', service_planned_date: '2027-01-05', assigned_sub_id: SUB, completed_at: null, updated_at: '2026-12-01T00:00:00Z' }],
      service_visit_charges: [{ work_order_id: VISIT, org_id: ORG, price: cents / 100, taxable: o.taxable ?? false, sub_cost_cents: null, sub_paid_at: null, sub_paid_by: null }],
      job_invoices: [], job_invoice_items: [], invoice_payments: [], job_payments: [], online_payments: [], payment_links: [], customer_payment_methods: [], stripe_customers: [], activities: [], ai_audit_log: [], custom_roles: [], user_permissions: [], permission_denials: [], role_permissions: [], integration_outbox: [], customer_messages: [],
      ...over,
    },
    {
      unique: { online_payments: [['invoice_id', 'attempt']], activities: [['client_id']] },
      relations: { job_invoice_items: { job_invoices: { table: 'job_invoices', fk: 'invoice_id' } }, job_invoices: { job_invoice_items: { table: 'job_invoice_items', fk: 'invoice_id', many: true }, production_jobs: { table: 'production_jobs', fk: 'job_id' } } },
      rpc: {
        ...FAKE_PAYMENT_RPC,
        payment_link_take_attempt: () => true,
        merge_org_settings: (args, t) => {
          const org = t.orgs.find((r) => r.id === args.p_org_id)!
          const key = (args.p_path as string[])[0]
          const all = org.settings as Record<string, Row>
          org.settings = { ...all, [key]: { ...all[key], ...(args.p_set as Row) } }
          return org.settings
        },
        create_service_invoice: (args, t) => {
          const lines = args.p_lines as Row[]
          const totals = args.p_totals as Row
          const inv = id(100 + t.job_invoices.length)
          t.job_invoices.push({ id: inv, org_id: args.p_org, customer_id: args.p_customer, job_id: null, status: 'draft', invoice_kind: 'service', total_cents: totals.total_cents, tax_cents: totals.tax_cents })
          lines.forEach((l, i) => t.job_invoice_items.push({ id: `${inv}-${i}`, invoice_id: inv, ...l }))
          return { invoice_id: inv, skipped: [] }
        },
        record_customer_invoice_payment: (args, t) => {
          const inv = t.job_invoices.find((r) => r.id === args.p_invoice)!
          const pay = `pay-${t.job_payments.length + 1}`
          t.job_payments.push({ id: pay, job_id: null, org_id: args.p_org, amount_cents: args.p_amount_cents, idempotency_key: args.p_idempotency_key })
          t.invoice_payments.push({ id: `ip-${pay}`, invoice_id: inv.id, job_payment_id: pay, applied_cents: args.p_amount_cents })
          inv.status = 'paid'
          return { payment_id: pay, status: 'paid', balance_cents: 0, duplicate: false }
        },
      },
    }
  )
}

// ---- Stripe over fetch ----
type Call = { method: string; path: string; body: URLSearchParams }
let calls: Call[] = []
let decline = false
let setupConsent = ''
const charges = () => calls.filter((c) => c.method === 'POST' && c.path === '/v1/payment_intents')
const stripeAnswer = (c: Call): { status?: number; json: unknown } => {
  if (c.path === '/v1/customers') return { json: { id: 'cus_1' } }
  if (c.method === 'POST' && c.path === '/v1/checkout/sessions') {
    setupConsent = c.body.get('metadata[consent]') ?? ''
    return { json: { id: 'cs_1', url: 'https://checkout.stripe.com/cs_1' } }
  }
  if (c.path.startsWith('/v1/checkout/sessions/')) {
    const n = c.path.split('/').pop()
    return { json: { id: n, mode: 'setup', status: 'complete', customer: 'cus_1', setup_intent: { status: 'succeeded', payment_method: `pm_${n}` }, metadata: { crm_org_id: ORG, customer_id: CUSTOMER, kind: 'save_card', consent: setupConsent } } }
  }
  if (c.path.startsWith('/v1/payment_methods/')) return { json: { id: 'pm', card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2049 } } }
  if (c.method === 'POST' && c.path === '/v1/payment_intents') {
    if (decline) return { status: 402, json: { error: { type: 'card_error', code: 'card_declined', message: 'Declined', payment_intent: { id: 'pi_no' } } } }
    const amount = Number(c.body.get('amount'))
    return { json: { id: `pi_${charges().length}`, status: 'succeeded', currency: 'usd', amount, amount_received: amount, created: 1_800_000_000, latest_charge: { id: 'ch_1', created: 1_800_000_000, payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } } }, metadata: { crm_org_id: ORG, invoice_id: c.body.get('metadata[invoice_id]'), kind: 'autopay', online_payment_id: c.body.get('metadata[online_payment_id]') } } }
  }
  return { status: 404, json: { error: { message: `no fixture ${c.method} ${c.path}` } } }
}

const as = (userId: string, role = 'canvasser', extra: Row = {}, support?: Row) => {
  auth = { authUser: { id: userId }, profile: { id: userId, org_id: ORG, role, custom_role_id: null, active: true, ...extra }, ...(support ? { support } : {}) }
}
const get = async (token = TOKEN, q = '') => {
  const r = await GET(new Request(`https://acme.crm.test/api/canvass/door-card?token=${token}${q}`))
  return { status: r.status, body: await r.json() }
}
const post = async (token = TOKEN, headers: Record<string, string> = {}) => {
  const r = await POST(new Request('https://acme.crm.test/api/canvass/door-card', { method: 'POST', body: JSON.stringify({ token }), headers }))
  return { status: r.status, body: await r.json() }
}
const admin = () => db.client as never
const linkOf = async (url: string) => (await resolvePaymentLink(admin(), url.split('/pay/')[1]))!
const save = (token: string) => payPOST(new Request('https://acme.crm.test/x', { method: 'POST', body: '{}' }), { params: { token } })
const only = (t: string, rowId: string) => db.tables[t].find((r) => r.id === rowId) as Row
const live = () => db.tables.customer_payment_methods.filter((c) => !c.removed_at)
const DONE_AT = new Date('2027-01-05T18:00:00Z')
const done = (at = DONE_AT) => applyVisitAction(admin(), ORG, VISIT, { action: 'done' }, { userId: null, subId: SUB }, { now: at, onlySubId: SUB })

beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x'
  delete process.env.SMTP_HOST
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  calls = []
  decline = false
  setupConsent = ''
  onlineOn = true
  auditDown = false
  mockEmail.mockReset().mockImplementation(async (_a: unknown, _o: string, inv: Row) => {
    const row = only('job_invoices', String(inv.id))
    if (row.status === 'draft') row.status = 'sent'
    return { ok: true, invoice: row }
  })
  global.fetch = jest.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    const c = { method: init?.method ?? 'GET', path: u.pathname, body: new URLSearchParams(init?.body ? String(init.body) : u.search.slice(1)) }
    calls.push(c)
    const r = stripeAnswer(c)
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 })
  }) as unknown as typeof fetch
  seed()
  as(REP)
})
afterEach(() => jest.restoreAllMocks())

describe('who may give the link', () => {
  it.each(['canvasser', 'setter', 'sales_rep'])('%s, for the sale they made: a link in their name and an audit row', async (role) => {
    as(REP, role)
    expect(await get()).toEqual({ status: 200, body: { state: 'ask', when: '$300 when your soft wash is done' } })
    const r = await post()
    expect(r.status).toBe(200)
    expect(Object.keys(r.body)).toEqual(['url'])
    expect(db.tables.payment_links).toEqual([expect.objectContaining({ org_id: ORG, kind: 'save_card', customer_id: CUSTOMER, created_by: REP })])
    expect(db.tables.ai_audit_log).toEqual([expect.objectContaining({ user_id: REP, tool: 'door_sale.card_link', result: 'ok', record_ids: [SALE, db.tables.payment_links[0].id] })])
  })
  it('another rep, another company’s sale, a made-up or an ended signing link: the same "not open", and no link', async () => {
    as(REP2, 'admin')
    expect((await get()).status).toBe(404)
    expect((await post()).status).toBe(404)
    as(REP)
    for (const t of [OTHER_TOKEN, 'x'.repeat(43), 'nope']) expect((await post(t)).status).toBe(404)
    db.tables.quote_links[0].expires_at = '2026-01-01T00:00:00Z'
    expect((await get()).status).toBe(404)
    expect((await post()).status).toBe(404)
    expect(db.tables.payment_links).toHaveLength(0)
  })
  it('signed out 401, support session 403, crew 403, cross-site 403', async () => {
    expect((await post(TOKEN, { origin: 'https://evil.test' })).status).toBe(403)
    as(REP, 'field_tech')
    expect((await get()).status).toBe(403)
    as(REP, 'admin', {}, { sessionId: 's1' })
    expect((await get()).status).toBe(403)
    expect((await post()).status).toBe(403)
    auth = null
    expect((await get()).status).toBe(401)
    expect(db.tables.payment_links).toHaveLength(0)
  })
  it('not signed yet = not found; payments off, autopay off or Stripe not ready = not offered', async () => {
    db.tables.quote_approvals = []
    expect((await get()).status).toBe(404)
    seed()
    onlineOn = false
    expect((await get()).body).toEqual({ state: 'off' })
    onlineOn = true
    only('orgs', ORG).settings = { softWash: { templateId: TEMPLATE }, onlinePayments: { cardAtSigning: true, autopay: false } }
    expect((await get()).body).toEqual({ state: 'off' })
    seed({ payment_accounts: [] })
    expect((await get()).body).toEqual({ state: 'off' })
    expect((await post()).status).toBe(409)
  })
  it('20 links an hour per customer; no audit row = no link handed out', async () => {
    db.tables.payment_links.push(...Array.from({ length: 20 }, (_, i) => ({ id: `l${i}`, org_id: ORG, customer_id: CUSTOMER, created_at: new Date().toISOString() })))
    expect((await post()).status).toBe(429)
    seed()
    auditDown = true
    const r = await post()
    expect(r.status).toBe(503)
    expect(r.body).not.toHaveProperty('url')
  })
  it('never says which card: the answer is the state only', async () => {
    db.tables.customer_payment_methods.push(doorCard())
    expect((await get()).body).toEqual({ state: 'saved' })
    db.tables.customer_payment_methods[0] = card()
    expect((await get()).body).toEqual({ state: 'on_file' })
    expect((await post()).status).toBe(409)
  })
  it('the repeated check says only whether a card is saved, to the rep who sold it, and is rate limited', async () => {
    expect((await get(TOKEN, '&check=1')).body).toEqual({ state: 'ask' })
    db.tables.customer_payment_methods.push(doorCard())
    expect((await get(TOKEN, '&check=1')).body).toEqual({ state: 'saved' })
    expect((await get(OTHER_TOKEN, '&check=1')).status).toBe(404)
    as(REP2)
    expect((await get(TOKEN, '&check=1')).status).toBe(404)
    let last = 200
    for (let i = 0; i < 45 && last !== 429; i++) last = (await get(TOKEN, '&check=1')).status
    expect(last).toBe(429)
  })
  it('a sale cancelled or done is closed', async () => {
    only('work_orders', VISIT).status = 'skipped'
    expect((await get()).body).toEqual({ state: 'closed' })
    seed()
    only('opportunities', DEAL).status = 'lost'
    expect((await post()).status).toBe(409)
  })
})

describe('the customer’s page', () => {
  it('says what, how much and when, with the name from the agreement; the consent is for this sale only', async () => {
    const link = await linkOf((await post()).body.url)
    expect(link).toMatchObject({ kind: 'save_card', sale_id: SALE })
    const v = (await loadPayPageView(admin(), link))!
    expect(v).toMatchObject({ state: 'save_card', customerName: 'Pat Doe', cardOnFile: null, door: { price: '$300', when: '$300 when your soft wash is done', day: '2027-01-05' } })
    expect(v.consentText).toBe('I authorize Acme Lawn to charge this card once, $300 when your soft wash is done (agreement P-101). Nothing is charged today, and this card is not used for anything else.')
    expect(JSON.stringify(v)).not.toContain('Existing Person')
  })
  it('a big house price and a taxed plan are said as they are', async () => {
    seed({}, { cents: 45_050, taxable: true })
    expect((await get()).body.when).toBe('$450.50 plus any sales tax when your soft wash is done')
  })
  it('a changed token does not open; an ordinary save-card link keeps its own words', async () => {
    const url = (await post()).body.url as string
    const token = url.split('/pay/')[1]
    expect(await resolvePaymentLink(admin(), token.slice(0, -1) + (token.endsWith('0') ? '1' : '0'))).toBeNull()
    expect(await resolvePaymentLink(admin(), token.slice(0, 43))).toBeNull()
    const plain = await linkOf((await createPaymentLink(admin(), ORG, { kind: 'save_card', customerId: CUSTOMER }, null)).url)
    expect(plain.sale_id).toBeNull()
    const v = (await loadPayPageView(admin(), plain))!
    expect(v.door).toBeUndefined()
    expect(v.consentText).toContain('for my service invoices when they are sent')
  })
  it('a sale cancelled or done since: says so, no Stripe page; an expired link is not active', async () => {
    const url = (await post()).body.url as string
    const token = url.split('/pay/')[1]
    only('work_orders', VISIT).status = 'cancelled'
    expect(await loadPayPageView(admin(), await linkOf(url))).toMatchObject({ state: 'closed', door: { done: false } })
    only('work_orders', VISIT).status = 'completed'
    expect(await loadPayPageView(admin(), await linkOf(url))).toMatchObject({ state: 'closed', door: { done: true } })
    expect((await save(token)).status).toBe(409)
    db.tables.payment_links[0].expires_at = '2026-01-01T00:00:00Z'
    expect((await save(token)).status).toBe(404)
    expect(calls).toHaveLength(0)
  })
})

describe('what cancelled means (every customer, setting on or off)', () => {
  const billedAndCharged = () => ({ invoices: db.tables.job_invoices.filter((i) => i.status !== 'void').length, charges: charges().length })
  const ended = (action?: string) => {
    Object.assign(only('service_plans', PLAN), { status: 'ended', ended_at: '2027-01-05T13:00:00Z' })
    if (action) db.tables.service_plan_changes.push({ plan_id: PLAN, org_id: ORG, action, changed_at: '2027-01-05T13:00:00Z', changes: [] })
  }
  beforeEach(() => { seed({ customer_payment_methods: [card()] }, { off: true }) })
  it.each(['proposals', 'quote_approvals', 'service_plan_changes', 'opportunities'])('%s cannot be read: nothing billed or charged on a guess, and the office is told', async (table) => {
    ended('auto_ended')
    const client = db.client as unknown as { from: (t: string) => unknown }
    const real = client.from.bind(client)
    client.from = (t: string) => {
      if (t !== table) return real(t)
      const dead: unknown = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok({ data: null, error: { message: 'down' } }) : () => dead) })
      return dead
    }
    await done()
    client.from = real
    expect(billedAndCharged()).toEqual({ invoices: 0, charges: 0 })
    if (table === 'service_plan_changes' || table === 'opportunities') expect(db.tables.activities.map((a) => a.body)).toEqual([expect.stringContaining('could not be made automatically')])
  })
  it.each(['proposals', 'quote_approvals', 'service_plans', 'opportunities', 'orgs', 'work_orders', 'service_plan_changes'])('the one reading of a sale throws when %s cannot be read, and never says "cancelled"', async (table) => {
    ended('auto_ended')
    Object.assign(only('work_orders', VISIT), { status: 'completed' })
    expect((await loadDoorSale(admin(), ORG, SALE))!.state).toBe('done')
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    const dead: unknown = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok({ data: null, error: { message: 'down' } }) : () => dead) })
    const broken = Object.assign(Object.create(db.client as object), { from: (t: string) => (t === table ? dead : real(t)) })
    await expect(loadDoorSale(broken as never, ORG, SALE)).rejects.toThrow('down')
  })
  it('the same setup, all readable: billed and charged once', async () => {
    ended('auto_ended')
    await done()
    expect(billedAndCharged()).toEqual({ invoices: 1, charges: 1 })
  })
  it.each([['auto_ended', 1], ['ended', 0]])('%s, then an ordinary "updated" row: the ending row still decides (charges: %i)', async (action, n) => {
    ended(action)
    db.tables.service_plan_changes.push({ plan_id: PLAN, org_id: ORG, action: 'updated', changed_at: '2027-01-05T15:00:00Z', changes: [{ field: 'notes' }] })
    await done()
    expect(billedAndCharged()).toEqual({ invoices: n, charges: n })
  })
  it('ended, but no history row says who: not called cancelled; the office is asked to check', async () => {
    ended()
    await done()
    expect(billedAndCharged()).toEqual({ invoices: 0, charges: 0 })
    expect(db.tables.activities.map((a) => a.body)).toEqual([expect.stringMatching(/history does not say why.*Check this/)])
  })
  it('an owner’s later share pick on a cancelled sale leaves the draft the office may have edited', async () => {
    ended('ended')
    Object.assign(only('work_orders', VISIT), { status: 'completed', completed_at: DONE_AT.toISOString() })
    db.tables.service_visit_charges[0].sub_share_unknown_at = DONE_AT.toISOString()
    db.tables.job_invoices.push({ id: 'fee', org_id: ORG, customer_id: CUSTOMER, job_id: null, status: 'draft', total_cents: 5_000, tax_cents: 0 })
    db.tables.job_invoice_items.push({ id: 'l1', invoice_id: 'fee', work_order_id: VISIT })
    expect(await setSoftWashShare(admin(), ORG, VISIT, SUB, REP)).toMatchObject({ ok: true })
    expect(only('job_invoices', 'fee').status).toBe('draft')
    expect(charges()).toHaveLength(0)
    expect(mockEmail).not.toHaveBeenCalled()
    expect(db.tables.activities.map((a) => a.body)).toEqual([expect.stringContaining('the sale was cancelled')])
  })
  it('ended by a person, with the owner’s auto draft on: no $300 draft is left behind', async () => {
    ;(only('orgs', ORG).settings as Row).serviceBilling = { autoDraftOnDone: true }
    ended('ended')
    await done()
    expect(db.tables.job_invoices).toHaveLength(1)
    expect(db.tables.job_invoices[0].status).toBe('void')
    expect(charges()).toHaveLength(0)
  })
})

describe('the company setting is off (the default)', () => {
  it('no step, no link whatever the phone asks, and a link made earlier opens no Stripe page', async () => {
    const url = (await post()).body.url as string
    const token = url.split('/pay/')[1]
    const link = db.tables.payment_links[0]
    seed({ payment_links: [link] }, { off: true })
    expect((await get()).body).toEqual({ state: 'off' })
    const r = await post()
    expect(r.status).toBe(409)
    expect(r.body).not.toHaveProperty('url')
    expect(db.tables.payment_links).toHaveLength(1)
    expect((await loadPayPageView(admin(), await linkOf(url)))!.state).toBe('unavailable')
    expect((await save(token)).status).toBe(503)
    expect(calls).toHaveLength(0)
  })
  it('the approval email carries the ordinary automatic-payments link, as before; on = this sale’s own', async () => {
    seed({}, { off: true })
    expect(await companyAsksForCard(admin(), ORG)).toBe(false)
    expect((await linkOf((await saveCardLinkFor(admin(), ORG, CUSTOMER))!)).sale_id).toBeNull()
    seed()
    expect(await companyAsksForCard(admin(), ORG)).toBe(true)
    expect((await linkOf((await saveCardLinkFor(admin(), ORG, CUSTOMER, SALE))!)).sale_id).toBe(SALE)
    db.tables.customer_payment_methods.push(doorCard())
    expect(await saveCardLinkFor(admin(), ORG, CUSTOMER, SALE)).toBeNull() // already saved: no second ask
  })
  it('a card saved before it went off: the page still says it will be charged, and Done charges it once', async () => {
    const url = (await post()).body.url as string
    db.tables.customer_payment_methods.push(doorCard())
    ;(only('orgs', ORG).settings as Row).onlinePayments = { cardAtSigning: false }
    expect((await loadPayPageView(admin(), await linkOf(url)))!.state).toBe('card_saved')
    await done()
    expect(charges()).toHaveLength(1)
    // Automatic payments off as well: nothing would charge it, so the page does not promise a charge.
    seed({ payment_links: db.tables.payment_links, customer_payment_methods: [doorCard()] })
    ;(only('orgs', ORG).settings as Row).onlinePayments = { cardAtSigning: false, autopay: false }
    expect((await loadPayPageView(admin(), await linkOf(url)))!.state).toBe('unavailable')
  })
  it('the sell screen (iPhone app and web) hears nothing about cards; on = saveCard', async () => {
    seed({}, { off: true })
    const off = (await (await sellGET()).json()) as Row
    expect(off.enabled).toBe(true)
    expect(Object.keys(off).sort()).toEqual(['days', 'enabled', 'priceCents', 'priceLabel', 'reason'])
    seed()
    expect(await (await sellGET()).json()).toEqual({ ...off, saveCard: true })
  })
  it('the approval email: word for word the automatic-payments line it has always had, never this sale’s own link', async () => {
    const approval = { id: APPROVAL, org_id: ORG, proposal_id: SALE, typed_name: 'Pat Doe', deposit_cents: 0, total_cents: 0, snapshot: { lines: [], recurring: [], doorSaleCancel: { cancelBy: '2027-01-02' } } }
    const mail = async (off: boolean) => {
      seed({}, { off })
      Object.assign(only('orgs', ORG), { address: '1 Main St', email: 'office@acme.test', phone: '7045550000' })
      mockMail.length = 0
      expect(await sendApprovalConfirmation(admin(), ORG, approval as never, 'pat@example.com', null, null, [{ customerId: CUSTOMER, firstVisit: '2027-01-05' }] as never)).toBe(true)
      return mockMail[0].text
    }
    const off = await mail(true)
    expect(off).toContain('Optional: save a card so your service invoices are paid automatically. You enter it yourself on a secure page and can say no: https://')
    expect(off).not.toMatch(/when the work is done|-s[0-9a-f]{32}/)
    expect(await mail(false)).toMatch(/save a card and we charge it once, when the work is done\.[^]*-s[0-9a-f]{32}/)
  })
  it('only an owner can switch it, and it is saved for their company alone', async () => {
    seed({}, { off: true })
    const patch = async () => (await settingsPATCH(new Request('https://acme.crm.test/api/admin/online-payments', { method: 'PATCH', body: JSON.stringify({ settings: { cardAtSigning: true } }) }))).status
    for (const role of ['admin', 'operations', 'sales_rep', 'canvasser']) {
      as(REP, role)
      expect(await patch()).toBe(403)
    }
    expect(await companyAsksForCard(admin(), ORG)).toBe(false)
    as(REP, 'admin', { is_super_admin: true })
    expect(await patch()).toBe(200)
    expect(await companyAsksForCard(admin(), ORG)).toBe(true)
    expect(only('orgs', OTHER).settings).toEqual({ softWash: { templateId: TEMPLATE } })
  })
  it('the agreement words are added only by the setting', () => {
    expect(withSavedCardTerms(SOFT_WASH_DEFAULT_TERMS)).toContain('we email you a link to pay by card or bank, or charge the card you saved for it, once, after the work is done.')
    expect(withSavedCardTerms('Our own words.')).toBe('Our own words. We may also charge the card you saved for it, once, after the work is done.')
  })
})

describe('saving, then Done', () => {
  const saveOne = async (session = 'cs_1') => {
    const url = (await post()).body.url as string
    expect((await save(url.split('/pay/')[1])).status).toBe(200)
    await fulfillCheckoutSession(admin(), (await loadOnlinePayments(admin(), ORG)).account!, session)
    return url
  }
  it('saves for this sale only, charges nothing, and the rep sees "saved"; opened twice it only says saved', async () => {
    const url = await saveOne()
    expect(live()).toEqual([expect.objectContaining({ payment_method_id: 'pm_cs_1', autopay: false })])
    expect(doorCardScope(String(live()[0].consent_text))).toEqual({ saleId: SALE, cents: 30_000, taxed: false })
    expect((await get(TOKEN, '&check=1')).body).toEqual({ state: 'saved' })
    expect((await loadPayPageView(admin(), await linkOf(url)))!.state).toBe('card_saved')
    expect((await save(url.split('/pay/')[1])).status).toBe(409)
    expect(charges()).toHaveLength(0)
  })
  it('Done charges it once, $300; a second Done, a second send and the retry run charge nothing', async () => {
    await saveOne()
    expect((await done()).ok).toBe(true)
    expect(charges()).toHaveLength(1)
    expect(charges()[0].body.get('amount')).toBe('30000')
    expect(charges()[0].body.get('payment_method')).toBe('pm_cs_1')
    const inv = db.tables.job_invoices[0]
    expect(inv.status).toBe('paid')
    expect((await done()).ok).toBe(false)
    await chargeInvoiceAutopay(admin(), await loadOnlinePayments(admin(), ORG), ORG, String(inv.id))
    await runAutopayRetries(admin(), ORG, new Date('2027-02-01T12:00:00Z'))
    expect(charges()).toHaveLength(1)
    expect(db.tables.job_payments).toHaveLength(1)
    expect(live()).toHaveLength(0) // paid: the card is off file, and off Stripe
    expect(calls.some((c) => c.path === '/v1/payment_methods/pm_cs_1/detach')).toBe(true)
  })
  it('never before Done, even if the office sends an invoice for the visit', async () => {
    await saveOne()
    db.tables.job_invoices.push({ id: 'early', org_id: ORG, customer_id: CUSTOMER, job_id: null, status: 'sent', total_cents: 30_000, tax_cents: 0 })
    db.tables.job_invoice_items.push({ id: 'l1', invoice_id: 'early', work_order_id: VISIT })
    expect(await chargeInvoiceAutopay(admin(), await loadOnlinePayments(admin(), ORG), ORG, 'early')).toMatchObject({ charged: false })
    expect(charges()).toHaveLength(0)
  })
  it('skipped = no invoice, no charge', async () => {
    await saveOne()
    await applyVisitAction(admin(), ORG, VISIT, { action: 'skip', reason: 'other', notes: 'x' } as never, { userId: null, subId: SUB }, { now: DONE_AT })
    expect(db.tables.job_invoices).toHaveLength(0)
    expect(charges()).toHaveLength(0)
  })
  it.each([['door card', false], ['card on automatic payments', true]])('cancelled on the wash day, then Done tapped by mistake (%s): nothing billed or charged, and the office is told', async (_n, broad) => {
    if (broad) db.tables.customer_payment_methods.push(card())
    else await saveOne()
    Object.assign(only('service_plans', PLAN), { status: 'ended', ended_at: '2027-01-05T13:00:00Z' })
    db.tables.service_plan_changes.push({ plan_id: PLAN, org_id: ORG, action: 'ended', changed_at: '2027-01-05T13:00:00Z', changes: [] })
    expect((await done()).ok).toBe(true)
    expect(charges()).toHaveLength(0)
    expect(db.tables.job_invoices).toHaveLength(0)
    expect(db.tables.activities.map((a) => a.body)).toEqual([expect.stringContaining('the sale was cancelled')])
  })
  it('ended by the nightly sweep because the day passed is not a cancellation: Done still charges', async () => {
    await saveOne()
    Object.assign(only('service_plans', PLAN), { status: 'ended', ended_at: '2027-01-06T08:00:00Z' })
    db.tables.service_plan_changes.push({ plan_id: PLAN, org_id: ORG, action: 'auto_ended', changed_at: '2027-01-06T08:00:00Z', changes: [] })
    await done(new Date('2027-01-06T18:00:00Z'))
    expect(charges()).toHaveLength(1)
  })
  it('declined at Done: the invoice stays open with its pay link, and the retry is tried again once', async () => {
    await saveOne()
    decline = true
    await done()
    expect(db.tables.job_invoices[0].status).toBe('sent')
    expect(mockEmail.mock.calls[0][4]).toEqual({ payUrl: expect.stringContaining('/pay/') })
    expect(db.tables.online_payments[0]).toMatchObject({ status: 'failed', attempt: 1, next_retry_at: expect.any(String) })
    decline = false
    expect(await runAutopayRetries(admin(), ORG, new Date('2039-01-09T12:00:00Z'))).toEqual({ tried: 1 })
    expect(charges()).toHaveLength(2)
    expect(db.tables.job_payments).toHaveLength(1)
  })
  it('declined at Done, then the customer cancels: the retry charges nothing', async () => {
    await saveOne()
    decline = true
    await done()
    decline = false
    Object.assign(only('service_plans', PLAN), { status: 'ended', ended_at: '2027-01-06T13:00:00Z' })
    db.tables.service_plan_changes.push({ plan_id: PLAN, org_id: ORG, action: 'ended', changed_at: '2027-01-06T13:00:00Z', changes: [] })
    await runAutopayRetries(admin(), ORG, new Date('2039-01-09T12:00:00Z'))
    expect(charges()).toHaveLength(1) // the declined one
    expect(db.tables.job_payments).toHaveLength(0)
  })
  /** The card is back on file (as if taking it off had failed): the "once" rule alone must hold. */
  const putCardBack = () => Object.assign(db.tables.customer_payment_methods[0], { removed_at: null, autopay: false })
  it.each(['succeeded', 'needs_review', 'processing'])('paid by card (%s), refunded, then Email again: not charged again', async (status) => {
    await saveOne()
    await done()
    const inv = db.tables.job_invoices[0]
    Object.assign(db.tables.online_payments[0], { status, refunded_cents: 30_000, ...(status === 'processing' ? { succeeded_at: null } : {}) })
    db.tables.invoice_payments.push({ id: 'back', invoice_id: inv.id, job_payment_id: 'r1', applied_cents: -30_000 })
    inv.status = 'sent'
    putCardBack()
    const r = await sendCustomerInvoiceOnline(admin(), ORG, inv as never, 'pat@example.com', null)
    expect(r.autopay).toMatchObject({ charged: false })
    expect(charges()).toHaveLength(1)
  })
  it('refunded, invoice void, visit reopened, Done again: a new invoice, not charged; a failed attempt alone does not count', async () => {
    await saveOne()
    await done()
    // The real path: the refund takes the money back off, the office voids the invoice, the visit is reopened.
    db.tables.invoice_payments.push({ id: 'back', invoice_id: db.tables.job_invoices[0].id, job_payment_id: 'r1', applied_cents: -30_000 })
    Object.assign(db.tables.job_invoices[0], { status: 'sent' })
    await voidInvoice(admin(), String(db.tables.job_invoices[0].id), 'Refunded')
    expect(await applyVisitAction(admin(), ORG, VISIT, { action: 'reopen' } as never, { userId: REP, subId: null }, { now: DONE_AT })).toMatchObject({ ok: true })
    putCardBack()
    expect((await done(new Date('2027-01-07T18:00:00Z'))).ok).toBe(true)
    expect(db.tables.job_invoices).toHaveLength(2)
    expect(db.tables.job_invoices[1].status).toBe('sent')
    expect(charges()).toHaveLength(1)
    // The same second invoice IS charged when the first attempt was only ever declined.
    Object.assign(db.tables.online_payments[0], { status: 'failed', succeeded_at: null })
    expect(await chargeInvoiceAutopay(admin(), await loadOnlinePayments(admin(), ORG), ORG, String(db.tables.job_invoices[1].id))).toMatchObject({ charged: true })
  })
  it('an attempt on an earlier invoice that Stripe never answered: the next invoice is not charged beside it', async () => {
    await saveOne()
    await done()
    Object.assign(db.tables.online_payments[0], { status: 'open', succeeded_at: null })
    Object.assign(db.tables.job_invoices[0], { status: 'void' })
    Object.assign(only('work_orders', VISIT), { status: 'scheduled', completed_at: null })
    putCardBack()
    await done(new Date('2027-01-07T18:00:00Z'))
    expect(charges()).toHaveLength(1)
  })
  it('paid another way (cash marked by the office): the card is taken off file', async () => {
    await saveOne()
    decline = true
    await done()
    await recordCustomerInvoicePayment(admin(), ORG, String(db.tables.job_invoices[0].id), { amountCents: 30_000, paidAt: '2027-01-06', method: 'cash', note: null, createdBy: REP, sendReceipt: false } as never)
    expect(live()).toHaveLength(0)
  })
  it('a card for automatic payments saved while the paid door card is being taken off: the new card stays, here and at Stripe', async () => {
    db.tables.customer_payment_methods.push(doorCard())
    db.tables.job_invoices.push({ id: 'inv', org_id: ORG, customer_id: CUSTOMER, job_id: null, status: 'paid', total_cents: 30_000, tax_cents: 0 })
    db.tables.job_invoice_items.push({ id: 'l1', invoice_id: 'inv', work_order_id: VISIT })
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    let raced = false
    const racing = Object.assign(Object.create(db.client as object), {
      from: (t: string) => {
        // The lines are read after the card was checked and before it is removed: the customer saves another card right here.
        if (t === 'job_invoice_items' && !raced) {
          raced = true
          db.tables.customer_payment_methods[0].removed_at = '2027-01-05T18:00:01Z'
          db.tables.customer_payment_methods.push(card({ id: 'card2', payment_method_id: 'pm_new' }))
        }
        return real(t)
      },
    })
    await removePaidDoorCard(racing as never, ORG, 'inv')
    expect(raced).toBe(true)
    expect(live()).toEqual([expect.objectContaining({ payment_method_id: 'pm_new', autopay: true })])
    expect(calls).toHaveLength(0)
  })
  it('no email on file: the saved card is still charged once, and the office is told no invoice was sent', async () => {
    await saveOne()
    only('customers', CUSTOMER).email = null
    await done()
    expect(charges()).toHaveLength(1)
    expect(db.tables.job_invoices[0].status).toBe('paid')
    expect(mockEmail).not.toHaveBeenCalled()
    expect(db.tables.activities.map((a) => a.body)).toEqual([expect.stringContaining('the saved card was charged. No customer email')])
  })
  it('no email and a card on automatic payments: exactly as before, nothing is sent or charged', async () => {
    db.tables.customer_payment_methods.push(card())
    only('customers', CUSTOMER).email = null
    await done()
    expect(charges()).toHaveLength(0)
    expect(db.tables.activities.map((a) => a.body)).toEqual([expect.stringContaining('the pay link was not sent')])
  })
  it('a card saved after Done is not kept; the office is told once', async () => {
    const url = (await post()).body.url as string
    await save(url.split('/pay/')[1]) // the Stripe page is open while the crew finishes
    await done()
    const acct = (await loadOnlinePayments(admin(), ORG)).account!
    await fulfillCheckoutSession(admin(), acct, 'cs_1')
    await fulfillCheckoutSession(admin(), acct, 'cs_1')
    expect(live()).toHaveLength(0)
    expect(charges()).toHaveLength(0)
    expect(calls.some((c) => c.path === '/v1/payment_methods/pm_cs_1/detach')).toBe(true)
    expect(db.tables.activities.filter((a) => String(a.body).includes('after it was marked done'))).toHaveLength(1)
  })
  it('is never used for other work, or for more than the customer agreed to', async () => {
    db.tables.customer_payment_methods.push(doorCard())
    const other = { id: 'mow', org_id: ORG, customer_id: CUSTOMER, job_id: null, status: 'sent', total_cents: 4_500, tax_cents: 0 }
    db.tables.job_invoices.push(other)
    db.tables.job_invoice_items.push({ id: 'l1', invoice_id: 'mow', work_order_id: 'another-visit' })
    const op = await loadOnlinePayments(admin(), ORG)
    Object.assign(only('work_orders', VISIT), { status: 'completed', completed_at: DONE_AT.toISOString() })
    expect(await chargeInvoiceAutopay(admin(), op, ORG, 'mow')).toMatchObject({ charged: false })
    db.tables.job_invoices.push({ ...other, id: 'more', total_cents: 35_000 }, { ...other, id: 'tax', total_cents: 32_000, tax_cents: 2_000 }, { ...other, id: 'mix', total_cents: 30_000 }, { ...other, id: 'right', total_cents: 30_000 })
    db.tables.job_invoice_items.push(...['more', 'tax', 'mix', 'right'].map((i) => ({ id: `l-${i}`, invoice_id: i, work_order_id: VISIT })), { id: 'l-mix2', invoice_id: 'mix', work_order_id: null })
    for (const i of ['more', 'tax', 'mix']) expect(await chargeInvoiceAutopay(admin(), op, ORG, i)).toMatchObject({ charged: false })
    expect(charges()).toHaveLength(0)
    expect(await chargeInvoiceAutopay(admin(), op, ORG, 'right')).toMatchObject({ charged: true }) // the same setup does charge the right one
  })
  it('never replaces a card already on automatic payments; an old "saved" page opened again changes nothing', async () => {
    await saveOne()
    const acct = (await loadOnlinePayments(admin(), ORG)).account!
    db.tables.customer_payment_methods[0].removed_at = '2027-01-01'
    await fulfillCheckoutSession(admin(), acct, 'cs_1')
    expect(live()).toHaveLength(0)
    db.tables.customer_payment_methods.push(card())
    await fulfillCheckoutSession(admin(), acct, 'cs_2')
    expect(live().map((c) => c.payment_method_id)).toEqual(['pm_old'])
  })
})
