/** @jest-environment node */
/**
 * Online payments (Stripe Connect): pure rules + the money flows end to end against an in-memory database and Stripe
 * fixtures served by a mocked `fetch` (the same JSON shapes Stripe returns for API version 2024-06-20). The SQL writers
 * (record_customer_invoice_payment / _refund, the relaxed checks) run for real in supabase/tests/online_payments.test.sql.
 */
import { createHmac } from 'crypto'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { FAKE_PAYMENT_RPC } from '@/lib/test-helpers/fake-payment-rpc'

jest.mock('@/lib/company-links', () => ({
  orgAppUrl: async () => 'https://acme.crm.test',
  tryOrgAppUrl: async () => 'https://acme.crm.test',
}))

let mockClient: unknown = null
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockClient }))
// The real T&M commission sync by default (a no-op on these fixed-price jobs); one test makes the job billed by the hour.
jest.mock('@/lib/job-commission-base', () => {
  const actual = jest.requireActual('@/lib/job-commission-base')
  return { ...actual, syncTimeAndMaterialsCommissionBase: jest.fn((...args: unknown[]) => actual.syncTimeAndMaterialsCommissionBase(...args)) }
})

import { encodeStripeForm, verifyStripeSignature } from '@/lib/stripe/api'
import {
  applicationFeeCents,
  chargeAmountCents,
  nextRetryAt,
  parseOnlinePaymentSettingsPatch,
  platformFeeBps,
  readOnlinePaymentSettings,
} from '@/lib/online-payments/settings'
import { accountStatusFrom, loadOnlinePayments, publicAccountView } from '@/lib/online-payments/accounts'
import { cardExpired, cardLabel } from '@/lib/online-payments/cards'
import { describeCharge, paymentTypeForInvoice, refundTakeBack } from '@/lib/online-payments/record'
import { attemptLabel } from '@/lib/online-payments/summary'
import { createPaymentLink, isWellFormedLinkToken, resolvePaymentLink, tooManyLinks } from '@/lib/online-payments/links'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { POST as payPOST } from '@/app/api/pay/[token]/route'
import { POST as adminPOST } from '@/app/api/admin/online-payments/route'
import { createInvoiceCheckout } from '@/lib/online-payments/checkout'
import { handleStripeWebhookEvent } from '@/lib/online-payments/webhook'
import { chargeInvoiceAutopay, noAnswer, runAutopayRetries } from '@/lib/online-payments/autopay'
import { loadPaymentReversalsQueue } from '@/lib/online-payments/summary'
import { StripeApiError } from '@/lib/stripe/api'
import { syncTimeAndMaterialsCommissionBase } from '@/lib/job-commission-base'
import { POST as webhookPOST } from '@/app/api/webhooks/stripe/route'

const ORG = 'org-acme'
const OTHER = 'org-other'
const ACCT = 'acct_ACME123'
const NOW = new Date('2026-11-12T15:00:00Z')

// ---------------------------------------------------------------------------------------------------------------- pure

describe('Stripe REST encoding + webhook signatures', () => {
  test('bracket form encoding (nested objects, arrays, skips null/undefined)', () => {
    expect(encodeStripeForm({ a: 1, b: { c: 'x y', d: undefined }, e: ['card', 'us_bank_account'], f: [{ g: 2 }], h: null, t: true })).toBe(
      'a=1&b%5Bc%5D=x%20y&e%5B0%5D=card&e%5B1%5D=us_bank_account&f%5B0%5D%5Bg%5D=2&t=true'
    )
  })

  const secret = 'whsec_test_123'
  const sign = (body: string, t: number, s = secret) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.${body}`).digest('hex')}`
  test('accepts a valid signature, any of several v1 values', () => {
    const body = '{"id":"evt_1"}'
    expect(verifyStripeSignature(body, sign(body, 1000), secret, 1000)).toEqual({ ok: true })
    expect(verifyStripeSignature(body, `${sign(body, 1000, 'whsec_old')},${sign(body, 1000).split(',')[1]}`, secret, 1000)).toEqual({ ok: true })
  })
  test('refuses tampered body, wrong secret, stale timestamp, junk header', () => {
    const body = '{"id":"evt_1"}'
    expect(verifyStripeSignature('{"id":"evt_2"}', sign(body, 1000), secret, 1000)).toEqual({ ok: false, reason: 'mismatch' })
    expect(verifyStripeSignature(body, sign(body, 1000, 'whsec_x'), secret, 1000)).toEqual({ ok: false, reason: 'mismatch' })
    expect(verifyStripeSignature(body, sign(body, 1000), secret, 1000 + 301)).toEqual({ ok: false, reason: 'stale' })
    expect(verifyStripeSignature(body, 'garbage', secret, 1000)).toEqual({ ok: false, reason: 'bad_header' })
    expect(verifyStripeSignature(body, null, secret, 1000)).toEqual({ ok: false, reason: 'no_header' })
    expect(verifyStripeSignature(body, sign(body, 1000), '', 1000)).toEqual({ ok: false, reason: 'no_secret' })
  })
})

describe('settings + amounts', () => {
  test('defaults; invalid stored values fall back', () => {
    expect(readOnlinePaymentSettings({})).toEqual({ allowPartial: false, bankPayments: true, autopay: true, cardAtSigning: false, retryDays: [3, 7], currency: 'usd' })
    expect(readOnlinePaymentSettings({ onlinePayments: { allowPartial: true, retryDays: [0, 99], currency: 'EUR!' } })).toEqual({ allowPartial: true, bankPayments: true, autopay: true, cardAtSigning: false, retryDays: [3, 7], currency: 'usd' })
  })
  test('patch validation', () => {
    expect(parseOnlinePaymentSettingsPatch({ settings: { allowPartial: true, retryDays: [2] } })).toEqual({ set: { allowPartial: true, retryDays: [2] } })
    expect(parseOnlinePaymentSettingsPatch({ settings: { surcharge: 3 } })).toEqual({ error: 'Unknown setting: surcharge' })
    expect(parseOnlinePaymentSettingsPatch({ settings: { retryDays: [1, 2, 3, 4] } })).toHaveProperty('error')
    expect(readOnlinePaymentSettings({ onlinePayments: { cardAtSigning: 'yes' } }).cardAtSigning).toBe(false)
    expect(parseOnlinePaymentSettingsPatch({ settings: { cardAtSigning: true } })).toEqual({ set: { cardAtSigning: true } })
    expect(parseOnlinePaymentSettingsPatch({ settings: {} })).toEqual({ error: 'Nothing to save' })
  })
  test('what the pay page may charge', () => {
    expect(chargeAmountCents(10000, null, { allowPartial: false })).toEqual({ ok: true, cents: 10000 })
    expect(chargeAmountCents(10000, 5000, { allowPartial: false })).toEqual({ ok: false, error: 'This invoice is paid in full online' })
    expect(chargeAmountCents(10000, 5000, { allowPartial: true })).toEqual({ ok: true, cents: 5000 })
    expect(chargeAmountCents(10000, 10001, { allowPartial: true })).toEqual({ ok: false, error: 'That is more than the balance' })
    expect(chargeAmountCents(10000, 50, { allowPartial: true })).toEqual({ ok: false, error: 'Enter at least $1.00' })
    expect(chargeAmountCents(80, 80, { allowPartial: true })).toEqual({ ok: true, cents: 80 })
    expect(chargeAmountCents(0, null, { allowPartial: true })).toMatchObject({ ok: false })
    expect(chargeAmountCents(10000, 12.5, { allowPartial: true })).toMatchObject({ ok: false })
  })
  test('platform fee is off by default and capped', () => {
    expect(platformFeeBps(undefined)).toBe(0)
    expect(platformFeeBps('abc')).toBe(0)
    expect(platformFeeBps('5000')).toBe(1000)
    expect(applicationFeeCents(10000, 0)).toBe(0)
    expect(applicationFeeCents(10001, 100)).toBe(100)
  })
  test('retry days', () => {
    expect(nextRetryAt(1, { retryDays: [3, 7] }, NOW)?.toISOString()).toBe('2026-11-15T15:00:00.000Z')
    expect(nextRetryAt(2, { retryDays: [3, 7] }, NOW)?.toISOString()).toBe('2026-11-19T15:00:00.000Z')
    expect(nextRetryAt(3, { retryDays: [3, 7] }, NOW)).toBeNull()
  })
})

describe('labels', () => {
  test('charge description, payment type, card label, expiry, account status', () => {
    expect(describeCharge({ payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } } }, 'pi_1')).toEqual({ method: 'card', brand: 'visa', last4: '4242', note: 'Paid online by Visa •••• 4242 (Stripe pi_1)' })
    expect(describeCharge({ payment_method_details: { type: 'us_bank_account', us_bank_account: { last4: '6789' } } }, 'pi_2').note).toBe('Paid online by bank •••• 6789 (Stripe pi_2)')
    expect(paymentTypeForInvoice('deposit')).toBe('deposit')
    expect(paymentTypeForInvoice('service')).toBe('other')
    expect(cardLabel({ brand: 'american_express', last4: '0005' })).toBe('American express •••• 0005')
    expect(cardExpired({ exp_month: 10, exp_year: 2026 }, NOW)).toBe(true)
    expect(cardExpired({ exp_month: 11, exp_year: 2026 }, NOW)).toBe(false)
    expect(accountStatusFrom({ charges_enabled: true })).toBe('active')
    expect(accountStatusFrom({ details_submitted: true })).toBe('restricted')
    expect(accountStatusFrom({})).toBe('onboarding')
    expect(attemptLabel({ kind: 'autopay', status: 'failed', method: 'card', card_brand: 'visa', card_last4: '4242' })).toBe('Automatic payment didn’t go through (Visa •••• 4242)')
    expect(attemptLabel({ kind: 'checkout', status: 'succeeded', method: 'card', card_brand: 'visa', card_last4: '4242' })).toBe('Paid by Visa •••• 4242')
  })
})

// --------------------------------------------------------------------------------------------------------------- flows

type Row = Record<string, unknown>

function seed(extra: Partial<Record<string, Row[]>> = {}) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = []
  const db = createFakeDb(
    {
      orgs: [
        { id: ORG, name: 'Acme Lawn', email: 'office@acme.test', timezone: 'America/Chicago', settings: { features: { onlinePayments: true, quickbooks: true } } },
        { id: OTHER, name: 'Other Co', timezone: 'America/Chicago', settings: { features: { onlinePayments: true } } } // QuickBooks off: no outbox rows,
      ],
      payment_accounts: [
        { id: 'pa1', org_id: ORG, account_id: ACCT, livemode: false, status: 'active', charges_enabled: true, payouts_enabled: true, details_submitted: true, disconnected_at: null, updated_at: NOW.toISOString() },
        { id: 'pa2', org_id: OTHER, account_id: 'acct_OTHER', livemode: false, status: 'active', charges_enabled: true, payouts_enabled: true, details_submitted: true, disconnected_at: null, updated_at: NOW.toISOString() },
      ],
      customers: [{ id: 'c1', org_id: ORG, name: 'Pat Doe', email: 'pat@example.com' }],
      production_jobs: [{ id: 'job1', org_id: ORG, job_number: '26-0100', customer_id: 'c1', address_text: '1 Oak St', sale_amount: 100, allow_close_with_balance: false, close_balance_by: null }],
      job_invoices: [
        { id: 'inv-svc', org_id: ORG, job_id: null, customer_id: 'c1', invoice_number: 'INV-26-00001', invoice_kind: 'service', status: 'sent', total_cents: 10000, tax_cents: 0 },
        { id: 'inv-dep', org_id: ORG, job_id: 'job1', customer_id: null, invoice_number: 'INV-26-0100-1', invoice_kind: 'deposit', status: 'sent', total_cents: 5000, tax_cents: 0 },
      ],
      job_invoice_items: [],
      invoice_payments: [],
      job_payments: [],
      online_payments: [],
      payment_links: [],
      stripe_webhook_events: [],
      customer_payment_methods: [],
      stripe_customers: [],
      integration_outbox: [],
      ...extra,
    },
    {
      relations: { job_invoices: { production_jobs: { table: 'production_jobs', fk: 'job_id' } } },
      onRpc: (name, args) => rpcCalls.push({ name, args }),
      rpc: {
        ...FAKE_PAYMENT_RPC,
        record_customer_invoice_payment: (args, t) => {
          const inv = t.job_invoices.find((r) => r.id === args.p_invoice && r.org_id === args.p_org && r.job_id == null)
          if (!inv) throw Object.assign(new Error('not found'), { code: 'P0002' })
          const applied = t.invoice_payments.filter((p) => p.invoice_id === inv.id).reduce((s, p) => s + Number(p.applied_cents), 0)
          const balance = Number(inv.total_cents) - applied
          const dup = args.p_idempotency_key ? t.job_payments.find((p) => p.org_id === args.p_org && p.job_id == null && p.idempotency_key === args.p_idempotency_key) : null
          if (dup) return { payment_id: dup.id, status: inv.status, balance_cents: balance, duplicate: true }
          if (Number(args.p_amount_cents) > balance) throw Object.assign(new Error('That is more than the balance due'), { code: '22023' })
          const pay = `pay-${t.job_payments.length + 1}`
          t.job_payments.push({ id: pay, job_id: null, org_id: args.p_org, customer_id: inv.customer_id, amount_cents: args.p_amount_cents, method: args.p_method, paid_at: args.p_paid_at, note: args.p_note, idempotency_key: args.p_idempotency_key ?? null })
          t.invoice_payments.push({ id: `ip-${pay}`, invoice_id: inv.id, job_payment_id: pay, applied_cents: args.p_amount_cents })
          inv.status = balance - Number(args.p_amount_cents) <= 0 ? 'paid' : 'partially_paid'
          return { payment_id: pay, status: inv.status, balance_cents: balance - Number(args.p_amount_cents), duplicate: false }
        },
        record_customer_invoice_refund: (args, t) => {
          const inv = t.job_invoices.find((r) => r.id === args.p_invoice && r.org_id === args.p_org && r.job_id == null)
          if (!inv) throw Object.assign(new Error('not found'), { code: 'P0002' })
          const dup = t.job_payments.find((p) => p.org_id === args.p_org && p.idempotency_key === args.p_idempotency_key)
          if (dup) return { payment_id: dup.id, duplicate: true }
          const unapply = args.p_unapply_cents == null ? Number(args.p_amount_cents) : Number(args.p_unapply_cents)
          const net = t.invoice_payments.filter((p) => p.invoice_id === inv.id).reduce((s2, p) => s2 + Number(p.applied_cents), 0)
          if (unapply < 0 || unapply > Number(args.p_amount_cents) || unapply > net) throw Object.assign(new Error('That is more than was paid on this invoice'), { code: '22023' })
          const pay = `ref-${t.job_payments.length + 1}`
          t.job_payments.push({ id: pay, job_id: null, org_id: args.p_org, amount_cents: -Number(args.p_amount_cents), idempotency_key: args.p_idempotency_key })
          if (unapply > 0) t.invoice_payments.push({ id: `ip-${pay}`, invoice_id: inv.id, job_payment_id: pay, applied_cents: -unapply })
          const after = net - unapply
          if (inv.status !== 'void') inv.status = after >= Number(inv.total_cents) ? 'paid' : after > 0 ? 'partially_paid' : 'sent'
          return { payment_id: pay, duplicate: false }
        },
        payment_link_take_attempt: (args, t) => {
          const l = t.payment_links.find((x) => x.id === args.p_link)
          if (!l) return false
          l.attempt_count = Number(l.attempt_count ?? 0) + 1
          return Number(l.attempt_count) <= Number(args.p_limit)
        },
      },
    }
  )
  // Postgres primary key on stripe_webhook_events.event_id (the fake only knows `id`).
  const client = db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }
  const realFrom = client.from.bind(client)
  client.from = (t: string) => {
    const b = realFrom(t)
    if (t !== 'stripe_webhook_events') return b
    const insert = b.insert
    return { ...b, insert: (...a: unknown[]) => (db.tables.stripe_webhook_events.some((e) => e.event_id === (a[0] as Row).event_id) ? Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate' } }) : insert(...a)) }
  }
  mockClient = db.client
  return { ...db, rpcCalls }
}

// ---- Stripe fixtures over fetch -----------------------------------------------------------------------------------------

type Call = { method: string; path: string; body: URLSearchParams; account: string | null; idem: string | null }
let calls: Call[] = []
let stripe: Record<string, (c: Call) => { status?: number; json: unknown }> = {}

const visaCharge = { id: 'ch_1', created: Math.floor(NOW.getTime() / 1000), payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } } }
const pi = (id: string, meta: Row, over: Row = {}) => ({ id, object: 'payment_intent', status: 'succeeded', currency: 'usd', amount: 10000, amount_received: 10000, livemode: false, created: visaCharge.created, metadata: meta, latest_charge: visaCharge, ...over })

beforeEach(() => {
  calls = []
  stripe = {}
  process.env.STRIPE_SECRET_KEY = 'sk_test_x'
  delete process.env.STRIPE_APPLICATION_FEE_BPS
  delete process.env.SMTP_HOST
  global.fetch = jest.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    const headers = (init?.headers ?? {}) as Record<string, string>
    const c: Call = { method: init?.method ?? 'GET', path: u.pathname, body: new URLSearchParams(init?.body ? String(init.body) : u.search.slice(1)), account: headers['Stripe-Account'] ?? null, idem: headers['Idempotency-Key'] ?? null }
    calls.push(c)
    const route = Object.keys(stripe).find((k) => `${c.method} ${c.path}`.startsWith(k))
    if (!route) return new Response(JSON.stringify({ error: { message: `no fixture for ${c.method} ${c.path}` } }), { status: 404 })
    const r = stripe[route](c)
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 })
  }) as unknown as typeof fetch
})

const event = (id: string, type: string, object: Row, account: string | null = ACCT) => ({ id, type, account, livemode: false, data: { object } })

describe('pay an invoice without a job (service plan) by card', () => {
  test('pay link → Checkout on the company account → webhook records once → refund comes back off the invoice', async () => {
    const d = seed()
    const op = await loadOnlinePayments(d.client as never, ORG)
    expect(op.ready).toBe(true)

    const link = await createPaymentLink(d.client as never, ORG, { kind: 'invoice', invoiceId: 'inv-svc' }, 'u1', NOW)
    const token = link.url.split('/pay/')[1]
    expect(link.url.startsWith('https://acme.crm.test/pay/')).toBe(true)
    expect(isWellFormedLinkToken(token)).toBe(true)
    expect(d.tables.payment_links[0].token_hash).not.toContain(token) // only the hash is stored
    const row = await resolvePaymentLink(d.client as never, token, NOW)
    expect(row?.org_id).toBe(ORG)

    stripe['POST /v1/checkout/sessions'] = () => ({ json: { id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' } })
    const out = await createInvoiceCheckout(d.client as never, op, row!, { companyName: 'Acme Lawn' }, { successUrl: 's', cancelUrl: 'c' }, NOW)
    expect(out).toEqual({ ok: true, url: 'https://checkout.stripe.com/c/cs_1' })
    const sent = calls[0]
    expect(sent.account).toBe(ACCT) // direct charge on the company's own account
    expect(sent.body.get('line_items[0][price_data][unit_amount]')).toBe('10000')
    expect(sent.body.getAll('payment_method_types[0]').concat(sent.body.getAll('payment_method_types[1]'))).toEqual(['card', 'us_bank_account'])
    expect(sent.body.get('payment_intent_data[metadata][crm_org_id]')).toBe(ORG)
    expect(sent.body.get('payment_intent_data[application_fee_amount]')).toBeNull() // platform fee off
    expect(Array.from(sent.body.keys()).some((k) => /surcharge|tip/.test(k))).toBe(false)
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'open', checkout_session_id: 'cs_1', amount_cents: 10000 })

    // A part payment is refused unless the company allows it.
    const part = await createInvoiceCheckout(d.client as never, op, row!, { amountCents: 5000, companyName: 'Acme Lawn' }, { successUrl: 's', cancelUrl: 'c' }, NOW)
    expect(part).toMatchObject({ ok: false, status: 400 })

    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc', online_payment_id: d.tables.online_payments[0].id, kind: 'checkout' }
    stripe['GET /v1/checkout/sessions/cs_1'] = () => ({ json: { id: 'cs_1', mode: 'payment', status: 'complete', payment_status: 'paid', metadata: meta, payment_intent: pi('pi_1', meta) } })
    const r1 = await handleStripeWebhookEvent(d.client as never, event('evt_1', 'checkout.session.completed', { id: 'cs_1', metadata: meta }), NOW)
    expect(r1.status).toBe(200)
    const payRpc = d.rpcCalls.filter((c) => c.name === 'record_customer_invoice_payment')
    expect(payRpc).toHaveLength(1)
    expect(payRpc[0].args).toMatchObject({ p_org: ORG, p_invoice: 'inv-svc', p_amount_cents: 10000, p_method: 'card', p_idempotency_key: 'stripe:pi_1', p_paid_at: '2026-11-12' })
    expect(String(payRpc[0].args.p_note)).toContain('Visa •••• 4242')
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-svc')?.status).toBe('paid')
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'succeeded', payment_intent_id: 'pi_1', job_payment_id: 'pay-1', method: 'card', card_last4: '4242' })

    // Same event again (Stripe retry) and another event for the same payment: nothing more is written.
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_1', 'checkout.session.completed', { id: 'cs_1', metadata: meta }), NOW)).body).toMatchObject({ duplicate: true })
    stripe['GET /v1/payment_intents/pi_1'] = () => ({ json: pi('pi_1', meta) })
    await handleStripeWebhookEvent(d.client as never, event('evt_2', 'payment_intent.succeeded', { id: 'pi_1', metadata: meta }), NOW)
    expect(d.rpcCalls.filter((c) => c.name === 'record_customer_invoice_payment')).toHaveLength(1)
    expect(d.tables.job_payments).toHaveLength(1)

    // Partial refund in Stripe → one negative payment, keyed by the refund id; replays add nothing.
    stripe['GET /v1/refunds'] = () => ({ json: { data: [{ id: 're_1', amount: 3000, status: 'succeeded', created: visaCharge.created }, { id: 're_2', amount: 500, status: 'pending', created: visaCharge.created }] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
    await handleStripeWebhookEvent(d.client as never, event('evt_3', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_1' }), NOW)
    await handleStripeWebhookEvent(d.client as never, event('evt_4', 'charge.refund.updated', { id: 're_1', payment_intent: 'pi_1' }), NOW)
    const refunds = d.rpcCalls.filter((c) => c.name === 'record_customer_invoice_refund')
    expect(refunds.map((r) => r.args.p_idempotency_key)).toEqual(['stripe-refund:re_1']) // the repeat sees it is already recorded
    expect(d.tables.job_payments.filter((p) => Number(p.amount_cents) < 0)).toHaveLength(1)
    expect(d.tables.invoice_payments.reduce((s, p) => s + Number(p.applied_cents), 0)).toBe(7000)
    expect(d.tables.online_payments[0].refunded_cents).toBe(3000)
  })

  test('a bank payment that is clearing blocks a second payment of the same balance', async () => {
    const d = seed()
    const op = await loadOnlinePayments(d.client as never, ORG)
    const link = await createPaymentLink(d.client as never, ORG, { kind: 'invoice', invoiceId: 'inv-svc' }, null, NOW)
    const row = await resolvePaymentLink(d.client as never, link.url.split('/pay/')[1], NOW)
    stripe['POST /v1/checkout/sessions'] = () => ({ json: { id: 'cs_ach', url: 'https://checkout.stripe.com/c/cs_ach' } })
    await createInvoiceCheckout(d.client as never, op, row!, { companyName: 'Acme' }, { successUrl: 's', cancelUrl: 'c' }, NOW)
    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc', online_payment_id: d.tables.online_payments[0].id }
    const bank = { id: 'ch_b', created: visaCharge.created, payment_method_details: { type: 'us_bank_account', us_bank_account: { last4: '6789' } } }
    stripe['GET /v1/checkout/sessions/cs_ach'] = () => ({ json: { id: 'cs_ach', mode: 'payment', status: 'complete', payment_status: 'unpaid', metadata: meta, payment_intent: pi('pi_ach', meta, { status: 'processing', amount_received: 0, latest_charge: bank }) } })
    await handleStripeWebhookEvent(d.client as never, event('evt_ach', 'checkout.session.completed', { id: 'cs_ach', metadata: meta }), NOW)
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'processing', method: 'ach' })
    expect(d.tables.job_payments).toHaveLength(0) // nothing is recorded until the bank says it cleared
    const again = await createInvoiceCheckout(d.client as never, op, row!, { companyName: 'Acme' }, { successUrl: 's', cancelUrl: 'c' }, NOW)
    expect(again).toEqual({ ok: false, status: 409, error: 'A bank payment for this invoice is already on its way' })

    // It bounces: the invoice stays open, the attempt reads failed.
    stripe['GET /v1/payment_intents/pi_ach'] = () => ({ json: pi('pi_ach', meta, { status: 'requires_payment_method', amount_received: 0, last_payment_error: { code: 'insufficient_funds', message: 'Insufficient funds' } }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_ach2', 'payment_intent.payment_failed', { id: 'pi_ach', metadata: meta }), NOW)
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'failed', failure_code: 'insufficient_funds' })
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-svc')?.status).toBe('sent')
  })
})

describe('deposit on a job invoice', () => {
  test('goes through the one job payment writer (job payment + outbox) and onto the invoice', async () => {
    const d = seed()
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep', kind: 'checkout' }
    stripe['GET /v1/payment_intents/pi_dep'] = () => ({ json: pi('pi_dep', meta, { amount: 5000, amount_received: 5000 }) })
    const r = await handleStripeWebhookEvent(d.client as never, event('evt_dep', 'payment_intent.succeeded', { id: 'pi_dep', metadata: meta }), NOW)
    expect(r.status).toBe(200)
    expect(d.tables.job_payments).toEqual([
      expect.objectContaining({ job_id: 'job1', amount_cents: 5000, payment_type: 'deposit', method: 'card', payer: 'homeowner', idempotency_key: 'stripe:pi_dep', created_by: null }),
    ])
    // Payment + its QuickBooks outbox row are written together (one SQL transaction: record_job_payment).
    expect(d.tables.integration_outbox).toEqual([expect.objectContaining({ event_type: 'payment.recorded', entity_id: d.tables.job_payments[0].id })])
    expect(d.tables.invoice_payments).toEqual([expect.objectContaining({ invoice_id: 'inv-dep', applied_cents: 5000 })])
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-dep')?.status).toBe('paid')

    // Refunded in full: a negative job payment and a negative application re-open the invoice; nothing is deleted.
    stripe['GET /v1/refunds'] = () => ({ json: { data: [{ id: 're_dep', amount: 5000, status: 'succeeded', created: visaCharge.created }] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
    await handleStripeWebhookEvent(d.client as never, event('evt_dep_r', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_dep' }), NOW)
    expect(d.tables.job_payments.map((p) => p.amount_cents)).toEqual([5000, -5000])
    expect(d.tables.invoice_payments.map((p) => p.applied_cents)).toEqual([5000, -5000])
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-dep')?.status).toBe('sent')
    // A refund is its own QuickBooks event, never a negative payment.recorded.
    expect(d.tables.integration_outbox.map((o) => o.event_type)).toEqual(['payment.recorded', 'payment.refunded'])
  })

  test('money that can no longer go on its invoice is kept and flagged, never lost', async () => {
    const d = seed()
    d.tables.invoice_payments.push({ id: 'cash', invoice_id: 'inv-dep', job_payment_id: 'jp-cash', applied_cents: 5000 })
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_late'] = () => ({ json: pi('pi_late', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_late', 'payment_intent.succeeded', { id: 'pi_late', metadata: meta }), NOW)
    expect(d.tables.job_payments).toHaveLength(1) // counts on the job
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'needs_review', job_payment_id: d.tables.job_payments[0].id })
  })
})

describe('one company, one account', () => {
  test("an event from company A's account naming company B is ignored", async () => {
    const d = seed()
    const meta = { crm_org_id: OTHER, invoice_id: 'inv-svc' }
    stripe['GET /v1/payment_intents/pi_x'] = () => ({ json: pi('pi_x', meta) })
    await handleStripeWebhookEvent(d.client as never, event('evt_x', 'payment_intent.succeeded', { id: 'pi_x', metadata: { crm_org_id: ORG } }), NOW)
    expect(d.tables.job_payments).toHaveLength(0)
    expect(d.rpcCalls).toHaveLength(0)
  })
  test("company B's account cannot pay company A's invoice", async () => {
    const d = seed()
    const meta = { crm_org_id: OTHER, invoice_id: 'inv-svc' }
    stripe['GET /v1/payment_intents/pi_y'] = () => ({ json: pi('pi_y', meta) })
    await handleStripeWebhookEvent(d.client as never, event('evt_y', 'payment_intent.succeeded', { id: 'pi_y', metadata: { crm_org_id: OTHER } }, 'acct_OTHER'), NOW)
    expect(d.tables.job_payments).toHaveLength(0)
    expect(d.rpcCalls).toHaveLength(0)
  })
  test("the company's other Stripe sales (no CRM metadata) are skipped without reading Stripe", async () => {
    const d = seed()
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_shop', 'payment_intent.succeeded', { id: 'pi_shop', metadata: {} }), NOW)).body).toMatchObject({ ignored: true })
    expect(calls).toHaveLength(0)
  })
  test('unknown accounts and platform events are acknowledged and ignored', async () => {
    const d = seed()
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_u', 'payment_intent.succeeded', { id: 'pi_1' }, 'acct_NOBODY'), NOW)).body).toMatchObject({ ignored: true })
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_p', 'payment_intent.succeeded', { id: 'pi_1' }, null), NOW)).body).toMatchObject({ ignored: true })
    expect(calls).toHaveLength(0)
  })
  test('the company disconnecting in Stripe marks the account disconnected', async () => {
    const d = seed()
    await handleStripeWebhookEvent(d.client as never, event('evt_d', 'account.application.deauthorized', { id: 'ca_1' }), NOW)
    expect(d.tables.payment_accounts[0].status).toBe('disconnected')
    expect((await loadOnlinePayments(d.client as never, ORG)).ready).toBe(false)
  })
})

describe('webhook route', () => {
  test('refuses a missing / bad signature and needs the secret', async () => {
    seed()
    const body = JSON.stringify(event('evt_r', 'payment_intent.succeeded', { id: 'pi_1' }))
    delete process.env.STRIPE_WEBHOOK_SECRET
    expect((await webhookPOST(new Request('https://x/api/webhooks/stripe', { method: 'POST', body }))).status).toBe(503)
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_route'
    expect((await webhookPOST(new Request('https://x/api/webhooks/stripe', { method: 'POST', body }))).status).toBe(400)
    const bad = `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`
    expect((await webhookPOST(new Request('https://x/api/webhooks/stripe', { method: 'POST', body, headers: { 'stripe-signature': bad } }))).status).toBe(400)
    const t = Math.floor(Date.now() / 1000)
    const good = `t=${t},v1=${createHmac('sha256', 'whsec_route').update(`${t}.${body}`).digest('hex')}`
    stripe['GET /v1/payment_intents/pi_1'] = () => ({ json: pi('pi_1', { crm_org_id: OTHER }) })
    expect((await webhookPOST(new Request('https://x/api/webhooks/stripe', { method: 'POST', body, headers: { 'stripe-signature': good } }))).status).toBe(200)
  })
})

describe('autopay for service invoices', () => {
  const card = { id: 'pm-row', org_id: ORG, customer_id: 'c1', account_id: ACCT, stripe_customer_id: 'cus_1', payment_method_id: 'pm_1', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, autopay: true, consent_at: NOW.toISOString(), removed_at: null }

  test('charges the card on file off-session, once per attempt, and records it', async () => {
    const d = seed({ customer_payment_methods: [card] })
    const op = await loadOnlinePayments(d.client as never, ORG)
    stripe['POST /v1/payment_intents'] = (c) => ({ json: pi('pi_auto', { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'autopay', online_payment_id: c.body.get('metadata[online_payment_id]') }) })
    const out = await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)
    expect(out).toEqual({ charged: true, outcome: 'recorded' })
    expect(calls[0]).toMatchObject({ account: ACCT, idem: 'autopay:inv-svc:1' })
    expect(calls[0].body.get('off_session')).toBe('true')
    expect(calls[0].body.get('confirm')).toBe('true')
    expect(calls[0].body.get('payment_method')).toBe('pm_1')
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-svc')?.status).toBe('paid')
    // Paid: nothing left to charge.
    expect(await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)).toMatchObject({ charged: false })
  })

  test('a decline leaves the invoice open, schedules the retry, and the retry is attempt 2', async () => {
    const d = seed({ customer_payment_methods: [card] })
    const op = await loadOnlinePayments(d.client as never, ORG)
    stripe['POST /v1/payment_intents'] = () => ({ status: 402, json: { error: { type: 'card_error', code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.', payment_intent: { id: 'pi_dec' } } } })
    const out = await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)
    expect(out).toEqual({ charged: true, outcome: 'failed' })
    expect(d.tables.online_payments[0]).toMatchObject({ kind: 'autopay', status: 'failed', attempt: 1, failure_code: 'insufficient_funds', payment_intent_id: 'pi_dec', next_retry_at: '2026-11-15T15:00:00.000Z' })
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-svc')?.status).toBe('sent')

    expect(await runAutopayRetries(d.client as never, ORG, NOW)).toEqual({ tried: 0 }) // not due yet
    stripe['POST /v1/payment_intents'] = (c) => ({ json: pi('pi_retry', { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'autopay', online_payment_id: c.body.get('metadata[online_payment_id]') }) })
    const later = new Date('2026-11-15T16:00:00Z')
    expect(await runAutopayRetries(d.client as never, ORG, later)).toEqual({ tried: 1 })
    expect(calls[calls.length - 1].idem).toBe('autopay:inv-svc:2')
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-svc')?.status).toBe('paid')
    expect(await runAutopayRetries(d.client as never, ORG, new Date('2026-11-30T16:00:00Z'))).toEqual({ tried: 0 })
  })

  test('no card, autopay off, expired card or a job invoice → no charge', async () => {
    const d = seed({ customer_payment_methods: [{ ...card, exp_year: 2025 }] })
    const op = await loadOnlinePayments(d.client as never, ORG)
    expect(await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)).toEqual({ charged: false, reason: 'card expired' })
    expect(await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-dep', null, NOW)).toEqual({ charged: false, reason: 'not a service invoice' })
    expect(await chargeInvoiceAutopay(d.client as never, { ...op, settings: { ...op.settings, autopay: false } }, ORG, 'inv-svc', null, NOW)).toEqual({ charged: false, reason: 'off' })
    expect(calls).toHaveLength(0)
  })
})


// ------------------------------------------------------------------------------------------- money review (2026-11-12)

describe('review: the webhook is never "done" unless the payment is recorded', () => {
  test('a payment being recorded elsewhere → 409 (Stripe retries), the event stays unprocessed; the retry records it', async () => {
    const d = seed({ online_payments: [{ id: 'op1', org_id: ORG, account_id: ACCT, kind: 'checkout', invoice_id: 'inv-svc', customer_id: 'c1', checkout_session_id: 'cs_b', payment_intent_id: 'pi_b', amount_cents: 10000, status: 'open', job_payment_id: null, refunded_cents: 0, attempt: 1, recording_at: NOW.toISOString() }] })
    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc', online_payment_id: 'op1' }
    stripe['GET /v1/payment_intents/pi_b'] = () => ({ json: pi('pi_b', meta) })
    const busy = await handleStripeWebhookEvent(d.client as never, event('evt_b', 'payment_intent.succeeded', { id: 'pi_b', metadata: meta }), NOW)
    expect(busy.status).toBe(409)
    expect(d.tables.stripe_webhook_events[0]).toMatchObject({ event_id: 'evt_b', status: 'failed' })
    expect(d.tables.job_payments).toHaveLength(0)
    // The other recorder died (lease expired): Stripe's retry of the SAME event records it, once.
    d.tables.online_payments[0].recording_at = new Date(NOW.getTime() - 5 * 60_000).toISOString()
    const later = await handleStripeWebhookEvent(d.client as never, event('evt_b', 'payment_intent.succeeded', { id: 'pi_b', metadata: meta }), new Date(NOW.getTime() + 3 * 60_000))
    expect(later.status).toBe(200)
    expect(d.tables.job_payments).toHaveLength(1)
    expect(d.tables.stripe_webhook_events[0].status).toBe('done')
  })

  test('a payment in another currency is never recorded; it is flagged for the office', async () => {
    const d = seed()
    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc' }
    stripe['GET /v1/payment_intents/pi_eur'] = () => ({ json: pi('pi_eur', meta, { currency: 'eur' }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_eur', 'payment_intent.succeeded', { id: 'pi_eur', metadata: meta }), NOW)
    expect(d.tables.job_payments).toHaveLength(0)
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'needs_review' })
    expect(String(d.tables.online_payments[0].review_reason)).toContain('EUR')
  })
})

describe('review: autopay never charges twice', () => {
  const card = { id: 'pm-row', org_id: ORG, customer_id: 'c1', account_id: ACCT, stripe_customer_id: 'cus_1', payment_method_id: 'pm_1', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, autopay: true, consent_at: NOW.toISOString(), removed_at: null }

  test('no answer from Stripe → the attempt stays open; next time Stripe is asked first, then the SAME key is re-sent', async () => {
    const d = seed({ customer_payment_methods: [card] })
    const op = await loadOnlinePayments(d.client as never, ORG)
    stripe['POST /v1/payment_intents'] = () => {
      throw new Error('socket hang up')
    }
    await expect(chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)).rejects.toThrow('socket hang up')
    expect(d.tables.online_payments).toHaveLength(1)
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'open', attempt: 1 })

    stripe['GET /v1/payment_intents/search'] = () => ({ json: { data: [] } })
    stripe['POST /v1/payment_intents'] = (c) => ({ json: pi('pi_same', { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'autopay', online_payment_id: c.body.get('metadata[online_payment_id]') }) })
    const out = await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, new Date(NOW.getTime() + 60_000))
    expect(out).toEqual({ charged: true, outcome: 'recorded' })
    const posts = calls.filter((c) => c.method === 'POST' && c.path === '/v1/payment_intents')
    expect(posts.map((c) => c.idem)).toEqual(['autopay:inv-svc:1', 'autopay:inv-svc:1'])
    expect(posts[1].body.get('amount')).toBe(posts[0].body.get('amount'))
    expect(calls.some((c) => c.path === '/v1/payment_intents/search' && c.body.get('query') === `metadata['online_payment_id']:'${d.tables.online_payments[0].id}'`)).toBe(true)
    expect(d.tables.online_payments).toHaveLength(1)
    expect(d.tables.job_payments).toHaveLength(1)
  })

  test('if Stripe did charge before the answer was lost, the morning cron finds it and records it without a new charge', async () => {
    const d = seed({ customer_payment_methods: [card], online_payments: [{ id: 'op-lost', org_id: ORG, account_id: ACCT, kind: 'autopay', invoice_id: 'inv-svc', customer_id: 'c1', amount_cents: 10000, application_fee_cents: 0, status: 'open', job_payment_id: null, payment_intent_id: null, refunded_cents: 0, attempt: 1, recording_at: null, created_at: new Date(NOW.getTime() - 3600_000).toISOString() }] })
    stripe['GET /v1/payment_intents/search'] = () => ({ json: { data: [{ id: 'pi_lost' }] } })
    stripe['GET /v1/payment_intents/pi_lost'] = () => ({ json: pi('pi_lost', { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'autopay', online_payment_id: 'op-lost' }) })
    await runAutopayRetries(d.client as never, ORG, NOW)
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'succeeded', payment_intent_id: 'pi_lost' })
    expect(d.tables.job_payments).toHaveLength(1)
  })
})

describe('review: refunds and disputes', () => {
  test('pure: an overpayment is given back first; a refund never takes back more than the payment applied', () => {
    expect(refundTakeBack(6000, 5000, 0, 1000)).toBe(0) // the extra $10 back
    expect(refundTakeBack(6000, 5000, 1000, 2000)).toBe(2000)
    expect(refundTakeBack(6000, 5000, 3000, 9999)).toBe(3000) // capped at what is left applied
    expect(refundTakeBack(10000, 10000, 0, 3000)).toBe(3000)
    expect(refundTakeBack(10000, 0, 0, 3000)).toBe(0) // never applied → never re-opens
  })

  test('overpaid deposit: refunding the extra leaves the invoice paid; a repeat changes nothing', async () => {
    const d = seed()
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_over'] = () => ({ json: pi('pi_over', meta, { amount: 6000, amount_received: 6000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_over', 'payment_intent.succeeded', { id: 'pi_over', metadata: meta }), NOW)
    expect(d.tables.invoice_payments.map((p) => p.applied_cents)).toEqual([5000])
    stripe['GET /v1/refunds'] = () => ({ json: { data: [{ id: 're_extra', amount: 1000, status: 'succeeded', created: visaCharge.created }] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
    await handleStripeWebhookEvent(d.client as never, event('evt_over_r', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_over' }), NOW)
    await handleStripeWebhookEvent(d.client as never, event('evt_over_r2', 'charge.refund.updated', { id: 're_extra', payment_intent: 'pi_over' }), NOW)
    expect(d.tables.job_payments.map((p) => p.amount_cents)).toEqual([6000, -1000])
    expect(d.tables.invoice_payments.map((p) => p.applied_cents)).toEqual([5000])
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-dep')?.status).toBe('paid')
  })

  test('the invoice was voided with the card money kept on the job, then put on another invoice: later refunds come off the new one', async () => {
    const { applyPaymentToInvoice, voidInvoice } = await import('@/lib/invoices')
    const d = seed()
    d.tables.job_invoices.push({ id: 'inv-new', org_id: ORG, job_id: 'job1', customer_id: null, invoice_number: 'INV-26-0100-2', invoice_kind: 'standard', status: 'sent', total_cents: 4000, tax_cents: 0 }, { id: 'inv-old-kept', org_id: ORG, job_id: 'job1', customer_id: null, invoice_number: 'INV-26-0100-3', invoice_kind: 'deposit', status: 'sent', total_cents: 6000, tax_cents: 0 })
    const meta = { crm_org_id: ORG, invoice_id: 'inv-old-kept' }
    stripe['GET /v1/payment_intents/pi_mv'] = () => ({ json: pi('pi_mv', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_mv', 'payment_intent.succeeded', { id: 'pi_mv', metadata: meta }), NOW)
    const refunds: Row[] = []
    stripe['GET /v1/refunds'] = () => ({ json: { data: refunds } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
    const refund = async (id: string, amount: number) => {
      refunds.push({ id, amount, status: 'succeeded', created: visaCharge.created + refunds.length })
      await handleStripeWebhookEvent(d.client as never, event(`evt_${id}`, 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_mv' }), NOW)
    }
    const on = (id: string) => d.tables.invoice_payments.filter((x) => x.invoice_id === id).reduce((t, x) => t + Number(x.applied_cents), 0)
    // $10 back while it is still on its own invoice, then the void keeps the other $40 on the job
    await refund('re_a', 1000)
    expect(on('inv-old-kept')).toBe(4000)
    await voidInvoice(d.client as never, 'inv-old-kept', 'wrong invoice', { releaseCents: 4000 })
    const pay = String(d.tables.job_payments[0].id)
    // the refunded $10 can't come back to life on the new invoice
    await expect(applyPaymentToInvoice(d.client as never, ORG, 'inv-new', pay, 5000)).rejects.toThrow('Only $40.00')
    await applyPaymentToInvoice(d.client as never, ORG, 'inv-new', pay, 4000)
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-new')?.status).toBe('paid')
    await refund('re_b', 1500)
    await handleStripeWebhookEvent(d.client as never, event('evt_replay', 'charge.refund.updated', { id: 're_b', payment_intent: 'pi_mv' }), NOW)
    expect([on('inv-new'), on('inv-old-kept'), d.tables.job_invoices.find((i) => i.id === 'inv-new')?.status]).toEqual([2500, 0, 'partially_paid'])
    await refund('re_c', 2500)
    expect([on('inv-new'), d.tables.job_invoices.find((i) => i.id === 'inv-new')?.status, d.tables.job_invoices.find((i) => i.id === 'inv-old-kept')?.status]).toEqual([0, 'sent', 'void'])
    expect(d.tables.job_payments.reduce((t, p) => t + Number(p.amount_cents), 0)).toBe(0)
  })

  test('paid in full by card on the wrong invoice, moved, then refunded: the refund comes off the new invoice; the totals are set before the rows', async () => {
    const { applyPaymentToInvoice, voidInvoice } = await import('@/lib/invoices')
    const d = seed()
    d.tables.job_invoices.push({ id: 'inv-new', org_id: ORG, job_id: 'job1', customer_id: null, invoice_number: 'INV-26-0100-2', invoice_kind: 'standard', status: 'sent', total_cents: 9000, tax_cents: 0 })
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_full'] = () => ({ json: pi('pi_full', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_full', 'payment_intent.succeeded', { id: 'pi_full', metadata: meta }), NOW)
    const st = (id: string) => d.tables.job_invoices.find((i) => i.id === id)?.status
    expect(st('inv-dep')).toBe('paid')
    await voidInvoice(d.client as never, 'inv-dep', 'wrong invoice', { releaseCents: 5000 })
    await applyPaymentToInvoice(d.client as never, ORG, 'inv-new', String(d.tables.job_payments[0].id), 5000)
    stripe['GET /v1/refunds'] = () => ({ json: { data: [{ id: 're_f', amount: 5000, status: 'succeeded', created: visaCharge.created }] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
    const client = d.client as unknown as { rpc: (n: string, a: Row) => unknown }
    const real = client.rpc.bind(client)
    const refundedAtWrite: unknown[] = []
    client.rpc = (n, a) => { if (n === 'record_job_payment') refundedAtWrite.push(d.tables.online_payments[0].refunded_cents); return real(n, a) }
    await handleStripeWebhookEvent(d.client as never, event('evt_full_r', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_full' }), NOW)
    expect(refundedAtWrite).toEqual([5000])
    expect([st('inv-new'), st('inv-dep')]).toEqual(['sent', 'void'])
    expect(d.tables.job_payments.map((p) => p.amount_cents)).toEqual([5000, -5000])
  })

  test('refunded while it waits on the job, on no invoice: the job total drops and it can go on nothing', async () => {
    const { applyPaymentToInvoice, voidInvoice } = await import('@/lib/invoices')
    const d = seed()
    d.tables.job_invoices.find((i) => i.id === 'inv-dep')!.total_cents = 6000
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_w'] = () => ({ json: pi('pi_w', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_w', 'payment_intent.succeeded', { id: 'pi_w', metadata: meta }), NOW)
    await voidInvoice(d.client as never, 'inv-dep', 'wrong invoice', { releaseCents: 5000 })
    d.tables.job_invoices.push({ id: 'inv-new', org_id: ORG, job_id: 'job1', customer_id: null, invoice_number: 'INV-26-0100-2', invoice_kind: 'standard', status: 'sent', total_cents: 5000, tax_cents: 0 })
    stripe['GET /v1/refunds'] = () => ({ json: { data: [{ id: 're_w', amount: 5000, status: 'succeeded', created: visaCharge.created }] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
    await handleStripeWebhookEvent(d.client as never, event('evt_w_r', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_w' }), NOW)
    expect(d.tables.job_payments.map((p) => p.amount_cents)).toEqual([5000, -5000])
    await expect(applyPaymentToInvoice(d.client as never, ORG, 'inv-new', String(d.tables.job_payments[0].id), 5000)).rejects.toThrow('undone or refunded')
  })

  test('lost dispute: a negative payment (outbox payment.disputed), the invoice re-opens, the job is no longer paid in full', async () => {
    const d = seed()
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_dp'] = () => ({ json: pi('pi_dp', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_dp', 'payment_intent.succeeded', { id: 'pi_dp', metadata: meta }), NOW)
    stripe['GET /v1/refunds'] = () => ({ json: { data: [] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [{ id: 'dp_1', amount: 5000, status: 'lost', created: visaCharge.created + 10 }] } })
    // Won: nothing recorded.
    await handleStripeWebhookEvent(d.client as never, event('evt_won', 'charge.dispute.closed', { id: 'dp_0', status: 'won', amount: 5000, payment_intent: 'pi_dp' }), NOW)
    expect(d.tables.job_payments).toHaveLength(1)
    await handleStripeWebhookEvent(d.client as never, event('evt_lost', 'charge.dispute.closed', { id: 'dp_1', status: 'lost', amount: 5000, payment_intent: 'pi_dp' }), NOW)
    expect(d.tables.job_payments.map((p) => [p.amount_cents, p.idempotency_key])).toEqual([[5000, 'stripe:pi_dp'], [-5000, 'stripe-dispute:dp_1']])
    expect(d.tables.integration_outbox.map((o) => o.event_type)).toEqual(['payment.recorded', 'payment.disputed'])
    expect(d.tables.job_invoices.find((i) => i.id === 'inv-dep')?.status).toBe('sent')
    expect(d.tables.online_payments[0].disputed_cents).toBe(5000)
    const { evaluateJobCollection } = await import('@/lib/job-collection')
    expect(evaluateJobCollection({ saleAmount: 50, payments: d.tables.job_payments as never }).paidInFull).toBe(false)
  })

  test('a lost outbox row is re-queued when the same payment is recorded again', async () => {
    const d = seed()
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_q'] = () => ({ json: pi('pi_q', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_q', 'payment_intent.succeeded', { id: 'pi_q', metadata: meta }), NOW)
    d.tables.integration_outbox.length = 0
    d.tables.online_payments[0].job_payment_id = null // as if the recorder died after the payment, before linking it
    await handleStripeWebhookEvent(d.client as never, event('evt_q2', 'payment_intent.succeeded', { id: 'pi_q', metadata: meta }), NOW)
    expect(d.tables.job_payments).toHaveLength(1)
    expect(d.tables.integration_outbox).toEqual([expect.objectContaining({ event_type: 'payment.recorded' })])
  })
})

describe('review: rate limits and cross-site writes', () => {
  test('a pay link opens at most 10 Stripe pages per 15 minutes', async () => {
    const d = seed()
    const link = await createPaymentLink(d.client as never, ORG, { kind: 'invoice', invoiceId: 'inv-svc' }, null, new Date())
    const token = link.url.split('/pay/')[1]
    let n = 0
    stripe['POST /v1/checkout/sessions'] = () => ({ json: { id: `cs_r${++n}`, url: `https://checkout.stripe.com/c/cs_r${n}` } })
    stripe['POST /v1/checkout/sessions/'] = () => ({ json: {} })
    const tap = (ip: string) => payPOST(new Request(`https://acme.crm.test/api/pay/${token}`, { method: 'POST', body: '{}', headers: { 'x-forwarded-for': ip } }), { params: { token } })
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) statuses.push((await tap(`10.0.0.${i}`)).status)
    expect(statuses.slice(0, 10).every((x) => x === 200)).toBe(true)
    expect(statuses[10]).toBe(429)
  })
  test('one address can not hammer many links', async () => {
    seed()
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) statuses.push((await payPOST(new Request('https://acme.crm.test/api/pay/x', { method: 'POST', body: '{}', headers: { 'x-forwarded-for': '203.0.113.9' } }), { params: { token: 'not-a-real-token-not-a-real-token-xx' } })).status)
    expect(statuses[29]).toBe(404)
    expect(statuses[30]).toBe(429)
  })
  test('staff links: at most 20 per invoice per hour', async () => {
    const d = seed()
    for (let i = 0; i < 20; i++) d.tables.payment_links.push({ id: `l${i}`, org_id: ORG, kind: 'invoice', invoice_id: 'inv-svc', created_at: new Date(NOW.getTime() - 60_000).toISOString() })
    expect(await tooManyLinks(d.client as never, ORG, { invoiceId: 'inv-svc' }, NOW)).toBe(true)
    expect(await tooManyLinks(d.client as never, ORG, { invoiceId: 'inv-dep' }, NOW)).toBe(false)
  })
  test('a write from another site is refused before anything runs; same-site and non-browser are allowed', async () => {
    const req = (h: Record<string, string>) => new Request('https://acme.crm.test/api/admin/online-payments', { method: 'POST', headers: { host: 'acme.crm.test', ...h } })
    expect(crossSiteWrite(req({ origin: 'https://evil.example' }))).toBe(true)
    expect(crossSiteWrite(req({ 'sec-fetch-site': 'cross-site' }))).toBe(true)
    expect(crossSiteWrite(req({ origin: 'https://acme.crm.test' }))).toBe(false)
    expect(crossSiteWrite(req({}))).toBe(false)
    // the portal's no-referrer pages post with Origin: null; the browser says same-origin → allowed
    expect(crossSiteWrite(req({ origin: 'null', 'sec-fetch-site': 'same-origin' }))).toBe(false)
    // Origin: null with no same-origin signal (a saved file, a sandboxed frame) stays refused
    expect(crossSiteWrite(req({ origin: 'null' }))).toBe(true)
    // another company's address (same site, different host) stays refused
    expect(crossSiteWrite(req({ origin: 'https://other.crm.test', 'sec-fetch-site': 'same-site' }))).toBe(true)
    seed()
    const res = await adminPOST(new Request('https://acme.crm.test/api/admin/online-payments', { method: 'POST', headers: { host: 'acme.crm.test', origin: 'https://evil.example' }, body: JSON.stringify({ action: 'connect' }) }))
    expect(res.status).toBe(403)
    expect(calls).toHaveLength(0)
  })
  test('the onboarding refresh link changes nothing (it only sends the owner back to Settings)', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../app/api/admin/online-payments/onboarding/route.ts'), 'utf8') as string
    expect(src).not.toMatch(/startOnboarding|stripeRequest|insert\(|update\(/)
    expect(src).toMatch(/payments=resume/)
  })
})


// ------------------------------------------------------------------------------------------- second review (2026-11-12)

describe('second review', () => {
  const card = { id: 'pm-row', org_id: ORG, customer_id: 'c1', account_id: ACCT, stripe_customer_id: 'cus_1', payment_method_id: 'pm_1', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, autopay: true, consent_at: NOW.toISOString(), removed_at: null }

  test('pure: only "no answer" keeps an attempt open', () => {
    expect(noAnswer(new Error('socket hang up'))).toBe(true)
    expect(noAnswer(new StripeApiError(500, null, 'x'))).toBe(true)
    expect(noAnswer(new StripeApiError(409, { error: { type: 'idempotency_error' } }, 'x'))).toBe(true)
    expect(noAnswer(new StripeApiError(429, null, 'x'))).toBe(true)
    expect(noAnswer(new StripeApiError(400, { error: { code: 'resource_missing' } }, 'x'))).toBe(false)
    expect(noAnswer(new StripeApiError(402, { error: { type: 'card_error' } }, 'x'))).toBe(false)
  })

  test('card removed at Stripe (400 resource_missing): the attempt FAILS normally — retry scheduled, the next one is a new attempt', async () => {
    const d = seed({ customer_payment_methods: [card] })
    const op = await loadOnlinePayments(d.client as never, ORG)
    stripe['POST /v1/payment_intents'] = () => ({ status: 400, json: { error: { type: 'invalid_request_error', code: 'resource_missing', param: 'payment_method', message: "No such PaymentMethod: 'pm_1'" } } })
    expect(await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)).toEqual({ charged: true, outcome: 'failed' })
    expect(d.tables.online_payments[0]).toMatchObject({ status: 'failed', failure_code: 'resource_missing', attempt: 1, next_retry_at: '2026-11-15T15:00:00.000Z' })
    // The retry day: a NEW attempt (2) with its own key.
    stripe['POST /v1/payment_intents'] = (c) => ({ json: pi('pi_new', { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'autopay', online_payment_id: c.body.get('metadata[online_payment_id]') }) })
    await runAutopayRetries(d.client as never, ORG, new Date('2026-11-15T16:00:00Z'))
    expect(d.tables.online_payments.map((r) => [r.attempt, r.status])).toEqual([[1, 'failed'], [2, 'succeeded']])
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.idem)).toEqual(['autopay:inv-svc:1', 'autopay:inv-svc:2'])
  })

  test("an unanswered attempt is re-sent in ITS saved currency, even if the company's setting changed since", async () => {
    const d = seed({ customer_payment_methods: [card], online_payments: [{ id: 'op-cur', org_id: ORG, account_id: ACCT, kind: 'autopay', invoice_id: 'inv-svc', customer_id: 'c1', amount_cents: 10000, application_fee_cents: 0, currency: 'usd', status: 'open', job_payment_id: null, payment_intent_id: null, refunded_cents: 0, attempt: 1, recording_at: null, created_at: NOW.toISOString() }] })
    d.tables.orgs[0].settings = { features: { onlinePayments: true }, onlinePayments: { currency: 'cad' } }
    const op = await loadOnlinePayments(d.client as never, ORG)
    expect(op.settings.currency).toBe('cad')
    stripe['GET /v1/payment_intents/search'] = () => ({ json: { data: [] } })
    stripe['POST /v1/payment_intents'] = (c) => ({ json: pi('pi_cur', { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'autopay', online_payment_id: c.body.get('metadata[online_payment_id]') }) })
    await chargeInvoiceAutopay(d.client as never, op, ORG, 'inv-svc', null, NOW)
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.body.get('currency')).toBe('usd')
    expect(post.idem).toBe('autopay:inv-svc:1')
    expect(d.tables.job_payments).toHaveLength(1) // recorded: the payment matches the attempt's currency
  })

  test('refunds learned about out of order give the same invoice as in order', async () => {
    const run = async (first: Row[], then: Row[]) => {
      const d = seed()
      const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
      stripe['GET /v1/payment_intents/pi_ooo'] = () => ({ json: pi('pi_ooo', meta, { amount: 6000, amount_received: 6000 }) })
      await handleStripeWebhookEvent(d.client as never, event('evt_ooo', 'payment_intent.succeeded', { id: 'pi_ooo', metadata: meta }), NOW)
      stripe['GET /v1/disputes'] = () => ({ json: { data: [] } })
      stripe['GET /v1/refunds'] = () => ({ json: { data: first } })
      await handleStripeWebhookEvent(d.client as never, event('evt_r1', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_ooo' }), NOW)
      stripe['GET /v1/refunds'] = () => ({ json: { data: then } })
      await handleStripeWebhookEvent(d.client as never, event('evt_r2', 'charge.refunded', { id: 'ch_1', payment_intent: 'pi_ooo' }), NOW)
      return { net: d.tables.invoice_payments.reduce((t, x) => t + Number(x.applied_cents), 0), money: d.tables.job_payments.reduce((t, x) => t + Number(x.amount_cents), 0), status: d.tables.job_invoices.find((i) => i.id === 'inv-dep')?.status }
    }
    const A = { id: 're_A', amount: 1000, status: 'succeeded', created: visaCharge.created + 1 }
    const B = { id: 're_B', amount: 2000, status: 'succeeded', created: visaCharge.created + 2 }
    const inOrder = await run([A], [A, B])
    const outOfOrder = await run([B], [A, B])
    // $60 paid on a $50 deposit, $30 refunded: $10 was the overpayment, so $20 comes back off the invoice either way.
    expect(inOrder).toEqual({ net: 3000, money: 3000, status: 'partially_paid' })
    expect(outOfOrder).toEqual(inOrder)
  })

  test('a lost dispute on a job already collected → "Payment reversed — review" on Today; not for a job still open', async () => {
    const d = seed()
    d.tables.production_jobs[0].status = 'collected'
    const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
    stripe['GET /v1/payment_intents/pi_rev'] = () => ({ json: pi('pi_rev', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d.client as never, event('evt_rev', 'payment_intent.succeeded', { id: 'pi_rev', metadata: meta }), NOW)
    stripe['GET /v1/refunds'] = () => ({ json: { data: [] } })
    stripe['GET /v1/disputes'] = () => ({ json: { data: [{ id: 'dp_r', amount: 5000, status: 'lost', created: visaCharge.created + 5 }] } })
    await handleStripeWebhookEvent(d.client as never, event('evt_rev_l', 'charge.dispute.closed', { id: 'dp_r', status: 'lost', amount: 5000, payment_intent: 'pi_rev' }), NOW)
    expect(String(d.tables.online_payments[0].reversal_flag)).toContain('already collected')
    const q = await loadPaymentReversalsQueue(d.client as never, ORG, new Date())
    expect(q).toMatchObject({ id: 'payment-reversals', title: 'Payment reversed — review', count: 1 })
    expect(q.items[0]).toMatchObject({ ref: 'Job 26-0100', href: '/ops/jobs/job1' })
    expect(q.items[0].note).toContain('check commission')

    const d2 = seed()
    stripe['GET /v1/payment_intents/pi_rev'] = () => ({ json: pi('pi_rev', meta, { amount: 5000, amount_received: 5000 }) })
    await handleStripeWebhookEvent(d2.client as never, event('evt_rev2', 'payment_intent.succeeded', { id: 'pi_rev', metadata: meta }), NOW)
    await handleStripeWebhookEvent(d2.client as never, event('evt_rev2_l', 'charge.dispute.closed', { id: 'dp_r', status: 'lost', amount: 5000, payment_intent: 'pi_rev' }), NOW)
    expect(d2.tables.online_payments[0].reversal_flag ?? null).toBeNull()
    expect((await loadPaymentReversalsQueue(d2.client as never, ORG, new Date())).count).toBe(0)
  })

  test('billed by the hour: every payment and the lost dispute go through the commission sync; no review flag (commission change lines take it back)', async () => {
    const sync = syncTimeAndMaterialsCommissionBase as jest.Mock
    sync.mockClear()
    sync.mockResolvedValue({ status: 'time_materials', changed: true, commissionBase: 0 })
    try {
      const d = seed()
      d.tables.production_jobs[0].status = 'collected'
      const meta = { crm_org_id: ORG, invoice_id: 'inv-dep' }
      stripe['GET /v1/payment_intents/pi_tm'] = () => ({ json: pi('pi_tm', meta, { amount: 5000, amount_received: 5000 }) })
      await handleStripeWebhookEvent(d.client as never, event('evt_tm', 'payment_intent.succeeded', { id: 'pi_tm', metadata: meta }), NOW)
      stripe['GET /v1/refunds'] = () => ({ json: { data: [] } })
      stripe['GET /v1/disputes'] = () => ({ json: { data: [{ id: 'dp_tm', amount: 5000, status: 'lost', created: visaCharge.created + 5 }] } })
      await handleStripeWebhookEvent(d.client as never, event('evt_tm_l', 'charge.dispute.closed', { id: 'dp_tm', status: 'lost', amount: 5000, payment_intent: 'pi_tm' }), NOW)
      expect(d.tables.job_payments.map((p) => p.amount_cents)).toEqual([5000, -5000])
      expect(sync.mock.calls.map((c) => [c[1], c[2]])).toEqual([[ORG, 'job1'], [ORG, 'job1']])
      expect(d.tables.online_payments[0].reversal_flag ?? null).toBeNull()
      expect((await loadPaymentReversalsQueue(d.client as never, ORG, new Date())).count).toBe(0)
      // A repeat of the same event writes nothing and syncs nothing.
      await handleStripeWebhookEvent(d.client as never, event('evt_tm_l2', 'charge.dispute.closed', { id: 'dp_tm', status: 'lost', amount: 5000, payment_intent: 'pi_tm' }), NOW)
      expect(sync).toHaveBeenCalledTimes(2)
    } finally {
      sync.mockImplementation((...args: unknown[]) => jest.requireActual('@/lib/job-commission-base').syncTimeAndMaterialsCommissionBase(...args))
    }
  })
})

// ---- Own Stripe account ("direct" mode, one company by env) -----------------------------------------------------------

describe('own Stripe account (direct mode)', () => {
  const setDirect = (orgId: string | null) => {
    if (orgId) {
      process.env.STRIPE_DIRECT_ORG_ID = orgId
      process.env.STRIPE_DIRECT_SECRET_KEY = 'sk_test_direct'
      process.env.STRIPE_DIRECT_WEBHOOK_SECRET = 'whsec_direct'
    } else {
      delete process.env.STRIPE_DIRECT_ORG_ID
      delete process.env.STRIPE_DIRECT_SECRET_KEY
      delete process.env.STRIPE_DIRECT_WEBHOOK_SECRET
    }
  }
  const authOf = (i: number) => (((global.fetch as jest.Mock).mock.calls[i][1] as RequestInit).headers as Record<string, string>).Authorization
  afterEach(() => setDirect(null))

  test('missing or partial env = not direct; the company keeps its Connect account (no 500)', async () => {
    const d = seed()
    setDirect(null)
    expect((await loadOnlinePayments(d.client as never, ORG)).account?.account_id).toBe(ACCT)
    process.env.STRIPE_DIRECT_ORG_ID = ORG
    process.env.STRIPE_DIRECT_SECRET_KEY = 'sk_test_direct' // no webhook secret → off
    expect((await loadOnlinePayments(d.client as never, ORG)).account?.account_id).toBe(ACCT)
    // A company with no Connect row and no direct env reads as not connected.
    const d2 = seed({ payment_accounts: [] })
    const op = await loadOnlinePayments(d2.client as never, ORG)
    expect(op.ready).toBe(false)
    expect(publicAccountView(op)).toMatchObject({ direct: false, account: null })
  })

  test('the configured company pays through its own key with no Stripe-Account header and no platform fee', async () => {
    const d = seed({ payment_accounts: [] })
    setDirect(ORG)
    process.env.STRIPE_APPLICATION_FEE_BPS = '100'
    delete process.env.STRIPE_SECRET_KEY // the platform key is not needed for the own-account company
    const op = await loadOnlinePayments(d.client as never, ORG)
    expect(op.ready).toBe(true)
    expect(publicAccountView(op)).toMatchObject({ direct: true, testMode: true, account: { status: 'active', accountId: null } })
    // Another company is untouched by the direct env.
    expect((await loadOnlinePayments(d.client as never, OTHER)).ready).toBe(false)

    const link = await createPaymentLink(d.client as never, ORG, { kind: 'invoice', invoiceId: 'inv-svc' }, 'u1', NOW)
    const row = await resolvePaymentLink(d.client as never, link.url.split('/pay/')[1], NOW)
    stripe['POST /v1/checkout/sessions'] = () => ({ json: { id: 'cs_d', url: 'https://checkout.stripe.com/c/cs_d' } })
    expect(await createInvoiceCheckout(d.client as never, op, row!, { companyName: 'Acme Lawn' }, { successUrl: 's', cancelUrl: 'c' }, NOW)).toMatchObject({ ok: true })
    expect(calls[0].account).toBeNull()
    expect(authOf(0)).toBe('Bearer sk_test_direct')
    expect(calls[0].body.get('payment_intent_data[application_fee_amount]')).toBeNull()
    expect(d.tables.online_payments[0]).toMatchObject({ account_id: 'direct', application_fee_cents: 0 })
  })

  test('direct events resolve only to the configured company and record once', async () => {
    const d = seed({ payment_accounts: [] })
    setDirect(ORG)
    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'checkout' }
    stripe['GET /v1/payment_intents/pi_d'] = () => ({ json: pi('pi_d', meta) })
    const r = await handleStripeWebhookEvent(d.client as never, event('evt_d1', 'payment_intent.succeeded', { id: 'pi_d', metadata: meta }, null), NOW, { direct: true })
    expect(r.status).toBe(200)
    expect(calls[0].account).toBeNull()
    expect(authOf(0)).toBe('Bearer sk_test_direct')
    expect(d.rpcCalls.filter((c) => c.name === 'record_customer_invoice_payment')).toHaveLength(1)
    expect(d.tables.stripe_webhook_events[0]).toMatchObject({ org_id: ORG, status: 'done' })
    // Replay: nothing more.
    await handleStripeWebhookEvent(d.client as never, event('evt_d2', 'payment_intent.succeeded', { id: 'pi_d', metadata: meta }, null), NOW, { direct: true })
    expect(d.tables.job_payments).toHaveLength(1)
  })

  test("a direct event naming another company's metadata is refused; a Connect event signed as direct is ignored", async () => {
    const d = seed({ payment_accounts: [] })
    setDirect(ORG)
    const meta = { crm_org_id: OTHER, invoice_id: 'inv-svc' }
    stripe['GET /v1/payment_intents/pi_o'] = () => ({ json: pi('pi_o', meta) })
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_o', 'payment_intent.succeeded', { id: 'pi_o', metadata: meta }, null), NOW, { direct: true })).body).toMatchObject({ ignored: true })
    // Metadata says ORG but Stripe's own object says OTHER: refused at the recorder.
    await handleStripeWebhookEvent(d.client as never, event('evt_o2', 'payment_intent.succeeded', { id: 'pi_o', metadata: { crm_org_id: ORG } }, null), NOW, { direct: true })
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_c', 'payment_intent.succeeded', { id: 'pi_o', metadata: { crm_org_id: ORG } }, 'acct_OTHER'), NOW, { direct: true })).body).toMatchObject({ ignored: true })
    expect(d.tables.job_payments).toHaveLength(0)
    expect(d.rpcCalls).toHaveLength(0)
    // Own-account account.* events change nothing.
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_acc', 'account.updated', { id: 'acct_x', charges_enabled: false }, null), NOW, { direct: true })).body).toMatchObject({ received: true })
  })

  test('direct flag with the env missing = ignored, never a 500; Connect path unchanged with direct set', async () => {
    const d = seed()
    setDirect(null)
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_m', 'payment_intent.succeeded', { id: 'pi_1', metadata: { crm_org_id: ORG } }, null), NOW, { direct: true }))).toMatchObject({ status: 200, body: { ignored: true } })
    setDirect(OTHER)
    // ORG still on Connect: its connected-account event records as before, on its account header and platform key.
    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'checkout' }
    stripe['GET /v1/payment_intents/pi_c'] = () => ({ json: pi('pi_c', meta) })
    await handleStripeWebhookEvent(d.client as never, event('evt_cc', 'payment_intent.succeeded', { id: 'pi_c', metadata: meta }), NOW)
    expect(calls[0].account).toBe(ACCT)
    expect(authOf(0)).toBe('Bearer sk_test_x')
    expect(d.tables.job_payments).toHaveLength(1)
    // A platform event (no account, Connect secret) still resolves to nobody, even with direct set.
    expect((await handleStripeWebhookEvent(d.client as never, event('evt_pp', 'payment_intent.succeeded', { id: 'pi_c', metadata: { crm_org_id: OTHER } }, null), NOW)).body).toMatchObject({ ignored: true })
  })

  test('route: the direct secret alone is enough; its events take the direct path', async () => {
    const d = seed({ payment_accounts: [] })
    setDirect(ORG)
    delete process.env.STRIPE_WEBHOOK_SECRET
    const meta = { crm_org_id: ORG, invoice_id: 'inv-svc', kind: 'checkout' }
    stripe['GET /v1/payment_intents/pi_r'] = () => ({ json: pi('pi_r', meta) })
    const body = JSON.stringify(event('evt_rd', 'payment_intent.succeeded', { id: 'pi_r', metadata: meta }, null))
    const t = Math.floor(Date.now() / 1000)
    const sign = (secret: string) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
    expect((await webhookPOST(new Request('https://x/api/webhooks/stripe', { method: 'POST', body, headers: { 'stripe-signature': sign('whsec_wrong') } }))).status).toBe(400)
    expect((await webhookPOST(new Request('https://x/api/webhooks/stripe', { method: 'POST', body, headers: { 'stripe-signature': sign('whsec_direct') } }))).status).toBe(200)
    expect(d.tables.job_payments).toHaveLength(1)
  })
})
