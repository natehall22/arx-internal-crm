/** @jest-environment node */
/**
 * Scenario E - a funding read FAILS for a company that has no funding plan (roofing, lawn): every void, undo, refund, lost dispute,
 * portal, statement, receipt and reminder must come out exactly as if the funding plan did not exist. Then the same outages for a company
 * with a plan: the money steps still finish, and the client is shown nothing on a guess.
 */
import { admin, exec, makeCompany, must, setOrgSettings, sql, type Company } from './world'
import { seedSignedRoofingJob } from './roofing'
import { signInAs } from './auth-mock'
import { CUSTOMER_MESSAGES_SETTINGS_KEY, DEFAULT_CUSTOMER_MESSAGE_SETTINGS } from '@/lib/customer-messages'
import { deliver, enqueueMessage, scanInvoiceReminders } from '@/lib/customer-messages-db'
import { loadCustomerStatement } from '@/lib/customer-statement'
import { loadFileMoney } from '@/lib/customer-file/overview'
import { doFundingAction, loadFundingPlan } from '@/lib/funding/plan-db'
import { createCustomAmountInvoice, duplicateInvoiceAsDraft, finalizeAndSendInvoice, voidInvoice } from '@/lib/invoices'
import { loadInvoiceDocument } from '@/lib/invoice-document'
import { sendCustomerInvoice } from '@/lib/invoice-email'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { recordJobInvoicePayment } from '@/lib/job-invoice-payment'
import { undoJobPayment } from '@/lib/job-payment-undo'
import { recordJobPayment } from '@/lib/job-payment-record'
import { createPaymentLink } from '@/lib/online-payments/links'
import { loadPayPageView } from '@/lib/online-payments/public'
import { syncReversals } from '@/lib/online-payments/record'
import { sendPaymentReceipt } from '@/lib/payment-receipt'
import { findPortalInvoice, loadPortalHome } from '@/lib/portal/data'

const mockMail: Array<{ to: string; text: string }> = []
const mockNotices: Array<{ problem: string }> = []
const mockSteps: string[] = []
let mockStripe: { refunds: unknown[]; disputes: unknown[] } = { refunds: [], disputes: [] }
jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())
jest.mock('@/lib/setter-email', () => ({ ...jest.requireActual('@/lib/setter-email'), getMailTransport: () => ({ sendMail: async (m: any) => { mockMail.push(m) } }) }))
jest.mock('@/lib/company-links', () => ({ ...jest.requireActual('@/lib/company-links'), orgAppUrl: async () => 'https://app.test', tryOrgAppUrl: async () => 'https://app.test' }))
jest.mock('@/lib/stripe/api', () => ({ ...jest.requireActual('@/lib/stripe/api'), stripeRequest: async (_m: string, path: string) => ({ data: path.includes('refunds') ? mockStripe.refunds : mockStripe.disputes }) }))
jest.mock('@/lib/online-payments/notify', () => ({ ...jest.requireActual('@/lib/online-payments/notify'), notifyOfficeOfPaymentProblem: async (_a: unknown, _o: string, p: any) => { mockNotices.push(p) } }))
jest.mock('@/lib/job-commission-base', () => {
  const real = jest.requireActual('@/lib/job-commission-base')
  return { ...real, syncLotExtrasCommissionBase: async (...a: unknown[]) => { mockSteps.push('lot base'); return real.syncLotExtrasCommissionBase(...a) } }
})

/** The three reads of lib/funding/invoice-payer.ts, each failing on its own: the invoice's link, the lines, the payers. */
const OUTAGES = ['link', 'lines', 'payers', 'all'] as const
type Outage = (typeof OUTAGES)[number]
function broken(what: Outage) {
  const real = admin()
  const bad = (table: string) => { const q = (real as any).from(table); return { select: () => q.select('not_a_column') } }
  return new Proxy(real, {
    get: (t, k) => k !== 'from' ? (t as any)[k] : (table: string) => {
      if (table === 'job_funding_lines' && (what === 'lines' || what === 'all')) return bad(table)
      if (table === 'job_funding_payers' && (what === 'payers' || what === 'all')) return bad(table)
      const q = (t as any).from(table)
      if (table !== 'job_invoices' || (what !== 'link' && what !== 'all')) return q
      return new Proxy(q, { get: (b, m) => m === 'select' ? (cols?: string, o?: unknown) => b.select(cols?.includes('funding_line_id') ? 'not_a_column' : cols, o) : typeof b[m] === 'function' ? b[m].bind(b) : b[m] })
    },
  }) as ReturnType<typeof admin>
}

const inv = (id: string) => sql<any>(`select * from job_invoices where id='${id}'`)[0]
const jobRow = (id: string) => sql<any>(`select status, customer_id from production_jobs where id='${id}'`)[0]
let n = 500
let quiet: jest.SpyInstance
beforeAll(() => { process.env.SMTP_HOST = 'localhost' })
beforeEach(() => { quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined); mockMail.length = 0; mockNotices.length = 0; mockSteps.length = 0; mockStripe = { refunds: [], disputes: [] } })
afterEach(() => quiet.mockRestore())

async function company(name: string, settings: Record<string, unknown>) {
  const co = await makeCompany(name, settings)
  await must(admin().from('orgs').update({ email: 'office@co.test', phone: '7045550100' }).eq('id', co.id).select('id').single(), 'org email')
  signInAs(co.ownerId)
  return co
}
/** A $1,000 job with one sent invoice for all of it. */
async function billed(co: Company) {
  const d = await seedSignedRoofingJob(co, { n: ++n, contractTotal: 1000, salesTax: 0 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: d.jobId })
  const made = await createCustomAmountInvoice(admin(), d.jobId, co.ownerId, 100000, 'Roof')
  await finalizeAndSendInvoice(admin(), made.id, 'pat@example.test')
  return { ...d, invoiceId: made.id as string }
}
async function paid(co: Company, jobId: string, invoiceId: string, amountCents = 100000, payer = 'homeowner') {
  const r = await recordJobInvoicePayment(admin(), co.id, { id: invoiceId, job_id: jobId, status: inv(invoiceId).status }, { amountCents, paidAt: '2026-12-01', method: 'check', payer, createdBy: co.ownerId, sendReceipt: false } as never)
  if (!r.ok) throw new Error(r.error)
  return sql<any>(`select id from job_payments where job_id='${jobId}' order by created_at desc limit 1`)[0].id as string
}
const reminderCtx = (db: ReturnType<typeof admin>, co: Company, today: string) => ({ admin: db, orgId: co.id, timeZone: 'America/New_York', now: new Date(), today, hour: 12, settings: { ...DEFAULT_CUSTOMER_MESSAGE_SETTINGS, enabled: true, invoiceReminder: true, invoiceReminderDays: [0] }, company: { name: 'Co' }, from: { name: 'Co', address: 'office@co.test' }, replyTo: null, appUrl: 'https://x.test', proposalWord: 'quote', sms: null, autoOn: true, blocked: null, budget: { left: 50 }, stats: { sent: 0, skipped: 0, cancelled: 0, failed: 0, blocked: 0, deferred: 0 }, channel: { channel: 'email', addressFor: (c: { email: string | null }) => c.email, send: async () => ({ ok: true, id: 'x' }) } }) as never

describe.each(OUTAGES)('no plan, "%s" read failing', (what) => {
  let co: Company
  const db = broken(what)
  beforeAll(async () => { co = await company(`Roofers ${what}`, { profile: { id: 'roofing', version: 1 }, features: { customerPortal: true, customerMessages: true } }) })

  it('E1 undo: the money comes off, the invoice reopens and the job goes back from collected', async () => {
    const j = await billed(co)
    const p = await paid(co, j.jobId, j.invoiceId)
    exec(`update production_jobs set status='collected' where id='${j.jobId}'`)
    expect(await undoJobPayment(db, { orgId: co.id, jobId: j.jobId, paymentId: p, reason: 'Bounced', actor: { id: co.ownerId, isOwner: true } })).toMatchObject({ ok: true, alreadyUndone: false })
    expect(inv(j.invoiceId).status).toBe('sent')
    expect(jobRow(j.jobId).status).toBe('complete')
  })

  it('E2 void: with and without money on it, every step after it runs, and the copy works', async () => {
    const j = await billed(co)
    mockSteps.length = 0 // issuing it ran the same step
    expect(await voidInvoice(db, j.invoiceId, 'Wrong')).toMatchObject({ status: 'void' })
    expect(mockSteps).toEqual(['lot base'])
    expect((await duplicateInvoiceAsDraft(db, j.invoiceId, co.ownerId)).id).toBeTruthy()
    const k = await billed(co)
    await paid(co, k.jobId, k.invoiceId, 40000)
    mockSteps.length = 0
    expect(await voidInvoice(db, k.invoiceId, 'Wrong', { releaseCents: 40000, userId: co.ownerId })).toMatchObject({ status: 'void' })
    expect(mockSteps).toEqual(['lot base'])
  })

  it.each(['refund', 'dispute'] as const)('E3 Stripe %s: the money comes off once and a lost dispute is told to the office', async (kind) => {
    const j = await billed(co)
    const p = await paid(co, j.jobId, j.invoiceId)
    const pi = `pi_${what}_${kind}_${j.jobId}`
    await must(admin().from('online_payments').insert({ org_id: co.id, account_id: 'acct_1', kind: 'checkout', invoice_id: j.invoiceId, payment_intent_id: pi, amount_cents: 100000, status: 'succeeded', job_payment_id: p }).select('id').single(), 'online payment')
    if (kind === 'refund') mockStripe.refunds = [{ id: `re_${pi}`, status: 'succeeded', amount: 30000, created: 1 }]
    else mockStripe.disputes = [{ id: `dp_${pi}`, status: 'lost', amount: 100000, created: 1 }]
    for (let i = 0; i < 2; i++) expect(await syncReversals(db, { org_id: co.id, account_id: 'acct_1' } as never, pi)).toBe('recorded')
    expect(sql<any>(`select sum(applied_cents)::int c from invoice_payments where invoice_id='${j.invoiceId}'`)[0].c).toBe(kind === 'refund' ? 70000 : 0)
    expect(mockNotices.map((x) => x.problem)).toEqual(kind === 'refund' ? [] : ['dispute'])
  })

  it('E4 what the customer sees and is sent: portal, balance, statement, invoice, pay page, receipt, reminder', async () => {
    const j = await billed(co)
    await paid(co, j.jobId, j.invoiceId, 25000)
    await recordJobPayment(admin(), { orgId: co.id, jobId: j.jobId, paidAt: new Date().toISOString().slice(0, 10), amountCents: 5000, paymentType: 'other', method: 'check', payer: 'financing', createdBy: co.ownerId } as never)
    const s = { sessionId: 's', orgId: co.id, customerId: j.customerId }
    const strip = (h: any) => ({ invoices: h.invoices, jobs: h.jobs.map((x: any) => x.money) })
    const fine = strip(await loadPortalHome(admin(), s))
    expect(fine.invoices).toHaveLength(1)
    expect(fine.jobs[0]).toMatchObject({ totalCents: 100000 })
    expect(strip(await loadPortalHome(db, s))).toEqual(fine)
    expect(await findPortalInvoice(db, s, j.invoiceId)).toMatchObject({ id: j.invoiceId })
    expect(await loadCustomerStatement(db, co.id, j.customerId)).toEqual(await loadCustomerStatement(admin(), co.id, j.customerId))
    expect(await loadInvoiceDocument(db, co.id, inv(j.invoiceId))).toEqual(await loadInvoiceDocument(admin(), co.id, inv(j.invoiceId)))
    expect(await sendCustomerInvoice(db, co.id, inv(j.invoiceId), null, { payUrl: 'https://pay.test/x' })).toMatchObject({ ok: true })
    expect(mockMail.some((m) => m.text?.includes('https://pay.test/x'))).toBe(true)
    mockMail.length = 0
    expect((await createPaymentLink(db, co.id, { kind: 'invoice', invoiceId: j.invoiceId }, null)).url).toContain('/pay/')
    const op = { ready: true, featureOn: true, settings: { allowPartial: false, bankPayments: false, autopay: false }, account: null } as never
    expect(await loadPayPageView(db, { id: 'l', org_id: co.id, kind: 'invoice', invoice_id: j.invoiceId, customer_id: null } as never, op)).toMatchObject({ state: 'pay' })
    const before = sql<any>(`select settings from orgs where id='${co.id}'`)[0].settings
    await setOrgSettings(co.id, { [CUSTOMER_MESSAGES_SETTINGS_KEY]: { paymentReceipt: true } })
    try {
      const r = { paymentId: 'p', amountCents: 100, paidAt: '2026-12-01', method: 'check', payer: 'homeowner' }
      expect(await sendPaymentReceipt(db, co.id, { ...r, invoiceId: j.invoiceId })).toBe('sent')
      expect(await sendPaymentReceipt(db, co.id, { ...r, jobId: j.jobId, jobRemainingCents: 70000 })).toBe('sent')
      expect(mockMail.filter((m) => m.to.startsWith('pat') && m.text?.includes('$700.00'))).toHaveLength(2)
    } finally { await setOrgSettings(co.id, before) }
    const ctx = reminderCtx(db, co, String(inv(j.invoiceId).due_at ?? inv(j.invoiceId).issued_at).slice(0, 10))
    await scanInvoiceReminders(ctx)
    expect(sql<any>(`select count(*)::int c from customer_messages where org_id='${co.id}' and refs->>'invoiceId'='${j.invoiceId}'`)[0].c).toBe(1)
    const row = await enqueueMessage(admin(), co.id, { kind: 'invoice_reminder', channel: 'email', key: `t:${j.invoiceId}`, customerId: j.customerId, refs: { invoiceId: j.invoiceId, step: 0 }, sendAfter: new Date() } as never)
    expect(await deliver(ctx, row!)).toBe('sent')
    const jobs = sql<any>(`select id, status, sale_amount::float from production_jobs where id='${j.jobId}'`)
    expect((await loadFileMoney(db, { canViewJobBilling: true, viewer: { orgId: co.id, role: 'admin' }, records: { jobs }, customer: { id: j.customerId } } as never)).failed).toBe(false)
  })
})

describe('a company WITH a plan', () => {
  let co: Company
  const act = async (jobId: string, a: string, i: Record<string, unknown>) => {
    const r = await doFundingAction(admin(), { id: co.ownerId, org_id: co.id, role: 'admin' }, jobId, a, i)
    if (!r.ok) throw new Error(`${a}: ${r.error}`)
    return r
  }
  const plan = async (jobId: string) => { const s = await loadFundingPlan({ admin: admin(), orgId: co.id, jobId }); if (!s.ready || !s.view) throw new Error('no plan'); return s.view }
  beforeAll(async () => { co = await company('Homes outage', { profile: { id: 'home_builder', version: 13 }, features: { projectTools: true, fundingPlan: true } }) })
  /** Draw 1 bills $900; `bankPaid` came in as `payer`; the client is marked for the rest. */
  async function short(bankPaid: number, payer = 'financing') {
    const d = await seedSignedRoofingJob(co, { n: ++n, contractTotal: 1000, salesTax: 0, customerName: 'Hart' })
    await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: d.jobId })
    await act(d.jobId, 'start', { payers: [{ kind: 'buyer', name: 'Hart' }, { kind: 'bank', name: 'First Bank', held_percent: 10 }] })
    const by = Object.fromEntries((await plan(d.jobId)).payers.map((p) => [p.kind, p.id]))
    await act(d.jobId, 'add_lines', { key: 'k', lines: [{ payer_id: by.bank, kind: 'draw', label: 'Draw 1', amount_cents: 100000 }] })
    const line = (await plan(d.jobId)).lines[0]
    await act(d.jobId, 'ask', { line_id: line.id })
    const one = (await act(d.jobId, 'approve', { line_id: line.id, approved_cents: 100000 })).invoiceId!
    await finalizeAndSendInvoice(admin(), one, 'b@bank.test')
    const bankPayment = await paid(co, d.jobId, one, bankPaid, payer)
    await act(d.jobId, 'mark_short', { line_id: line.id, payer_id: by.buyer })
    return { ...d, one, bankPayment, lineId: line.id, by }
  }
  const undo = (db: ReturnType<typeof admin>, jobId: string, paymentId: string) => undoJobPayment(db, { orgId: co.id, jobId, paymentId, reason: 'x', actor: { id: co.ownerId, isOwner: true } })

  it.each(OUTAGES)('E5 "%s" failing never stops an undo or a void; the client is shown nothing', async (what) => {
    const s = await short(87000)
    exec(`update production_jobs set status='collected' where id='${s.jobId}'`)
    expect(await undo(broken(what), s.jobId, s.bankPayment)).toMatchObject({ ok: true })
    expect(jobRow(s.jobId).status).toBe('complete')
    expect(inv(s.one).status).toBe('sent')
    expect((await loadPortalHome(broken(what), { sessionId: 's', orgId: co.id, customerId: s.customerId }))!.invoices).toEqual([])
    mockSteps.length = 0
    expect(await voidInvoice(broken(what), s.one, 'x')).toMatchObject({ status: 'void' })
    expect(mockSteps).toEqual(['lot base'])
  })

  it('E6 the client paid the rest, then the bank\'s money bounced: the client\'s payment stays on the statement, under the job', async () => {
    const s = await short(87000)
    await paid(co, s.jobId, s.one, 3000, 'homeowner')
    exec(`update job_payments set paid_at=current_date where job_id='${s.jobId}'`)
    await undo(admin(), s.jobId, s.bankPayment)
    const st = (await loadCustomerStatement(admin(), co.id, s.customerId))!
    expect(st.open).toEqual([])
    expect(st.payments).toMatchObject([{ amountCents: 3000, invoiceNumber: `Job ${s.jobNumber}` }])
    expect(JSON.stringify(st)).not.toContain(inv(s.one).invoice_number)
  })

  it('E7 the same Undo sent again from a stale screen leaves a newer mark alone', async () => {
    const s = await short(87000)
    await undo(admin(), s.jobId, s.bankPayment)
    await paid(co, s.jobId, s.one, 80000, 'financing')
    await act(s.jobId, 'mark_short', { line_id: s.lineId, payer_id: s.by.buyer })
    expect(await undo(admin(), s.jobId, s.bankPayment)).toMatchObject({ ok: true, alreadyUndone: true })
    expect((await plan(s.jobId)).lines[0]).toMatchObject({ shortPayerId: s.by.buyer, paidBy: 'homeowner' })
  })

  it('E8 the bank\'s payment was saved as the customer\'s: the plan says to check who paid, and the draw stays the bank\'s', async () => {
    const s = await short(87000, 'homeowner')
    expect((await plan(s.jobId)).lines[0]).toMatchObject({ checkWhoPaid: true, paidBy: 'financing', owesPayerId: s.by.bank })
    expect((await loadPortalHome(admin(), { sessionId: 's', orgId: co.id, customerId: s.customerId }))!.invoices).toEqual([])
    const right = await short(87000)
    expect((await plan(right.jobId)).lines[0]).toMatchObject({ checkWhoPaid: false, paidBy: 'homeowner' })
  })
})
