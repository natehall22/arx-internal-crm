/** @jest-environment node */
/**
 * Door soft wash, the customer's side: the soft wash quote must be signed by DRAWING (typed name alone is refused), the drawing is kept
 * in the approval snapshot for the PDF, and approval makes a ONE-OFF plan on the agreed day assigned to the soft wash sub. Every other
 * quote keeps typed-name approval unchanged. (Harness copied from quote-recurring-approval.test.ts.)
 */
const signContract = jest.fn()
jest.mock('@/app/api/contracts/sign/route', () => ({ POST: (...a: unknown[]) => signContract(...a) }))
const notifySale = jest.fn()
jest.mock('@/lib/admin-sale-email', () => ({ buildOrderFormContractSaleDescription: (c: { scope_other?: string }) => c.scope_other ?? 'sold', notifyOrgAdminsOfSale: (...a: unknown[]) => notifySale(...a) }))
const postMessage = jest.fn()
jest.mock('@/lib/threads/post-message', () => ({ postMessage: (...a: unknown[]) => postMessage(...a) }))
const addInvoiceItem = jest.fn()
const finalizeAndSendInvoice = jest.fn()
jest.mock('@/lib/invoices', () => ({ addInvoiceItem: (...a: unknown[]) => addInvoiceItem(...a), finalizeAndSendInvoice: (...a: unknown[]) => finalizeAndSendInvoice(...a), computeInvoiceBalance: jest.fn() }))
const storeApprovalPdf = jest.fn().mockResolvedValue('org/org-1/quotes/a.pdf')
jest.mock('@/lib/quotes/pdf', () => ({ storeApprovalPdf: (...a: unknown[]) => storeApprovalPdf(...a) }))
const sendApprovalConfirmation = jest.fn()
jest.mock('@/lib/quotes/send', () => ({ sendApprovalConfirmation: (...a: unknown[]) => sendApprovalConfirmation(...a) }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://crm.example.test', tryOrgAppUrl: async () => 'https://crm.example.test' }))
jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: jest.fn() }))
jest.mock('@/lib/online-payments/links', () => ({ createPaymentLink: jest.fn(), tooManyLinks: jest.fn() }))
jest.mock('@/lib/online-payments/cards', () => ({ loadCardOnFile: jest.fn() }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/Chicago' }))
const upsertCustomer = jest.fn()
jest.mock('@/lib/customers', () => ({ upsertCustomer: (...a: unknown[]) => upsertCustomer(...a) }))
const createServicePlan = jest.fn()
const findOrCreateProperty = jest.fn()
const loadServicePlan = jest.fn()
jest.mock('@/lib/service-plans-db', () => ({
  createServicePlan: (...a: unknown[]) => createServicePlan(...a),
  findOrCreateProperty: (...a: unknown[]) => findOrCreateProperty(...a),
  loadServicePlan: (...a: unknown[]) => loadServicePlan(...a),
}))
const FACTS = { transactionDate: '2027-03-20', cancelBy: '2027-03-24', sellerName: 'Clean Co LLC', sellerAddress: ['1 Main St', 'Concord, NC 28025'] }
let cancelFacts: unknown = FACTS
jest.mock('@/lib/soft-wash-notice', () => ({ softWashCancelFacts: async () => cancelFacts }))
// Signing on the rep's phone (lib/soft-wash-in-person.ts): gate, the one quote door, company switches, mail, brand, bell push.
let gateOk = true
jest.mock('@/lib/soft-wash-db', () => ({ softWashGate: async () => (gateOk ? { ok: true, settings: {} } : { ok: false, status: 403, error: 'Ask the office to sell this one' }) }))
jest.mock('@/lib/quotes/customer-quote', () => ({ openCustomerQuote: async (_a: unknown, token: string) => (token === 'tok' ? { link: { id: 'ql1', org_id: 'org-1', proposal_id: 'p1' }, ctx: ctxForTest } : null) }))
let codeSetting = false
jest.mock('@/lib/signing/settings-server', () => ({ loadSigningSettings: async () => ({ inPersonCode: codeSetting, consentStep: false, emails: {}, autoFile: false }) }))
const sendSigningEmail = jest.fn()
jest.mock('@/lib/signing/mail', () => ({ sendSigningEmail: (...a: unknown[]) => sendSigningEmail(...a) }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({ name: 'Clean Co', legalName: 'Clean Co LLC', phone: '', email: 'office@clean.test', website: '', addressLine: '1 Main St', addressLines: ['1 Main St'] }) }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async () => ({ texting: false }) }))
let ctxForTest: unknown
jest.mock('@/lib/quotes/load', () => ({ ...jest.requireActual('@/lib/quotes/load'), loadQuoteContext: async () => ctxForTest }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { approveQuote, finalizeApproval } from '@/lib/quotes/approve'
import { buildQuoteView, fingerprintOf, recurringLineSellable, type QuoteContext } from '@/lib/quotes/load'
import { recurringFacts, recurringKey } from '@/lib/quotes/recurring'
import { ESIGN_CONSENT_VERSION } from '@/lib/signing/consent'
import { softWashInPerson, softWashInPersonView } from '@/lib/soft-wash-in-person'
import { completeInPersonQuote } from '@/lib/signing/in-person'

process.env.SIGNING_TOKEN_SECRET = 'test-signing-secret'
const ORG = 'org-1'
const seasons = [{ from: '04-01', to: '10-31', frequency: 'every_2_weeks' as const }]
const template = { id: 't1', version: 2, name: 'Siding soft wash', billing_basis: 'per_visit' as const, seasons, allowCustom: true, active: true, oneVisit: true }
const settings = { depositMode: 'percent', depositPercent: 25, depositFixedCents: 0, linkDays: 30, terms: 'Terms.' }
const NOW = new Date('2027-03-20T15:00:00Z')

type L = Record<string, unknown>
const oneTime = (id: string, total: number, extra: L = {}): L => ({ id, name: `Item ${id}`, description: null, category: 'Cleanup', unit: 'each', quantity: 1, unit_price: total, line_total: total, taxable: null, show_to_customer: true, sort_order: 0, is_optional: false, optional_default_on: false, ...extra })
const recurring = (id: string, price: number, extra: L = {}): L => ({ ...oneTime(id, 0, { name: 'Bi-weekly mowing', unit: 'visit', unit_price: price, service_plan_template_id: 't1', plan_start_date: '2027-04-06', plan_weekday: null }), ...extra })

function makeCtx(lines: L[], withPlans = true): QuoteContext {
  const rec: QuoteContext['recurring'] = {}
  for (const l of lines) {
    if (!l.service_plan_template_id || !withPlans) continue
    rec[String(l.id)] = { template, facts: recurringFacts(template, l as never) }
    l.recurring_key = recurringKey(template, l as never)
  }
  return {
    proposal: { id: 'p1', org_id: ORG, opportunity_id: 'o1', status: 'sent', title: 'Spring', proposal_number: 'P-1', customer_name: 'Pat Doe', customer_email: 'pat@x.test', customer_phone: null, customer_address: '12 Maple Ct', discount_amount: 0, discount_percent: 0, tax_rate: 0, tax_lines: null, tax_exempt: false, total: 0, scope_of_work: null, terms_conditions: null, expires_at: null, deposit_mode: null, deposit_value: null, created_by: 'u1' },
    lines: lines as never,
    tax: { kind: 'legacy', percent: 0 },
    settings: settings as never,
    customerId: 'c1',
    today: '2027-03-20',
    recurring: rec,
    softWash: softWashCtx,
  }
}
let softWashCtx: QuoteContext['softWash'] = { subId: 'sub-wash', maxPerDay: 2 }
let extraProposals: Array<Record<string, unknown>> = []
let extraVisits: Array<Record<string, unknown>> = []
let extraLines: Array<Record<string, unknown>> = []

const relations = { job_invoices: { job_invoice_items: { table: 'job_invoice_items', fk: 'invoice_id', many: true } } }
function setup(lines: L[], withPlans = true) {
  ctxForTest = makeCtx(lines, withPlans)
  const db = createFakeDb(
    {
      proposals: [{ id: 'p1', org_id: ORG, status: 'sent', opportunity_id: 'o1', proposal_number: 'P-1', customer_name: 'Pat Doe', customer_email: 'pat@x.test', customer_phone: null, customer_address: '12 Maple Ct', discount_percent: 0, created_by: 'u1', estimate_source_key: 'softwash:k1', created_at: '2027-03-20T14:00:00Z', expires_at: '2027-03-21T14:00:00Z' }, ...extraProposals],
      proposal_line_items: [...lines.map((l) => ({ ...l, org_id: ORG, proposal_id: 'p1' })), ...extraLines],
      opportunities: [{ id: 'o1', org_id: ORG, owner_user_id: 'closer1', setter_user_id: null, customer_id: 'c1', status: 'open' }],
      users: [{ id: 'closer1', org_id: ORG, full_name: 'Casey Closer' }, { id: 'u1', org_id: ORG, full_name: 'Sender', role: 'admin', active: true }],
      work_orders: extraVisits,
      activities: [],
      quote_links: [{ id: 'ql1', org_id: ORG, created_by: 'u1' }],
    },
    { relations, unique: { service_plans: [['quote_line_id']] } }
  )
  signContract.mockImplementation(async () => {
    const c = db.tables.order_form_contracts[0]
    c.status = 'completed'
    ;(db.tables.production_jobs ??= []).push({ id: 'j1', org_id: ORG, accepted_proposal_id: 'p1', sale_amount: c.project_cost })
    return { ok: true, json: async () => ({ success: true }) }
  })
  return db
}
const link = { id: 'ql1', org_id: ORG, proposal_id: 'p1' } as never
const PNG = `data:image/png;base64,iVBORw0KGgo${'A'.repeat(400)}`
const approve = (db: ReturnType<typeof createFakeDb>, signature?: unknown, consent: unknown = { accepted: true, version: ESIGN_CONSENT_VERSION }) =>
  approveQuote(db.client, link, { typedName: 'Pat Doe', selectedIds: [], fingerprint: fingerprintOf(ctxForTest as QuoteContext), agreed: true, ip: '1.2.3.4', userAgent: null, pageUrl: 'https://crm.example.test/q/t', signature, consent }, NOW)

beforeEach(() => {
  jest.clearAllMocks()
  addInvoiceItem.mockResolvedValue({})
  finalizeAndSendInvoice.mockResolvedValue({})
  sendApprovalConfirmation.mockResolvedValue(true)
  postMessage.mockResolvedValue({ ok: true })
  upsertCustomer.mockResolvedValue({ customer_id: 'c-new', created: true })
  findOrCreateProperty.mockResolvedValue({ ok: true, propertyId: 'prop1' })
  loadServicePlan.mockImplementation(async () => ({ start_date: '2027-04-01', end_date: null, status: 'active', paused_until: null, seasons, preferred_weekday: null }))
  createServicePlan.mockImplementation(async (admin: { from: (t: string) => { insert: (r: object) => unknown } }, _o: string, _u: string, customerId: string, body: { start_date: string }, _n: Date, opts: { quoteLineId?: string }) => {
    const r = (await (admin.from('service_plans').insert({ id: `plan-${opts.quoteLineId}`, org_id: 'org-1', customer_id: customerId, quote_line_id: opts.quoteLineId, status: 'active' }) as unknown as Promise<{ error?: unknown }>))
    if (r && (r as { error?: unknown }).error) return { ok: false, status: 500, error: 'dup' }
    return { ok: true, plan: { id: `plan-${opts.quoteLineId}`, start_date: body.start_date, end_date: null, status: 'active', paused_until: null, seasons, preferred_weekday: null } }
  })
})


beforeEach(() => {
  cancelFacts = FACTS
  gateOk = true
  codeSetting = false
  sendSigningEmail.mockResolvedValue(true)
  softWashCtx = { subId: 'sub-wash', maxPerDay: 2 }
  extraProposals = []
  extraVisits = []
  extraLines = []
})

describe('door soft wash: signing and the one-off visit', () => {
  it('the line reads as one wash on its day, due after the wash (no season, no "Cancel anytime"); its value is the price', () => {
    const f = recurringFacts(template, { unit_price: 300, plan_start_date: '2027-04-06', plan_weekday: null }, '2027-03-20')
    expect(f).toMatchObject({ visits: 1, firstSeasonCents: 30000, firstVisit: '2027-04-06', termsLine: 'Due after the wash.' })
    expect(f.detail).toBe('$300 · one wash on Tuesday, April 6, 2027 · due after the wash')
    expect(f.detail).not.toMatch(/cancel/i)
  })

  it('the page asks for a drawn signature on a soft wash quote only', () => {
    setup([recurring('r1', 300)])
    const view = buildQuoteView({ ctx: ctxForTest as QuoteContext, state: 'open', company: { name: 'Co', phone: '', email: '', logoHref: null }, approval: null })
    expect(view.drawnSignature).toBe(true)
    softWashCtx = null
    setup([recurring('r1', 300)])
    expect(buildQuoteView({ ctx: ctxForTest as QuoteContext, state: 'open', company: { name: 'Co', phone: '', email: '', logoHref: null }, approval: null }).drawnSignature).toBe(false)
  })

  it('typed name without a drawing is refused and nothing is recorded; with the drawing it is kept on the snapshot', async () => {
    const db = setup([recurring('r1', 300)])
    expect(await approve(db)).toMatchObject({ ok: false, status: 400 })
    expect(await approve(db, 'data:image/jpeg;base64,xyz')).toMatchObject({ ok: false, status: 400 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
    expect(await approve(db, PNG)).toMatchObject({ ok: true, finalized: true })
    const snap = db.tables.quote_approvals[0].snapshot as { drawnSignature?: string; planOnly?: boolean; recurring: Array<{ oneVisit?: { subId: string | null } }> }
    expect(snap.drawnSignature).toBe(PNG)
    expect(snap.planOnly).toBe(true)
    expect(snap.recurring[0].oneVisit).toEqual({ subId: 'sub-wash' })
  })

  it('approval makes ONE one-off plan on the agreed day, assigned to the soft wash sub, at the door price; no contract or job', async () => {
    const db = setup([recurring('r1', 450)])
    await approve(db, PNG)
    expect(createServicePlan).toHaveBeenCalledTimes(1)
    expect(createServicePlan.mock.calls[0][4]).toMatchObject({ template_id: 't1', property_id: 'prop1', start_date: '2027-04-06', end_date: '2027-04-06', billing_basis: 'per_visit', price: 450, default_sub_id: 'sub-wash', preferred_weekday: 2 })
    expect(createServicePlan.mock.calls[0][6]).toMatchObject({ quoteLineId: 'r1', oneOff: true, soldByUserId: 'closer1' })
    expect(db.tables.order_form_contracts ?? []).toHaveLength(0)
    expect(db.tables.production_jobs ?? []).toHaveLength(0)
    expect(db.tables.opportunities[0].status).toBe('won')
    // A second tap gets the first approval back: still one plan.
    await approve(db, PNG)
    expect(db.tables.quote_approvals).toHaveLength(1)
  })

  it('no sub picked (owner 2026-12-20): the one-off plan has NO crew, so its visit is made unassigned and goes to no crew link', async () => {
    softWashCtx = { subId: null, maxPerDay: 2 }
    const db = setup([recurring('r1', 300)])
    expect(await approve(db, PNG)).toMatchObject({ ok: true, finalized: true })
    expect(createServicePlan).toHaveBeenCalledTimes(1)
    const body = createServicePlan.mock.calls[0][4] as Record<string, unknown>
    expect(body).toMatchObject({ template_id: 't1', start_date: '2027-04-06', end_date: '2027-04-06', price: 300 })
    expect('default_sub_id' in body).toBe(false) // visit generator copies default_sub_id → assigned_sub_id: none here
    const snap = db.tables.quote_approvals[0].snapshot as { recurring: Array<{ oneVisit?: { subId: string | null } }> }
    expect(snap.recurring[0].oneVisit).toEqual({ subId: null })
  })

  it('no sub: signing counts the day\u2019s soft wash visits (assigned or not) against the limit', async () => {
    softWashCtx = { subId: null, maxPerDay: 2 }
    extraProposals = [
      { id: 'old1', org_id: ORG, status: 'accepted', created_at: '2027-03-01T00:00:00Z', estimate_source_key: 'softwash:old1' },
      { id: 'old2', org_id: ORG, status: 'accepted', created_at: '2027-03-01T00:00:00Z', estimate_source_key: 'softwash:old2' },
    ]
    extraLines = [
      { id: 'ol1', org_id: ORG, proposal_id: 'old1', service_plan_template_id: 't1', plan_start_date: '2027-04-06' },
      { id: 'ol2', org_id: ORG, proposal_id: 'old2', service_plan_template_id: 't1', plan_start_date: '2027-04-06' },
    ]
    extraVisits = [
      { id: 'w1', org_id: ORG, work_order_type: 'service_visit', service_plan_id: 'plan-ol1', assigned_sub_id: null, scheduled_date: '2027-04-06', status: 'scheduled' },
      { id: 'w2', org_id: ORG, work_order_type: 'service_visit', service_plan_id: 'plan-ol2', assigned_sub_id: 'some-crew', scheduled_date: '2027-04-06', status: 'scheduled' },
    ]
    const db = setup([recurring('r1', 300)])
    db.tables.service_plans = [{ id: 'plan-ol1', org_id: ORG, quote_line_id: 'ol1' }, { id: 'plan-ol2', org_id: ORG, quote_line_id: 'ol2' }]
    expect(await approve(db, PNG)).toMatchObject({ ok: false, status: 409 })
    expect(createServicePlan).not.toHaveBeenCalled()
  })

  it('a wash day already past cannot be signed', () => {
    setup([recurring('r1', 300, { plan_start_date: '2027-03-19' })])
    const ctx = ctxForTest as QuoteContext
    expect(recurringLineSellable(ctx, ctx.lines[0])).toBe(false)
  })

  it('signing re-checks the wash day: the earlier open quote keeps the last slot, a later one is refused (no lock needed)', async () => {
    // One visit already booked + an EARLIER open soft wash quote for the same day = full at 2.
    extraVisits = [{ id: 'v1', org_id: ORG, work_order_type: 'service_visit', assigned_sub_id: 'sub-wash', scheduled_date: '2027-04-06', status: 'scheduled' }]
    extraProposals = [{ id: 'p0', org_id: ORG, status: 'sent', estimate_source_key: 'softwash:k0', created_at: '2027-03-20T13:00:00Z', expires_at: '2027-03-21T13:00:00Z' }]
    extraLines = [{ id: 'r0', org_id: ORG, proposal_id: 'p0', service_plan_template_id: 't1', plan_start_date: '2027-04-06' }]
    const db = setup([recurring('r1', 300)])
    expect(await approve(db, PNG)).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
    // The earlier quote's hold ended (not signed): the slot is free again.
    extraProposals = [{ ...extraProposals[0], expires_at: '2027-03-20T14:30:00Z' }]
    const db2 = setup([recurring('r1', 300)])
    expect(await approve(db2, PNG)).toMatchObject({ ok: true })
  })

  it('a quote made LATER for the same day does not take the slot from this one', async () => {
    extraVisits = [{ id: 'v1', org_id: ORG, work_order_type: 'service_visit', assigned_sub_id: 'sub-wash', scheduled_date: '2027-04-06', status: 'scheduled' }]
    extraProposals = [{ id: 'p2', org_id: ORG, status: 'sent', estimate_source_key: 'softwash:k2', created_at: '2027-03-20T14:30:00Z', expires_at: '2027-03-21T14:30:00Z' }]
    extraLines = [{ id: 'r2', org_id: ORG, proposal_id: 'p2', service_plan_template_id: 't1', plan_start_date: '2027-04-06' }]
    const db = setup([recurring('r1', 300)])
    expect(await approve(db, PNG)).toMatchObject({ ok: true })
  })

  it('every other quote keeps typed-name approval (no signature asked for)', async () => {
    softWashCtx = null
    const plain = { ...template, oneVisit: undefined }
    const db = setup([recurring('r1', 45)])
    const ctx = ctxForTest as QuoteContext
    ctx.recurring.r1 = { template: plain, facts: recurringFacts(plain, ctx.lines[0] as never) }
    expect(await approve(db)).toMatchObject({ ok: true })
    expect((db.tables.quote_approvals[0].snapshot as { drawnSignature?: string }).drawnSignature).toBeUndefined()
    expect(createServicePlan.mock.calls[0][6]).not.toHaveProperty('oneOff')
  })
})


describe('door soft wash: switch turned off later', () => {
  it('an open soft wash quote is no longer approvable (never as a weekly plan)', async () => {
    softWashCtx = null
    const db = setup([recurring('r1', 300)])
    const ctx = ctxForTest as QuoteContext
    expect(recurringLineSellable(ctx, ctx.lines[0])).toBe(false)
    expect(await approve(db, PNG)).toMatchObject({ ok: false, status: 409 })
    expect(createServicePlan).not.toHaveBeenCalled()
  })
})


describe('door sale cancellation notice (16 CFR 429) on the approval', () => {
  it('the seller, transaction day and cancel-by day are frozen on the snapshot (what the PDF prints)', async () => {
    const db = setup([recurring('r1', 300)])
    expect(await approve(db, PNG)).toMatchObject({ ok: true })
    expect((db.tables.quote_approvals[0].snapshot as { doorSaleCancel?: unknown }).doorSaleCancel).toEqual(FACTS)
  })

  it('no company name / office address = no notice = refused, nothing recorded', async () => {
    cancelFacts = null
    const db = setup([recurring('r1', 300)])
    expect(await approve(db, PNG)).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
  })

  it('on the link, a door sale needs the e-sign consent (notices are delivered electronically), whatever the company switch', async () => {
    const db = setup([recurring('r1', 300)])
    expect(await approve(db, PNG, null)).toMatchObject({ ok: false, status: 400 })
    expect(await approve(db, PNG, { accepted: true, version: 'old' })).toMatchObject({ ok: false, status: 400 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
    expect(await approve(db, PNG)).toMatchObject({ ok: true })
    expect((db.tables.quote_approvals[0].snapshot as { consent?: { version: string } }).consent?.version).toBe(ESIGN_CONSENT_VERSION)
  })

  it('every other quote has no notice', async () => {
    softWashCtx = null
    const plain = { ...template, oneVisit: undefined }
    const db = setup([recurring('r1', 45)])
    const ctx = ctxForTest as QuoteContext
    ctx.recurring.r1 = { template: plain, facts: recurringFacts(plain, ctx.lines[0] as never) }
    await approve(db)
    expect((db.tables.quote_approvals[0].snapshot as { doorSaleCancel?: unknown }).doorSaleCancel).toBeUndefined()
  })
})

/**
 * The live documents CHECKs (071 + 202611190010; widened by 202612210040 when `migrated`): a row with no linked type has no
 * linked id and no role; a linked row has a type the column allows and an id; signed_executed is always protected.
 */
let migrated = false
let pdfReadable = true
function guardDocuments(db: ReturnType<typeof createFakeDb>) {
  const from = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from
  ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
    const b = from(t)
    if (t !== 'documents') return b
    const insert = b.insert as (rows: unknown) => unknown
    return { ...b, insert: (rows: Record<string, unknown> | Record<string, unknown>[]) => {
      const types = migrated ? ['contract', 'change_order', 'quote_approval'] : ['contract', 'change_order']
      const ok = (r: Record<string, unknown>) =>
        (r.document_role !== 'signed_executed' || r.is_protected === true) &&
        ((r.linked_record_type == null && r.linked_record_id == null && (r.document_role == null || r.import_source != null)) ||
          (types.includes(String(r.linked_record_type)) && r.linked_record_id != null))
      if (!(Array.isArray(rows) ? rows : [rows]).every(ok)) return Promise.resolve({ data: null, error: { code: '23514', message: 'violates check constraint "documents_linked_role_guard"' } })
      return insert(rows)
    } }
  }
}

describe('signed on the rep\u2019s phone (light version): the same approve path', () => {
  const rep = { id: 'rep1', org_id: ORG, role: 'canvasser' }
  const req = { ip: '9.9.9.9', userAgent: 'Mozilla/5.0 (iPhone)', pageUrl: 'https://crm.example.test/q/tok' }
  function repDb() {
    const db = setup([recurring('r1', 300)])
    db.tables.users.push({ id: 'rep1', org_id: ORG, full_name: 'Riley Rep', email: 'riley@clean.test', phone: '(704) 555-0101', role: 'canvasser', active: true })
    db.tables.users.push({ id: 'own1', org_id: ORG, full_name: 'Olive Owner', email: 'olive@clean.test', phone: null, role: 'owner', active: true })
    db.tables.notifications = []
    const uploads: string[] = []
    const stored = new Set<string>()
    ;(db.client as unknown as { storage: unknown }).storage = { from: () => ({
      upload: async (path: string) => { uploads.push(path); if (stored.has(path)) return { error: { message: 'The resource already exists' } }; stored.add(path); return { error: null } },
      download: async (path: string) => (pdfReadable && path.endsWith('a.pdf') ? { data: new Blob(['%PDF-1.4 signed']), error: null } : { data: null, error: { message: 'none' } }),
    }) }
    guardDocuments(db)
    db.tables.documents = []
    return { db, uploads }
  }
  const sign = (db: ReturnType<typeof createFakeDb>, extra: Record<string, unknown> = {}) =>
    softWashInPerson(db.client, rep as never, {
      action: 'sign', token: 'tok', customerEmail: 'pat@x.test', customerPhone: '704 555 9999', gps: { lat: 35.4, lng: -80.6, accuracyM: 12 },
      consent: { accepted: true, version: ESIGN_CONSENT_VERSION },
      typedName: 'Pat Doe', selectedIds: [], fingerprint: fingerprintOf(ctxForTest as QuoteContext), agreed: true, signature: PNG, ...extra,
    }, req)

  beforeEach(() => {
    migrated = false
    pdfReadable = true
  })
  const pdfLands = (db: ReturnType<typeof createFakeDb>) =>
    storeApprovalPdf.mockImplementationOnce(async (_a: unknown, _o: string, approval: { id: string }) => {
      const row = db.tables.quote_approvals.find((x) => x.id === approval.id) as Record<string, unknown>
      row.pdf_path = 'org/org-1/quotes/a.pdf'
      return 'org/org-1/quotes/a.pdf'
    })

  it.each([[true, true], [false, undefined]])('"Ask customers to save a card when they sign" %s: the answer says saveCard %s', async (cardAtSigning, saveCard) => {
    const { loadOnlinePayments } = jest.requireMock('@/lib/online-payments/accounts') as { loadOnlinePayments: jest.Mock }
    loadOnlinePayments.mockResolvedValue({ ready: true, account: { account_id: 'acct_1' }, settings: { autopay: true, cardAtSigning } })
    const { db } = repDb()
    const r = await sign(db)
    const again = await sign(db)
    loadOnlinePayments.mockReset()
    expect(r.status).toBe(200)
    expect(r.body.saveCard).toBe(saveCard)
    expect(again.body.saveCard).toBe(saveCard)
  })

  it('end to end: approval through approveQuote with the evidence, ONE plan, certificate stored; a double submit changes nothing', async () => {
    const { db, uploads } = repDb()
    storeApprovalPdf.mockImplementationOnce(async (_a: unknown, _o: string, approval: { id: string }) => {
      const row = db.tables.quote_approvals.find((x) => x.id === approval.id) as Record<string, unknown>
      row.pdf_path = 'org/org-1/quotes/a.pdf'
      return 'org/org-1/quotes/a.pdf'
    })
    const r = await sign(db)
    expect(r).toMatchObject({ status: 200, body: { ok: true, already: false } })
    expect(r.body).not.toHaveProperty('saveCard') // the company's setting is off: the page goes on as it always did
    expect(db.tables.quote_approvals).toHaveLength(1)
    const snap = db.tables.quote_approvals[0].snapshot as { inPerson?: Record<string, unknown>; doorSaleCancel?: unknown; drawnSignature?: string }
    expect(snap.doorSaleCancel).toEqual(FACTS)
    expect(snap.drawnSignature).toBe(PNG)
    expect(snap.inPerson).toMatchObject({ repUserId: 'rep1', repName: 'Riley Rep', customerEmail: 'pat@x.test', customerPhone: '7045559999', consentVersion: ESIGN_CONSENT_VERSION, gps: { lat: 35.4, lng: -80.6, accuracyM: 12 }, ip: '9.9.9.9', userAgent: 'Mozilla/5.0 (iPhone)', codeVerifiedAt: null })
    expect(snap.inPerson).not.toHaveProperty('readAloudAt')
    expect(createServicePlan).toHaveBeenCalledTimes(1)
    expect(uploads.filter((p) => p.endsWith('_certificate.pdf'))).toHaveLength(1)
    // Before migration 202612210040: filed in the guard-legal shape (no link, no role) and still protected.
    expect(db.tables.documents).toHaveLength(2)
    expect(db.tables.documents.every((d) => d.linked_record_type == null && d.linked_record_id == null && d.document_role == null)).toBe(true)
    expect(db.tables.documents.every((d) => d.is_protected === true && d.customer_id === 'c1' && d.org_id === ORG && d.uploaded_by === 'rep1')).toBe(true)
    expect(db.tables.signing_envelopes[0]).toMatchObject({ pdf_sha256: expect.stringMatching(/^[0-9a-f]{64}$/), certificate_path: expect.stringMatching(/_certificate\.pdf$/) })
    expect(db.tables.signing_envelopes[0].filed_at).toEqual(expect.any(String))
    // Double submit: the first approval back, still one plan, nothing filed, uploaded or recorded twice, no new photo.
    const eventsBefore = db.tables.signing_events.length
    const uploadsBefore = uploads.length
    expect(await sign(db, { photo: 'data:image/jpeg;base64,AAAA' })).toMatchObject({ status: 200, body: { ok: true, already: true } })
    expect(db.tables.quote_approvals).toHaveLength(1)
    expect(createServicePlan).toHaveBeenCalledTimes(1)
    expect(db.tables.documents).toHaveLength(2)
    expect(db.tables.signing_events.length).toBe(eventsBefore)
    expect(uploads.length).toBe(uploadsBefore)
  })

  it('after migration 202612210040: a plan-only approval is filed LINKED as quote_approval with roles', async () => {
    migrated = true
    const { db } = repDb()
    pdfLands(db)
    await sign(db)
    expect(db.tables.documents).toHaveLength(2)
    expect(db.tables.documents.every((d) => d.linked_record_type === 'quote_approval' && d.linked_record_id === db.tables.quote_approvals[0].id && d.is_protected === true)).toBe(true)
    expect(db.tables.documents.map((d) => d.document_role).sort()).toEqual(['signed_executed', 'supporting_attachment'])
  })

  it('a filing the database refuses is never silent: the office is told', async () => {
    const { db } = repDb()
    pdfLands(db)
    const from = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'documents' ? { ...from(t), insert: async () => ({ data: null, error: { code: '42501', message: 'denied' } }) } : from(t))
    expect(await sign(db)).toMatchObject({ status: 200 })
    expect(db.tables.notifications.some((n) => n.type === 'signed_copy_not_filed')).toBe(true)
    expect(db.tables.signing_envelopes[0].filed_at).toBeNull() // released: a later run may file
  })

  it('no stored PDF to hash: no certificate is made (never one without the fingerprint); the office is told', async () => {
    pdfReadable = false
    const { db, uploads } = repDb()
    pdfLands(db)
    expect(await sign(db)).toMatchObject({ status: 200 })
    expect(uploads.filter((p) => p.endsWith('_certificate.pdf'))).toHaveLength(0)
    expect(db.tables.notifications.some((n) => n.type === 'signed_copy_not_filed')).toBe(true)
    expect(db.tables.documents).toHaveLength(0)
  })

  it('the photo is named by the document, the rep and its own fingerprint: a retry with the same photo reuses the stored file', async () => {
    const { db, uploads } = repDb()
    cancelFacts = null // the first try is refused after the checks ran
    await sign(db, { photo: 'data:image/jpeg;base64,AAAA' })
    cancelFacts = FACTS
    pdfLands(db)
    await sign(db, { photo: 'data:image/jpeg;base64,AAAA' })
    const photos = uploads.filter((p) => p.includes('_photo_'))
    expect(photos).toHaveLength(2)
    expect(photos[0]).toBe(photos[1])
    expect(photos[0]).toMatch(/^org\/org-1\/signing\/quote\/p1_photo_rep1_[0-9a-f]{24}\.jpg$/)
    expect((db.tables.quote_approvals[0].snapshot as { inPerson: { photoPath: string } }).inPerson.photoPath).toBe(photos[0])
  })

  it('a finalize rerun after a partial failure writes consent / signed / completed once', async () => {
    const { db } = repDb()
    pdfLands(db)
    await sign(db)
    const approval = db.tables.quote_approvals[0] as { id: string; typed_name: string; approved_at: string; snapshot: { inPerson: never } }
    const count = () => Object.fromEntries(['consent_given', 'signed', 'completed', 'certificate_issued', 'filed'].map((e) => [e, db.tables.signing_events.filter((x) => x.event === e).length]))
    const before = count()
    expect(before).toEqual({ consent_given: 1, signed: 1, completed: 1, certificate_issued: 1, filed: 1 })
    // Run the completion again as a rerun would (the certificate is already stored, filing already claimed).
    await completeInPersonQuote(db.client, { orgId: ORG, proposalId: 'p1', approvalId: approval.id, contractId: null, evidence: approval.snapshot.inPerson, signerName: approval.typed_name, signedAt: approval.approved_at, pdfPath: 'org/org-1/quotes/a.pdf', documentTitle: 'Signed agreement P-1', documentNumber: 'P-1', customerId: 'c1', link: '/opportunities/o1' })
    expect(count()).toEqual(before)
    expect(db.tables.documents).toHaveLength(2)
  })

  it('a staff email or phone as the "customer\u2019s" is refused, rings the office, and nothing is signed', async () => {
    const { db } = repDb()
    expect(await sign(db, { customerEmail: 'OLIVE@clean.test' })).toMatchObject({ status: 409, body: { code: 'staff_contact' } })
    expect(await sign(db, { customerPhone: '+1 704-555-0101' })).toMatchObject({ status: 409, body: { code: 'staff_contact' } })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
    expect(db.tables.notifications.length).toBeGreaterThan(0)
    expect(db.tables.notifications.every((n) => n.recipient_user_id !== 'rep1')).toBe(true)
    // The "check" step refuses the same way, before the phone is handed over.
    expect(await softWashInPerson(db.client, rep as never, { action: 'check', token: 'tok', customerEmail: 'riley@clean.test' }, req)).toMatchObject({ status: 409 })
  })

  it('e-sign consent is required; no read-aloud tick (owner, 2026-12-21), and an older app\u2019s readAloud / spanish are ignored', async () => {
    const { db } = repDb()
    expect(await sign(db, { consent: { accepted: false }, readAloud: true, spanish: false })).toMatchObject({ status: 400, body: { code: 'consent_required' } })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
    expect(await sign(db, { readAloud: false, spanish: true })).toMatchObject({ status: 200, body: { ok: true } })
    expect(db.tables.quote_approvals).toHaveLength(1)
  })

  it('another company\u2019s link, or a rep the gate refuses: no signing', async () => {
    const { db } = repDb()
    expect(await sign(db, { token: 'other' })).toMatchObject({ status: 404 })
    gateOk = false
    expect(await sign(db)).toMatchObject({ status: 403 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
  })

  it('code setting OFF (default): no code asked; ON: no code = refused, the emailed code (hashed at rest) signs, and it is on the evidence', async () => {
    const { db } = repDb()
    codeSetting = true
    db.tables.signing_codes = []
    expect(await sign(db)).toMatchObject({ status: 400, body: { code: 'code_required' } })
    const sent = await softWashInPerson(db.client, rep as never, { action: 'code', token: 'tok', customerEmail: 'pat@x.test' }, req)
    expect(sent).toMatchObject({ status: 200, body: { ok: true, sentTo: 'p•••@x.test', channels: ['email'] } })
    expect(sendSigningEmail).toHaveBeenCalledTimes(1)
    expect(sendSigningEmail.mock.calls[0][0].to).toBe('pat@x.test')
    const code = /Your signing code: (\d{6})/.exec(String(sendSigningEmail.mock.calls[0][0].html))?.[1] as string
    expect(code).toMatch(/^\d{6}$/)
    expect(JSON.stringify(db.tables.signing_codes)).not.toContain(code)
    const wrong = code === '000000' ? '111111' : '000000'
    expect(await sign(db, { code: wrong })).toMatchObject({ status: 400, body: { code: 'code_wrong' } })
    expect(db.tables.signing_codes[0].attempts).toBe(1)
    expect(await sign(db, { code })).toMatchObject({ status: 200, body: { ok: true } })
    const ev = (db.tables.quote_approvals[0].snapshot as { inPerson: { codeVerifiedAt: string | null; codeSentTo: string | null } }).inPerson
    expect(ev.codeVerifiedAt).toEqual(expect.any(String))
    expect(ev.codeSentTo).toBe('p•••@x.test')
  })

  it('code: 5 wrong tries ends it, an expired code is refused, and sends are rate-limited', async () => {
    const { db } = repDb()
    codeSetting = true
    db.tables.signing_codes = []
    await softWashInPerson(db.client, rep as never, { action: 'code', token: 'tok', customerEmail: 'pat@x.test' }, req)
    const code = /Your signing code: (\d{6})/.exec(String(sendSigningEmail.mock.calls[0][0].html))?.[1] as string
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) await sign(db, { code: wrong })
    expect(await sign(db, { code })).toMatchObject({ status: 429, body: { code: 'code_locked' } })
    db.tables.signing_codes[0].attempts = 0
    db.tables.signing_codes[0].expires_at = '2000-01-01T00:00:00Z'
    expect(await sign(db, { code })).toMatchObject({ status: 400, body: { code: 'code_expired' } })
    await softWashInPerson(db.client, rep as never, { action: 'code', token: 'tok', customerEmail: 'pat@x.test' }, req)
    await softWashInPerson(db.client, rep as never, { action: 'code', token: 'tok', customerEmail: 'pat@x.test' }, req)
    expect(await softWashInPerson(db.client, rep as never, { action: 'code', token: 'tok', customerEmail: 'pat@x.test' }, req)).toMatchObject({ status: 429 })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
  })

  it('code setting ON but the code table is not there yet (migration not applied): refused, never signed without the code', async () => {
    const { db } = repDb()
    codeSetting = true
    const from = (db.client as unknown as { from: (t: string) => unknown }).from
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'signing_codes' ? { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'missing' } }) }), gte: async () => ({ count: null, error: { code: '42P01', message: 'missing' } }) }) }) }) }) } : from(t))
    expect(await sign(db, { code: '123456' })).toMatchObject({ status: 503, body: { code: 'codes_not_ready' } })
    expect(db.tables.quote_approvals ?? []).toHaveLength(0)
  })
  it('the app\u2019s view: summary, statement, notice, e-sign notice, fingerprint; 404 for another link, 403 when the gate refuses, 409 with no notice facts', async () => {
    const { db } = repDb()
    if (!db.tables.orgs) db.tables.orgs = [{ id: ORG, logo_url: null, settings: {} }]
    const v = await softWashInPersonView(db.client, rep as never, 'tok')
    expect(v.status).toBe(200)
    expect(v.body).toMatchObject({ ok: true, already: false, fingerprint: fingerprintOf(ctxForTest as QuoteContext), selectedIds: [], codeRequired: false, notice: { deadlineLine: expect.stringContaining('MIDNIGHT') } })
    expect(v.body).toMatchObject({ terms: 'Terms.', discountCents: 0, taxRows: expect.any(Array), dueText: 'Nothing due today', hasOneTime: false, agreeLabel: 'I agree to the service above and agree to the terms.' })
    // Line prices are hidden by default: the app gets no subtotal (it would print $0.00) and no auto lines.
    expect(v.body).not.toHaveProperty('subtotalCents')
    expect(v.body).not.toHaveProperty('autoLines')
    expect(String(v.body.cancelStatement)).toContain('may cancel this transaction')
    expect((v.body.disclosure as { version: string }).version).toBe(ESIGN_CONSENT_VERSION)
    expect(await softWashInPersonView(db.client, rep as never, 'nope')).toMatchObject({ status: 404 })
    gateOk = false
    expect(await softWashInPersonView(db.client, rep as never, 'tok')).toMatchObject({ status: 403 })
    gateOk = true
    cancelFacts = null
    expect(await softWashInPersonView(db.client, rep as never, 'tok')).toMatchObject({ status: 409 })
  })
})
