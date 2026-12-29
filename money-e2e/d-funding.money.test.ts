/** @jest-environment node */
/**
 * Scenario D - the funding plan (home builder) on the REAL database: SQL functions of migration 202612290100, through the app's own
 * action functions. The plan's own $500,000 example first, then every way it can go wrong. Commission, sale amount, paid in full and
 * payments are read back after each step: the plan must never move them.
 */
import { admin, cents, exec, makeCompany, makeUser, must, setOrgSettings, sql, type Company } from './world'
import { seedSignedRoofingJob, signChangeOrder, type RoofingDeal } from './roofing'
import { signInAs } from './auth-mock'
import { loadDrawsQueue } from '@/lib/funding/today'
import { addedDaysOf, afterChangeOrderSigned, confirmAddedDays, waitingAddedDays, changeOrderChoices, changeOrderExtraColumns } from '@/lib/funding/change-orders'
import { loadDrawRequest } from '@/lib/funding/draw-request-db'
import { GET as photoGET } from '@/app/api/ops/jobs/[id]/photos/[photoId]/download/route'
import { doFundingAction, jobsWithFundingPlan, loadFundingPlan, placeSignedChangeOrder } from '@/lib/funding/plan-db'
import { heldFor, type FundingLine, type FundingView } from '@/lib/funding/plan'
import { duplicateInvoiceAsDraft, finalizeAndSendInvoice, updateInvoiceItem, voidInvoice } from '@/lib/invoices'
import { recordJobInvoicePayment } from '@/lib/job-invoice-payment'
import { loadInvoicePayers, loadOpenJobInvoices } from '@/lib/job-open-invoices'
import { undoJobPayment } from '@/lib/job-payment-undo'
import { recordJobPayment } from '@/lib/job-payment-record'
import { assignInstallTrade } from '@/lib/install-schedule-assign'
import { jobCollections } from '@/lib/job-collection-db'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { loadBillableJobs } from '@/lib/invoice-batch-db'
import { CUSTOMER_MESSAGES_SETTINGS_KEY, DEFAULT_CUSTOMER_MESSAGE_SETTINGS } from '@/lib/customer-messages'
import { deliver, enqueueMessage, scanInvoiceReminders } from '@/lib/customer-messages-db'
import { listInvoices } from '@/lib/ai-connector/tools/invoices'
import { loadFileMoney } from '@/lib/customer-file/overview'
import { loadCustomerStatement } from '@/lib/customer-statement'
import { loadInvoiceDocument } from '@/lib/invoice-document'
import { renderInvoiceEmail, sendCustomerInvoice } from '@/lib/invoice-email'
import { createPaymentLink } from '@/lib/online-payments/links'
import { loadPayPageView } from '@/lib/online-payments/public'
import { sendPaymentReceipt } from '@/lib/payment-receipt'
import { findPortalInvoice, loadPortalHome } from '@/lib/portal/data'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { loadOwedByCustomer } from '@/lib/visit-collections-db'
import { POST as invoicesPOST, GET as invoicesGET } from '@/app/api/ops/jobs/[id]/invoices/route'
import { GET as fundingGET, POST as fundingPOST } from '@/app/api/ops/jobs/[id]/funding/route'
import { POST as cancelPOST, DELETE as uncancelDELETE } from '@/app/api/ops/jobs/[id]/cancel/route'
import { GET as historyGET } from '@/app/api/ops/jobs/[id]/history/route'

jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())
jest.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`) }, useRouter: () => ({ back() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/files/stored-document', () => ({ ...jest.requireActual('@/lib/files/stored-document'), signStoredDocument: async (_a: unknown, _o: string, path: string) => `https://files.test/${path}` }))
let mockPlanUnreadable = false
jest.mock('@/lib/org-features-server', () => {
  const real = jest.requireActual('@/lib/org-features-server')
  return { ...real, isOrgFeatureOn: async (org: string, feature: string) => (mockPlanUnreadable ? false : real.isOrgFeatureOn(org, feature)), getOrgFeatureState: async (org: string) => { const s = await real.getOrgFeatureState(org); return mockPlanUnreadable ? { ...s, entitled: undefined, failed: true, features: { ...s.features, fundingPlan: false } } : s } }
})
const mockMail: Array<{ to: string; subject: string; html: string; text: string }> = []
jest.mock('@/lib/setter-email', () => ({ ...jest.requireActual('@/lib/setter-email'), getMailTransport: () => ({ sendMail: async (m: any) => { mockMail.push(m) } }) }))

let co: Company
let n = 100
const BUILDER = { profile: { id: 'home_builder', version: 13 }, features: { projectTools: true, fundingPlan: true } }

beforeAll(async () => {
  co = await makeCompany('Test Homes', BUILDER)
  signInAs(co.ownerId)
})

const owner = () => ({ id: co.ownerId, org_id: co.id, role: 'admin' })
async function house(total: number): Promise<RoofingDeal> {
  const d = await seedSignedRoofingJob(co, { n: ++n, contractTotal: total, salesTax: 0, customerName: 'Hart Family' })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: d.jobId })
  return d
}
const act = (jobId: string, action: string, input: Record<string, unknown> = {}) => doFundingAction(admin(), owner(), jobId, action, input)
async function ok(jobId: string, action: string, input: Record<string, unknown> = {}) {
  const r = await act(jobId, action, input)
  if (!r.ok) throw new Error(`${action}: ${r.error}`)
  return r
}
async function refused(jobId: string, action: string, input: Record<string, unknown>, code: string) {
  const r = await act(jobId, action, input)
  expect(r).toMatchObject({ ok: false, code })
}
async function plan(jobId: string): Promise<FundingView> {
  const s = await loadFundingPlan({ admin: admin(), orgId: co.id, jobId })
  if (!s.ready || !s.view) throw new Error('no plan')
  return s.view
}
const line = async (jobId: string, label: string): Promise<FundingLine> => {
  const l = (await plan(jobId)).lines.find((x) => x.label === label)
  if (!l) throw new Error(`no line ${label}`)
  return l
}
const inv = (id: string) => sql<any>(`select * from job_invoices where id='${id}'`)[0]
async function send(invoiceId: string) { await finalizeAndSendInvoice(admin(), invoiceId, 'x@example.test') }
async function pay(jobId: string, invoiceId: string, amountCents: number) {
  const r = await recordJobInvoicePayment(admin(), co.id, { id: invoiceId, job_id: jobId, status: inv(invoiceId).status }, { amountCents, paidAt: '2026-12-01', method: 'check', payer: 'other', createdBy: co.ownerId, sendReceipt: false } as never)
  if (!r.ok) throw new Error(r.error)
}
const money = (jobId: string) => sql<any>(`select sale_amount, commission_comp_base from production_jobs where id='${jobId}'`)[0]
/** Buyer + bank holding `percent`; draws of `draws` cents each under the bank. */
async function planned(total: number, o: { deposit?: number; draws?: number[]; percent?: number } = {}) {
  const d = await house(total)
  await ok(d.jobId, 'start', { payers: [{ kind: 'buyer', name: 'Hart Family' }, { kind: 'bank', name: 'First Bank', held_percent: o.percent ?? 10, loan_number: 'L-77' }] })
  const v = await plan(d.jobId)
  const buyer = v.payers.find((p) => p.kind === 'buyer')!.id
  const bank = v.payers.find((p) => p.kind === 'bank')!.id
  if (o.deposit) await ok(d.jobId, 'add_lines', { lines: [{ payer_id: buyer, kind: 'deposit', label: 'Deposit', amount_cents: o.deposit }], key: 'dep' })
  if (o.draws) await ok(d.jobId, 'add_lines', { lines: o.draws.map((a, i) => ({ payer_id: bank, kind: 'draw', label: `Draw ${i + 1}`, amount_cents: a })), key: 'draws' })
  return { d, job: d.jobId, buyer, bank }
}
async function draw(job: string, label: string) {
  const l = await line(job, label)
  await ok(job, 'ask', { line_id: l.id, version: l.version })
  const r = await ok(job, 'approve', { line_id: l.id, version: l.version + 1, approved_cents: l.amountCents })
  await send(r.invoiceId!)
  return r.invoiceId!
}

describe('the $500,000 house', () => {
  let p: Awaited<ReturnType<typeof planned>>
  it('D1 lines add up; three draws in, held money counted, base and sale amount untouched', async () => {
    p = await planned(500000, { deposit: 2500000, draws: [9500000, 9500000, 9500000, 9500000, 9500000] })
    const before = money(p.job)
    const dep = await ok(p.job, 'bill', { line_id: (await line(p.job, 'Deposit')).id })
    expect(inv(dep.invoiceId!)).toMatchObject({ total_cents: 2500000, invoice_kind: 'deposit', status: 'draft' })
    await send(dep.invoiceId!)
    await pay(p.job, dep.invoiceId!, 2500000)
    for (const k of ['Draw 1', 'Draw 2', 'Draw 3']) await pay(p.job, await draw(p.job, k), 8550000)
    const four = await line(p.job, 'Draw 4')
    await ok(p.job, 'ask', { line_id: four.id })
    await signChangeOrder(co, p.d, { coNumber: 'CO-001', original: 500000, updated: 512000 })
    await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: p.job })
    let v = await plan(p.job)
    expect(v).toMatchObject({ contractCents: 51200000, inCents: 28150000, askedCents: 9500000, heldCents: 2850000, notPlacedCents: 1200000 })
    expect(v.changeOrdersToPlace.map((c) => [c.number, c.placeCents])).toEqual([['CO-001', 1200000]])
    await ok(p.job, 'add_lines', { lines: [{ payer_id: p.buyer, kind: 'change_order', label: 'Change order 1', amount_cents: 1200000, change_order_id: v.changeOrdersToPlace[0].id }], key: 'co' })
    v = await plan(p.job)
    expect(v.notPlacedCents).toBe(0)
    expect(v.payers.map((x) => [x.kind, x.placedCents])).toEqual([['buyer', 3700000], ['bank', 47500000]])
    expect(v.lines.map((l) => l.state)).toEqual(['paid', 'paid', 'paid', 'paid', 'asked', 'not_ready', 'not_ready'])
    expect(cents(money(p.job).sale_amount) - cents(before.sale_amount)).toBe(1200000)
    expect(cents(money(p.job).commission_comp_base) - cents(before.commission_comp_base)).toBe(1200000)
  })

  it('D2 finish the house: held money given back in two parts, every invoice adds up to the contract, then paid in full', async () => {
    const four = await line(p.job, 'Draw 4')
    const a4 = await ok(p.job, 'approve', { line_id: four.id, approved_cents: 9500000 })
    await send(a4.invoiceId!)
    await pay(p.job, a4.invoiceId!, 8550000)
    await pay(p.job, await draw(p.job, 'Draw 5'), 8550000)
    const c1 = await ok(p.job, 'bill', { line_id: (await line(p.job, 'Change order 1')).id })
    await send(c1.invoiceId!)
    await pay(p.job, c1.invoiceId!, 1200000)
    expect(await plan(p.job)).toMatchObject({ heldCents: 4750000, inCents: 46450000, notPlacedCents: 0 })
    expect((await jobCollections(admin(), co.id, [p.job])).get(p.job)!.paidInFull).toBe(false)

    const r = await ok(p.job, 'release_held', { payer_id: p.bank, amount_cents: 4750000, label: 'Held money', key: 'h1' })
    await refused(p.job, 'release_held', { payer_id: p.bank, amount_cents: 1, key: 'h2' }, 'more_than_held')
    await ok(p.job, 'ask', { line_id: r.lineId })
    // The bank gives back 30,000 now; the other 17,500 becomes its own line.
    const part = await ok(p.job, 'approve', { line_id: r.lineId, approved_cents: 3000000 })
    expect((await plan(p.job)).heldCents).toBe(1750000)
    await send(part.invoiceId!)
    await pay(p.job, part.invoiceId!, 3000000)
    await ok(p.job, 'ask', { line_id: part.restLineId })
    const last = await ok(p.job, 'approve', { line_id: part.restLineId, approved_cents: 1750000 })
    await send(last.invoiceId!)
    await pay(p.job, last.invoiceId!, 1750000)
    const v = await plan(p.job)
    expect(v).toMatchObject({ heldCents: 0, inCents: 51200000, notPlacedCents: 0, billedUnpaidCents: 0, overReleasedCents: 0 })
    expect(sql<any>(`select sum(total_cents)::int c from job_invoices where job_id='${p.job}' and status<>'void'`)[0].c).toBe(51200000)
    expect((await jobCollections(admin(), co.id, [p.job])).get(p.job)!.paidInFull).toBe(true)
  })
})

it('D3 rounding: odd percents and odd cents always add back to the line, and the app and the database round the same', async () => {
  for (const [amount, percent] of [[3333333, 10], [100001, 7.5], [1005, 10], [99999999, 12.35], [777, 33.33]] as const) {
    const bps = Math.round(percent * 100)
    expect(sql<any>(`select funding_held_for('draw', ${amount}, ${bps}) h`)[0].h).toBe(heldFor('draw', amount, bps))
  }
  const { job } = await planned(100000, { draws: [3333333, 3333333, 3333334], percent: 7.35 })
  for (const k of ['Draw 1', 'Draw 2', 'Draw 3']) await draw(job, k)
  const v = await plan(job)
  expect(v.lines.reduce((t, l) => t + l.invoice!.billedCents, 0) + v.heldCents).toBe(10000000)
  // Everything held goes back in one invoice, to the cent.
  const r = await ok(job, 'release_held', { payer_id: v.payers[1].id, amount_cents: v.heldCents, key: 'h' })
  await ok(job, 'ask', { line_id: r.lineId })
  await ok(job, 'approve', { line_id: r.lineId, approved_cents: v.heldCents })
  expect(sql<any>(`select sum(total_cents)::int c from job_invoices where job_id='${job}'`)[0].c).toBe(10000000)
})

it('D4 the percent changes after a draw was asked for: asked and billed draws keep what they were asked with', async () => {
  const { job, bank } = await planned(200000, { draws: [10000000, 10000000] })
  await draw(job, 'Draw 1')
  const two = await line(job, 'Draw 2')
  await ok(job, 'save_payer', { payer_id: bank, held_percent: 5 })
  expect((await line(job, 'Draw 1')).heldCents).toBe(1000000)
  expect((await line(job, 'Draw 2')).heldCents).toBe(500000)
  await ok(job, 'ask', { line_id: two.id })
  await ok(job, 'save_payer', { payer_id: bank, held_percent: 20 })
  expect((await line(job, 'Draw 2')).heldCents).toBe(500000)
})

it('D5 the bank approves less: invoice for that, the rest is its own line, for the bank or for the buyer; the plan still adds up', async () => {
  const { job, buyer, bank } = await planned(200000, { draws: [10000000, 10000000] })
  const one = await line(job, 'Draw 1')
  await ok(job, 'ask', { line_id: one.id })
  const r = await ok(job, 'approve', { line_id: one.id, approved_cents: 8000000 })
  expect(inv(r.invoiceId!).total_cents).toBe(7200000)
  let v = await plan(job)
  expect(v.lines.map((l) => [l.label, l.amountCents, l.payerId, l.state])).toEqual([['Draw 1', 8000000, bank, 'invoice_draft'], ['Draw 1 (rest)', 2000000, bank, 'not_ready'], ['Draw 2', 10000000, bank, 'not_ready']])
  expect(v.notPlacedCents).toBe(0)
  // What was asked and what was approved stay on the line, apart from the plan.
  expect(v.lines[0]).toMatchObject({ askedCents: 10000000, approvedCents: 8000000, heldCents: 800000, partApproved: true, invoice: expect.objectContaining({ billedCents: 7200000 }) })
  expect(v.lines[1]).toMatchObject({ askedCents: null, approvedCents: null, partApproved: false })
  const two = await line(job, 'Draw 2')
  await ok(job, 'ask', { line_id: two.id })
  await refused(job, 'approve', { line_id: two.id, approved_cents: 10000001 }, 'more_than_asked')
  await ok(job, 'approve', { line_id: two.id, approved_cents: 9000000, held_cents: 0, rest_payer_id: buyer })
  v = await plan(job)
  expect(v.lines.find((l) => l.label === 'Draw 2 (rest)')).toMatchObject({ payerId: buyer, amountCents: 1000000, can: expect.objectContaining({ bill: true, ask: false }) })
  expect(v).toMatchObject({ notPlacedCents: 0, heldCents: 800000 })
})

it('D6 a draw invoice is voided: the line is approved again, billed again once, and nothing is billed twice', async () => {
  const { job } = await planned(200000, { draws: [10000000, 10000000] })
  const id = await draw(job, 'Draw 1')
  await voidInvoice(admin(), id, 'Wrong date')
  let l = await line(job, 'Draw 1')
  expect(l).toMatchObject({ state: 'approved', invoice: null, can: { bill: true, pullBack: true, edit: false } })
  expect((await plan(job)).heldCents).toBe(0)
  await refused(job, 'approve', { line_id: l.id, approved_cents: 10000000 }, 'already_approved')
  const again = await ok(job, 'bill', { line_id: l.id })
  expect((await ok(job, 'bill', { line_id: l.id }))).toMatchObject({ duplicate: true, invoiceId: again.invoiceId })
  expect(inv(again.invoiceId!).total_cents).toBe(9000000)
  // Or pulled back and changed instead.
  await voidInvoice(admin(), again.invoiceId!, 'Bank changed the stage')
  l = await line(job, 'Draw 1')
  await ok(job, 'pull_back', { line_id: l.id, reason: 'New stage' })
  await ok(job, 'edit_line', { line_id: l.id, amount_cents: 9000000 })
  expect(await line(job, 'Draw 1')).toMatchObject({ state: 'not_ready', heldCents: 900000 })
})

it('D7 a copy of a voided draw invoice takes its place on the plan; a second copy or a later Bill cannot make two', async () => {
  const { job } = await planned(200000, { draws: [10000000, 10000000] })
  const id = await draw(job, 'Draw 1')
  await voidInvoice(admin(), id, 'Typo')
  const copy = await duplicateInvoiceAsDraft(admin(), id, co.ownerId)
  const l = await line(job, 'Draw 1')
  expect(l.invoice?.id).toBe(copy.id)
  expect(await ok(job, 'bill', { line_id: l.id })).toMatchObject({ duplicate: true, invoiceId: copy.id })
  const second = await duplicateInvoiceAsDraft(admin(), id, co.ownerId)
  expect(inv(second.id).funding_line_id).toBeNull()
  expect((await plan(job)).otherInvoices.map((i) => i.id)).toEqual([second.id])
})

it('D7b a copy is not put on a line that was pulled back, changed or taken off since: it stays off the plan and is shown', async () => {
  const { job } = await planned(300000, { draws: [10000000, 10000000, 10000000] })
  const id = await draw(job, 'Draw 1')
  await voidInvoice(admin(), id, 'x')
  await ok(job, 'pull_back', { line_id: (await line(job, 'Draw 1')).id })
  const copy = await duplicateInvoiceAsDraft(admin(), id, co.ownerId)
  let v = await plan(job)
  expect(v.lines[0]).toMatchObject({ state: 'not_ready', invoice: null })
  expect(v.otherInvoices.map((i) => i.id)).toEqual([copy.id])
  await ok(job, 'remove_line', { line_id: v.lines[0].id })
  const again = await duplicateInvoiceAsDraft(admin(), id, co.ownerId)
  v = await plan(job)
  expect(v.otherInvoices.map((i) => i.id).sort()).toEqual([copy.id, again.id].sort())
  // Copy and Bill at the same moment: one invoice on the line.
  const two = await draw(job, 'Draw 2')
  await voidInvoice(admin(), two, 'x')
  const l = await line(job, 'Draw 2')
  await Promise.all([duplicateInvoiceAsDraft(admin(), two, co.ownerId), act(job, 'bill', { line_id: l.id })])
  expect(sql<any>(`select count(*)::int c from job_invoices where funding_line_id='${l.id}' and status<>'void'`)[0].c).toBe(1)
})

it('D8 the draft invoice is edited: the plan says so, and takes the new amount when told to', async () => {
  const { job } = await planned(200000, { draws: [10000000, 10000000] })
  const one = await line(job, 'Draw 1')
  await ok(job, 'ask', { line_id: one.id })
  const r = await ok(job, 'approve', { line_id: one.id, approved_cents: 10000000 })
  const item = sql<any>(`select id from job_invoice_items where invoice_id='${r.invoiceId}'`)[0].id
  await updateInvoiceItem(admin(), r.invoiceId!, item, { unit_price_cents: 8500000 })
  expect(await line(job, 'Draw 1')).toMatchObject({ invoiceDiffCents: -500000, can: expect.objectContaining({ matchInvoice: true }) })
  await ok(job, 'match_invoice', { line_id: one.id })
  const v = await plan(job)
  expect(v.lines[0]).toMatchObject({ amountCents: 9500000, heldCents: 1000000, invoiceDiffCents: 0 })
  expect(v.notPlacedCents).toBe(500000)
})

it('D9 a credit lowers the contract: off a line not billed; when all is billed it is owed back', async () => {
  const { job, d } = await planned(200000, { draws: [10000000, 10000000] })
  await draw(job, 'Draw 1')
  await signChangeOrder(co, d, { coNumber: 'CO-001', original: 200000, updated: 197000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  let v = await plan(job)
  expect(v).toMatchObject({ notPlacedCents: -300000, over: { cents: 300000, lowerCents: 300000, pullBackCents: 0, held: [], owedBackCents: 0 }, changeOrdersToPlace: [] })
  await ok(job, 'edit_line', { line_id: v.lines[1].id, amount_cents: 9700000 })
  await draw(job, 'Draw 2')
  expect((await plan(job)).notPlacedCents).toBe(0)
  await signChangeOrder(co, d, { coNumber: 'CO-002', original: 197000, updated: 196000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  v = await plan(job)
  // $196,000 contract, $177,300 billed, $19,700 held: nothing is owed back, $1,000 less will be released.
  expect(v.over).toMatchObject({ cents: 100000, lowerCents: 0, pullBackCents: 0, held: [{ cents: 100000 }], owedBackCents: 0 })
  const bank = v.over!.held[0].payerId
  const billed = () => sql<any>(`select sum(total_cents)::int c from job_invoices where job_id='${job}' and status<>'void'`)[0].c
  const was = billed()
  await refused(job, 'lower_held', { payer_id: bank, amount_cents: 100001, over_cents: 100000 }, 'line_changed')
  await refused(job, 'lower_held', { payer_id: bank, amount_cents: 100000 }, 'line_changed')
  const taps = await Promise.all([1, 2, 3].map(() => act(job, 'lower_held', { payer_id: bank, amount_cents: 100000, over_cents: 100000 })))
  expect(taps.filter((r) => r.ok && !r.duplicate)).toHaveLength(1)
  v = await plan(job)
  expect(v).toMatchObject({ over: null, notPlacedCents: 0, heldCents: 1870000 })
  expect(v.lines.every((l) => l.invoiceDiffCents === 0)).toBe(true)
  expect(billed()).toBe(was)
  // More billed than the contract is the only thing owed back.
  await signChangeOrder(co, d, { coNumber: 'CO-003', original: 196000, updated: 177000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  expect((await plan(job)).over).toMatchObject({ cents: 1900000, held: [{ cents: 1870000 }], owedBackCents: 30000 })
})

it('D9b held money is only part of what is too much: two people tap Lower it, and held drops once', async () => {
  const { job, d, bank } = await planned(200000, { draws: [2000000, 18000000] })
  await draw(job, 'Draw 1')
  await signChangeOrder(co, d, { coNumber: 'CO-001', original: 200000, updated: 15000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  // $185,000 too much: $180,000 is on a line nobody asked for, so only $2,000 of it can come off held money.
  let v = await plan(job)
  expect(v.over).toMatchObject({ cents: 18500000, lowerCents: 18000000, held: [{ cents: 200000 }] })
  // Half of what is held, so a second take would still fit under both limits.
  const tap = () => act(job, 'lower_held', { payer_id: bank, amount_cents: 100000, over_cents: 18500000 })
  const taps = await Promise.all([tap(), tap()])
  expect(taps.filter((r) => r.ok)).toHaveLength(1)
  expect(taps.find((r) => !r.ok)).toMatchObject({ code: 'line_changed' })
  expect(await tap()).toMatchObject({ ok: false, code: 'line_changed' })
  v = await plan(job)
  expect(v.heldCents).toBe(100000)
  expect(v.over).toMatchObject({ cents: 18400000 })
})

it('D9c all held money is already on its own line: lower that line, then what the bank holds, and the plan fits again', async () => {
  const { job, d, bank } = await planned(200000, { draws: [10000000, 10000000] })
  await draw(job, 'Draw 1'); await draw(job, 'Draw 2')
  const back = await ok(job, 'release_held', { payer_id: bank, amount_cents: 2000000, label: 'Held money', key: 'all' })
  await signChangeOrder(co, d, { coNumber: 'CO-001', original: 200000, updated: 195000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  expect((await plan(job)).over).toMatchObject({ cents: 500000, held: [], heldLines: [{ id: back.lineId, cents: 500000, asked: false }], owedBackCents: 0 })
  await ok(job, 'edit_line', { line_id: back.lineId, amount_cents: 1500000 })
  expect((await plan(job)).over).toMatchObject({ held: [{ payerId: bank, cents: 500000 }], heldLines: [] })
  await ok(job, 'lower_held', { payer_id: bank, amount_cents: 500000, over_cents: 500000 })
  expect(await plan(job)).toMatchObject({ over: null, notPlacedCents: 0, heldCents: 1500000 })
})

it('D10 held money given back early is fine up to what is held; its draw voided after that is flagged, not hidden', async () => {
  const { job, bank } = await planned(200000, { draws: [10000000, 10000000] })
  await refused(job, 'release_held', { payer_id: bank, amount_cents: 100, key: 'a' }, 'more_than_held')
  const id = await draw(job, 'Draw 1')
  const r = await ok(job, 'release_held', { payer_id: bank, amount_cents: 1000000, key: 'b' })
  // The draw is voided while the release waits: the release can no longer be asked for.
  await voidInvoice(admin(), id, 'x')
  await refused(job, 'ask', { line_id: r.lineId }, 'more_than_held')
  await ok(job, 'bill', { line_id: (await line(job, 'Draw 1')).id })
  await ok(job, 'ask', { line_id: r.lineId })
  await ok(job, 'approve', { line_id: r.lineId, approved_cents: 1000000 })
  await voidInvoice(admin(), (await line(job, 'Draw 1')).invoice!.id, 'y')
  expect(await plan(job)).toMatchObject({ heldCents: 0, overReleasedCents: 1000000 })
})

it('D11 two people approve at once (real connections): one invoice, one split, one history line', async () => {
  const { job } = await planned(200000, { draws: [10000000, 10000000] })
  const one = await line(job, 'Draw 1')
  await ok(job, 'ask', { line_id: one.id })
  const input = { line_id: one.id, version: one.version + 1, approved_cents: 8000000 }
  const all = await Promise.all(Array.from({ length: 6 }, () => act(job, 'approve', input)))
  expect(all.filter((r) => r.ok && !r.duplicate)).toHaveLength(1)
  expect(all.every((r) => r.ok)).toBe(true)
  expect(new Set(all.map((r) => (r.ok ? r.invoiceId : null))).size).toBe(1)
  expect(sql<any>(`select count(*)::int c from job_invoices where job_id='${job}'`)[0].c).toBe(1)
  expect((await plan(job)).lines).toHaveLength(3)
  // A different answer afterwards is refused.
  await refused(job, 'approve', { line_id: one.id, approved_cents: 7000000 }, 'already_approved')
  // Different answers at the same moment: one wins whole.
  const two = await line(job, 'Draw 2')
  await ok(job, 'ask', { line_id: two.id })
  const mixed = await Promise.all([9000000, 10000000, 5000000].map((c) => act(job, 'approve', { line_id: two.id, version: two.version + 1, approved_cents: c })))
  expect(mixed.filter((r) => r.ok)).toHaveLength(1)
  expect((await plan(job)).notPlacedCents).toBe(0)
})

it('D12 asking, adding, billing and starting twice each do it once; a stale screen is refused', async () => {
  const { job, buyer } = await planned(200000, { draws: [10000000] })
  const again = await ok(job, 'start', { payers: [{ kind: 'buyer', name: 'Somebody Else' }] })
  expect(again.duplicate).toBe(true)
  expect((await plan(job)).payers).toHaveLength(2)
  const add = { lines: [{ payer_id: buyer, kind: 'final', label: 'Final', amount_cents: 10000000 }], key: 'k1' }
  const adds = await Promise.all([act(job, 'add_lines', add), act(job, 'add_lines', add), act(job, 'add_lines', add)])
  expect(adds.every((r) => r.ok)).toBe(true)
  expect((await plan(job)).lines).toHaveLength(2)
  const l = await line(job, 'Final')
  await ok(job, 'edit_line', { line_id: l.id, version: l.version, amount_cents: 9000000 })
  await refused(job, 'edit_line', { line_id: l.id, version: l.version, amount_cents: 8000000 }, 'line_changed')
  const bills = await Promise.all([1, 2, 3].map(() => act(job, 'bill', { line_id: l.id })))
  expect(new Set(bills.map((r) => (r.ok ? r.invoiceId : 'no'))).size).toBe(1)
  await refused(job, 'edit_line', { line_id: l.id, amount_cents: 1 }, 'line_billed')
  await refused(job, 'remove_line', { line_id: l.id }, 'line_billed')
  const d = await line(job, 'Draw 1')
  await ok(job, 'ask', { line_id: d.id, version: d.version })
  expect((await ok(job, 'ask', { line_id: d.id, version: d.version })).duplicate).toBe(true)
  await refused(job, 'edit_line', { line_id: d.id, amount_cents: 1 }, 'line_asked')
})

it('D13 a payer with lines (paid ones too) stays; without lines it comes off', async () => {
  const { job, buyer, bank } = await planned(200000, { deposit: 5000000, draws: [15000000] })
  const r = await ok(job, 'bill', { line_id: (await line(job, 'Deposit')).id })
  await send(r.invoiceId!)
  await pay(job, r.invoiceId!, 5000000)
  await refused(job, 'remove_payer', { payer_id: buyer }, 'payer_in_use')
  await refused(job, 'save_payer', { payer_id: buyer, kind: 'own_money' }, 'payer_in_use')
  await refused(job, 'remove_payer', { payer_id: bank }, 'payer_in_use')
  await ok(job, 'remove_line', { line_id: (await line(job, 'Draw 1')).id })
  await ok(job, 'remove_payer', { payer_id: bank })
  const v = await plan(job)
  expect(v.payers.map((p) => p.kind)).toEqual(['buyer'])
  expect(v.notPlacedCents).toBe(15000000)
})

it('D14 a cancelled job keeps its plan and takes no change; its open invoices are voided; bringing it back works again', async () => {
  signInAs(co.ownerId)
  const { job } = await planned(200000, { draws: [10000000, 10000000] })
  const params = { params: { id: job } }
  const paid = await draw(job, 'Draw 1')
  await pay(job, paid, 9000000)
  const two = await draw(job, 'Draw 2')
  const res = await cancelPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ reason: 'customer_backed_out', void_invoices: true }) }), params)
  expect(res.status).toBe(200)
  expect([inv(paid).status, inv(two).status]).toEqual(['paid', 'void'])
  const l = await line(job, 'Draw 2')
  expect([(await line(job, 'Draw 1')).state, l.state]).toEqual(['paid', 'approved'])
  await refused(job, 'bill', { line_id: l.id }, 'job_cancelled')
  await refused(job, 'pull_back', { line_id: l.id }, 'job_cancelled')
  await refused(job, 'add_lines', { lines: [{ payer_id: l.payerId, kind: 'draw', label: 'x', amount_cents: 1 }] }, 'job_cancelled')
  expect(await loadFundingPlan({ admin: admin(), orgId: co.id, jobId: job })).toMatchObject({ ready: true, locked: expect.stringContaining('cancelled') })
  expect((await uncancelDELETE(new Request('http://x', { method: 'DELETE' }), params)).status).toBe(200)
  await ok(job, 'bill', { line_id: l.id })
  expect((await line(job, 'Draw 2')).state).toBe('invoice_draft')
})

it('D15 hourly and unpriced jobs cannot have a plan', async () => {
  const d = await house(1000)
  await admin().from('production_jobs').update({ billing_mode: 'time_materials' }).eq('id', d.jobId)
  await refused(d.jobId, 'start', { payers: [{ kind: 'buyer', name: 'B' }] }, 'hourly_job')
  await admin().from('production_jobs').update({ billing_mode: null, sale_amount: null }).eq('id', d.jobId)
  await refused(d.jobId, 'start', { payers: [{ kind: 'buyer', name: 'B' }] }, 'no_contract')
})

it('D16 a job already billed gets its first plan: its invoices become lines, wrong ones can be taken off, no invoice changes', async () => {
  const d = await house(100000)
  const make = async (kind: string, amount?: number) => {
    const res = await invoicesPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ invoice_kind: kind, amount_cents: amount, line_description: 'Draw one, net' }) }), { params: { id: d.jobId } })
    const body = await res.json()
    if (!res.ok) throw new Error(body.error)
    return body.invoice.id as string
  }
  const first = await make('custom', 2000000)
  const second = await make('custom', 1800000)
  await send(first)
  await pay(d.jobId, first, 2000000)
  const s = await loadFundingPlan({ admin: admin(), orgId: co.id, jobId: d.jobId })
  expect(s).toMatchObject({ ready: true, view: null, start: { contractCents: 10000000 } })
  const before = [inv(first), inv(second)]
  await ok(d.jobId, 'start', {
    payers: [{ kind: 'buyer', name: 'Hart' }, { kind: 'bank', name: 'First Bank', held_percent: 10 }],
    adopt: [{ invoice_id: first, payer: 0, kind: 'deposit', label: 'Deposit' }, { invoice_id: second, payer: 1, kind: 'draw', label: 'Draw 1', held_cents: 200000 }],
  })
  let v = await plan(d.jobId)
  expect(v.lines.map((l) => [l.label, l.state, l.amountCents, l.heldCents])).toEqual([['Deposit', 'paid', 2000000, 0], ['Draw 1', 'invoice_draft', 2000000, 200000]])
  expect(v).toMatchObject({ notPlacedCents: 6000000, heldCents: 200000, inCents: 2000000 })
  const plain = (row: object) => ({ ...row, funding_line_id: null, updated_at: null })
  expect([inv(first), inv(second)].map(plain)).toEqual(before.map(plain))
  await ok(d.jobId, 'remove_line', { line_id: v.lines[1].id })
  v = await plan(d.jobId)
  expect(v.otherInvoices.map((i) => i.id)).toEqual([second])
  await ok(d.jobId, 'adopt_invoice', { invoice_id: second, payer_id: v.payers[1].id, kind: 'draw', label: 'Draw 1', held_cents: 200000 })
  expect((await plan(d.jobId)).heldCents).toBe(200000)
  // With a plan on, the job's own Full / Deposit / Final buttons and the master invoice step aside.
  for (const kind of ['standard', 'deposit', 'final']) {
    const res = await invoicesPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ invoice_kind: kind }) }), { params: { id: d.jobId } })
    expect([res.status, (await res.json()).code]).toEqual([409, 'funding_plan'])
  }
  await admin().from('production_jobs').update({ status: 'complete' }).eq('id', d.jobId)
  expect((await loadBillableJobs(admin(), co.id, d.customerId)).jobs).toEqual([])
})

it('D17 the bank sends less than billed: the invoice stays as sent, someone is marked for the rest, their payment closes it', async () => {
  const { job, buyer } = await planned(200000, { draws: [10000000, 10000000] })
  const id = await draw(job, 'Draw 1')
  await pay(job, id, 8700000)
  let l = await line(job, 'Draw 1')
  expect(l).toMatchObject({ state: 'part_paid', invoice: expect.objectContaining({ owedCents: 300000, billedCents: 9000000 }) })
  await ok(job, 'mark_short', { line_id: l.id, payer_id: buyer })
  l = await line(job, 'Draw 1')
  expect(l.shortPayerId).toBe(buyer)
  expect(inv(id).total_cents).toBe(9000000)
  await pay(job, id, 300000)
  expect(await line(job, 'Draw 1')).toMatchObject({ state: 'paid', shortPayerId: null })
})

it('D18 a payment is undone: the line goes back to billed by itself', async () => {
  const { job } = await planned(200000, { draws: [10000000] })
  const id = await draw(job, 'Draw 1')
  await pay(job, id, 9000000)
  expect((await line(job, 'Draw 1')).state).toBe('paid')
  const { undoJobPayment } = await import('@/lib/job-payment-undo')
  const paymentId = sql<any>(`select id from job_payments where job_id='${job}'`)[0].id
  const u = await undoJobPayment(admin(), { orgId: co.id, jobId: job, paymentId, actor: { id: co.ownerId, isOwner: true }, reason: 'Bounced' })
  expect(u.ok).toBe(true)
  expect((await line(job, 'Draw 1')).state).toBe('billed')
})

it('D19 own money is on the plan but never invoiced; bank and buyer order is kept', async () => {
  const { job, bank } = await planned(200000, { draws: [10000000] })
  const own = await ok(job, 'save_payer', { kind: 'own_money', name: 'Test Homes' })
  await ok(job, 'add_lines', { lines: [{ payer_id: own.payerId, kind: 'other', label: 'We cover', amount_cents: 300000 }] })
  const l = await line(job, 'We cover')
  expect(l.state).toBe('own')
  await refused(job, 'bill', { line_id: l.id }, 'own_money')
  await refused(job, 'bill', { line_id: (await line(job, 'Draw 1')).id }, 'not_approved')
  await refused(job, 'approve', { line_id: (await line(job, 'Draw 1')).id, approved_cents: 5 }, 'not_asked')
  expect(bank).toBeTruthy()
})

it('D20 never past the contract: the one invoice writer still refuses', async () => {
  const { job, buyer } = await planned(1000, { draws: [100000], percent: 0 })
  await draw(job, 'Draw 1')
  const r = await ok(job, 'add_lines', { lines: [{ payer_id: buyer, kind: 'other', label: 'Extra', amount_cents: 5000 }] })
  await refused(job, 'bill', { line_id: r.lineId }, 'already_invoiced')
  expect((await line(job, 'Extra')).state).toBe('not_ready')
})

it('D21 a change order signed with a payer picked goes on the plan once, and never over a person who took it off', async () => {
  const { job, d, buyer } = await planned(200000, { draws: [20000000] })
  const id = await signChangeOrder(co, d, { coNumber: 'CO-001', original: 200000, updated: 205000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  await placeSignedChangeOrder(admin(), co.id, id)
  expect((await plan(job)).lines).toHaveLength(1) // nobody picked: the plan asks
  await admin().from('job_change_orders').update({ funding_payer_id: buyer }).eq('id', id)
  await Promise.all([placeSignedChangeOrder(admin(), co.id, id), placeSignedChangeOrder(admin(), co.id, id)])
  let v = await plan(job)
  expect(v.lines.map((l) => [l.label, l.amountCents, l.payerId])).toEqual([['Draw 1', 20000000, expect.any(String)], ['Change order CO-001', 500000, buyer]])
  expect(v.notPlacedCents).toBe(0)
  await ok(job, 'remove_line', { line_id: v.lines[1].id })
  await placeSignedChangeOrder(admin(), co.id, id)
  v = await plan(job)
  expect(v.lines).toHaveLength(1)
  expect(v.changeOrdersToPlace.map((c) => c.id)).toEqual([id])
  // A person puts it back (two taps, two keys): once.
  const back = { payer_id: buyer, kind: 'change_order', label: 'Change order CO-001', amount_cents: 500000, change_order_id: id }
  await Promise.all(['k1', 'k2'].map((key) => ok(job, 'add_lines', { key, lines: [back] })))
  v = await plan(job)
  expect(v.lines).toHaveLength(2)
  expect(v.notPlacedCents).toBe(0)
})

it('D22 who may: field roles never (even with a money grant), another company never, off = 403 and no change to billing', async () => {
  const { job } = await planned(200000, { draws: [10000000] })
  const params = { params: { id: job } }
  const get = async () => (await fundingGET(new Request('http://x'), params)).status
  expect(await get()).toBe(200)
  const l = await line(job, 'Draw 1')
  const post = async () => (await fundingPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'ask', line_id: l.id }) }), params)).status
  for (const role of ['setter', 'canvasser', 'field_tech', 'sales_rep', 'sub']) {
    const u = await makeUser(co.id, role, `F${role}`)
    signInAs(u)
    expect([role, await get(), await post()]).toEqual([role, 403, 403])
  }
  const setter = await makeUser(co.id, 'setter', 'Granted')
  exec(`insert into permissions (name, display_name, category) select 'money:record', 'Record money', 'money' where not exists (select 1 from permissions where name='money:record')`)
  const perm = sql<any>(`select id from permissions where name='money:record'`)[0]
  await must(admin().from('user_permissions').insert({ org_id: co.id, user_id: setter, permission_id: perm.id }).select('id').single(), 'grant')
  signInAs(setter)
  expect([await get(), await post()]).toEqual([403, 403])
  const other = await makeCompany('Other Homes', BUILDER)
  signInAs(other.ownerId)
  expect([await get(), await post()]).toEqual([404, 404])
  // The database refuses it too, with the wrong company in hand.
  const cross = await admin().rpc('funding_ask', { p_org: other.id, p_job: job, p_user: other.ownerId, p_line: l.id, p_version: null, p_on: null })
  expect(cross.error?.code).toBe('P0002')
  signInAs(null)
  expect([await get(), await post()]).toEqual([401, 401])

  const roofer = await makeCompany('Plain Roofing')
  signInAs(roofer.ownerId)
  const r = await seedSignedRoofingJob(roofer, { n: 990, contractTotal: 1000, salesTax: 0 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: roofer.id, jobId: r.jobId })
  expect((await fundingGET(new Request('http://x'), { params: { id: r.jobId } })).status).toBe(403)
  expect(await jobsWithFundingPlan(admin(), roofer.id, [r.jobId])).toEqual(new Set())
  const res = await invoicesPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ invoice_kind: 'standard' }) }), { params: { id: r.jobId } })
  expect(res.status).toBe(200)
  signInAs(co.ownerId)
})

it('D23 every change leaves one history line, and a person without money access never sees any of it', async () => {
  signInAs(co.ownerId)
  const { job } = await planned(200000, { draws: [10000000] })
  const count = () => sql<any>(`select count(*)::int c from production_job_changes where job_id='${job}'`)[0].c
  const l = await line(job, 'Draw 1')
  const before = count()
  await ok(job, 'ask', { line_id: l.id })
  await ok(job, 'pull_back', { line_id: l.id, reason: 'Bank said $80,000 only' })
  await ok(job, 'pull_back', { line_id: l.id })
  expect(count()).toBe(before + 2)
  const ownerSees = await (await historyGET(new Request('http://x/api?page=0'), { params: { id: job } })).json()
  expect(JSON.stringify(ownerSees)).toContain('Bank said $80,000 only')
  const rows = sql<any>(`select id, source, changed_at, changed_by, changes, note from production_job_changes where job_id='${job}'`)
  const { toHistoryEntries } = await import('@/lib/job-changes')
  expect(toHistoryEntries(rows, new Map(), false, 'America/New_York')).toEqual([])
})

it('D24 signed-in database users cannot read or write the plan, nor call its functions', () => {
  // The harness grants the API roles everything after the build, so row security is what is read here, and the grants in the file.
  const can = sql<any>(`select relrowsecurity r, (select count(*)::int from pg_policies where tablename = c.relname) p from pg_class c where relname in ('job_funding_lines','job_funding_payers')`)
  expect(can).toEqual([{ r: true, p: 0 }, { r: true, p: 0 }])
  const src = require('fs').readFileSync(`${process.cwd()}/supabase/migrations/202612290100_funding_plan.sql`, 'utf8') as string
  expect(src).toContain("revoke all on function %s from public, anon, authenticated")
})

it('D29 money already on the job: used only when a person says so, never more than is billed, once, and again after a void that kept it', async () => {
  const { job } = await planned(200000, { deposit: 2500000, draws: [17500000] })
  await recordJobPayment(admin(), { orgId: co.id, jobId: job, paidAt: '2026-12-01', amountCents: 3000000, paymentType: 'deposit', method: 'check', payer: 'homeowner', createdBy: co.ownerId })
  const dep = await line(job, 'Deposit')
  const made = await ok(job, 'bill', { line_id: dep.id })
  const state = async () => { const s = await loadFundingPlan({ admin: admin(), orgId: co.id, jobId: job }); if (!s.ready) throw new Error('x'); return s.jobMoney }
  expect(await state()).toEqual([{ payer: 'homeowner', cents: 3000000 }])
  expect(inv(made.invoiceId!).status).toBe('draft')
  await refused(job, 'use_job_money', { line_id: dep.id, cents: 2500000 }, 'money_changed')
  const taps = await Promise.all([1, 2].map(() => act(job, 'use_job_money', { line_id: dep.id, cents: 3000000 })))
  expect(taps.map((r) => r.ok)).toEqual([true, true])
  expect(inv(made.invoiceId!)).toMatchObject({ status: 'paid', sent_to_email: null })
  expect(sql<any>(`select sum(applied_cents)::int c from invoice_payments where invoice_id='${made.invoiceId}'`)[0].c).toBe(2500000)
  expect(await state()).toEqual([{ payer: 'homeowner', cents: 500000 }])
  expect((await plan(job)).inCents).toBe(3000000)
  // Voided with its money kept on the job: offered again for the next invoice.
  await voidInvoice(admin(), made.invoiceId!, 'Wrong name', { releaseCents: 2500000, userId: co.ownerId })
  expect(await state()).toEqual([{ payer: 'homeowner', cents: 3000000 }])
  const next = await ok(job, 'bill', { line_id: dep.id })
  await ok(job, 'use_job_money', { line_id: dep.id, cents: 3000000 })
  expect(inv(next.invoiceId!).status).toBe('paid')
  expect((await jobCollections(admin(), co.id, [job])).get(job)!.collectedCents).toBe(3000000)
})

it('D29b the buyer\'s money is never put on the bank\'s draw, even when asked for directly; the bank\'s own is', async () => {
  const { job, buyer } = await planned(200000, { draws: [10000000, 10000000] })
  const l = await line(job, 'Draw 1')
  await ok(job, 'ask', { line_id: l.id })
  const made = await ok(job, 'approve', { line_id: l.id, approved_cents: 10000000 })
  const paid = (payer: string, amountCents: number) => recordJobPayment(admin(), { orgId: co.id, jobId: job, paidAt: '2026-12-01', amountCents, paymentType: 'other', method: 'check', payer, createdBy: co.ownerId } as never)
  await paid('homeowner', 1000000)
  await refused(job, 'use_job_money', { line_id: l.id, cents: 1000000 }, 'money_changed')
  expect(inv(made.invoiceId!).status).toBe('draft')
  await paid('financing', 2000000)
  await refused(job, 'use_job_money', { line_id: l.id, cents: 3000000 }, 'money_changed')
  await ok(job, 'use_job_money', { line_id: l.id, cents: 2000000 })
  expect(sql<any>(`select sum(ip.applied_cents)::int c, string_agg(distinct p.payer::text, ',') who from invoice_payments ip join job_payments p on p.id=ip.job_payment_id where ip.invoice_id='${made.invoiceId}'`)).toEqual([{ c: 2000000, who: 'financing' }])
  // Paid short and the client owes the rest: now it is their money that fits.
  await ok(job, 'mark_short', { line_id: l.id, payer_id: buyer })
  await ok(job, 'use_job_money', { line_id: l.id, cents: 1000000 })
  expect(sql<any>(`select sum(applied_cents)::int c from invoice_payments where invoice_id='${made.invoiceId}'`)[0].c).toBe(3000000)
})

it('D30 who paid: a bank draw is the bank, a bank paying the client is the client, a short draw is whoever owes the rest', async () => {
  const { job, buyer, bank } = await planned(300000, { draws: [10000000, 10000000] })
  const who = async (id: string) => (await loadInvoicePayers(admin(), co.id, job, [id])).get(id)?.payer
  const id = await draw(job, 'Draw 1')
  expect(await who(id)).toBe('financing')
  expect((await loadOpenJobInvoices(admin(), co.id, job)).map((i) => i.payer)).toEqual(['financing'])
  await pay(job, id, 8000000)
  await ok(job, 'mark_short', { line_id: (await line(job, 'Draw 1')).id, payer_id: buyer })
  expect(await who(id)).toBe('homeowner')
  await ok(job, 'mark_short', { line_id: (await line(job, 'Draw 1')).id, payer_id: null })
  await ok(job, 'save_payer', { payer_id: bank, pays: 'client' })
  expect(await who(id)).toBe('homeowner')
})

describe('a bank draw is billed to the bank, never the client', () => {
  const customerOf = (job: string) => sql<any>(`select customer_id from production_jobs where id='${job}'`)[0].customer_id as string
  const portal = async (job: string, db = admin()) => {
    const s = { sessionId: 's', orgId: co.id, customerId: customerOf(job) }
    const home = (await loadPortalHome(db, s))!
    return { home, numbers: home.invoices.map((i) => i.number).sort(), money: home.jobs.find((j) => j.id === job)?.money ?? null, find: (id: string) => findPortalInvoice(db, s, id) }
  }
  const doc = async (id: string) => loadInvoiceDocument(admin(), co.id, inv(id))
  let job = '', bank = '', buyer = '', dep = '', one = ''
  beforeAll(async () => {
    process.env.SMTP_HOST = 'localhost'
    await must(admin().from('orgs').update({ email: 'office@homes.test', phone: '7045550100' }).eq('id', co.id).select('id').single(), 'org email')
    ;({ job, bank, buyer } = await planned(300000, { deposit: 3000000, draws: [10000000, 10000000] }))
    await ok(job, 'save_payer', { payer_id: bank, contact_name: 'Dana Cole', contact_email: 'draws@bank.test', contact_phone: '7045550199' })
    dep = (await ok(job, 'bill', { line_id: (await line(job, 'Deposit')).id })).invoiceId!
    await send(dep)
    one = await draw(job, 'Draw 1')
  })

  it('D32 Bill To: the bank, its contact, loan, client and house; the deposit still names the client', async () => {
    const b = (await doc(one)).billTo
    expect(b).toMatchObject({ name: 'First Bank', email: 'draws@bank.test', phone: '7045550199', address: '' })
    expect(b.reference).toEqual(['Attn: Dana Cole', 'Loan L-77', 'Client: Hart Family', expect.stringMatching(/^House: \d+ Oak St/)])
    const mail = renderInvoiceEmail(await doc(one))
    for (const w of ['First Bank', 'Loan L-77', 'Client: Hart Family']) { expect(mail.html).toContain(w); expect(mail.text).toContain(w) }
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { default: PrintInvoicePage } = await import('@/app/invoices/[invoiceId]/print/page')
    const page = renderToStaticMarkup(await PrintInvoicePage({ params: { invoiceId: one } }))
    expect(page).toMatch(/Bill To<\/div><div class="bill-to-name">First Bank</)
    expect(page).toContain('Loan L-77')
    if (process.env.FUNDING_SHOT_HTML) require('fs').writeFileSync(process.env.FUNDING_SHOT_HTML, `<meta charset="utf-8"><meta name="viewport" content="width=device-width">${page}`)
    const d = (await doc(dep)).billTo
    expect(d.name).toBe('Hart Family')
    expect(d.reference).toBeUndefined()
    const listed = await (await invoicesGET(new Request('http://x'), { params: { id: job } })).json()
    expect(listed.billedTo).toEqual({ [one]: { name: 'First Bank', email: 'draws@bank.test' } })
  })

  it('D33 email: to the bank with no pay button, refused to the client even from an old tab, and nothing goes with no address', async () => {
    mockMail.length = 0
    expect(await sendCustomerInvoice(admin(), co.id, inv(one), null, { payUrl: 'https://pay.test/x' })).toMatchObject({ ok: true })
    expect(mockMail.map((m) => m.to)).toEqual(['draws@bank.test'])
    expect(mockMail[0].html + mockMail[0].text).not.toContain('pay.test')
    const client = sql<any>(`select email from customers where id='${customerOf(job)}'`)[0].email as string
    expect(await sendCustomerInvoice(admin(), co.id, inv(one), client.toUpperCase())).toMatchObject({ ok: false, status: 409 })
    await ok(job, 'save_payer', { payer_id: bank, contact_email: '' })
    expect(await sendCustomerInvoice(admin(), co.id, inv(one))).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('First Bank has no email') })
    await ok(job, 'save_payer', { payer_id: bank, contact_email: 'draws@bank.test' })
    expect(mockMail).toHaveLength(1)
    expect(await sendCustomerInvoice(admin(), co.id, inv(dep), null, { payUrl: 'https://pay.test/x' })).toMatchObject({ ok: true })
    expect(mockMail[1]).toMatchObject({ to: client, html: expect.stringContaining('pay.test') })
  })

  it('D33b receipts: none on the bank draw whoever is picked as payer; the client gets one for the deposit, and a job payment never says the bank money is still owed', async () => {
    const before = sql<any>(`select settings from orgs where id='${co.id}'`)[0].settings
    await setOrgSettings(co.id, { features: { ...before.features, customerMessages: true }, [CUSTOMER_MESSAGES_SETTINGS_KEY]: { paymentReceipt: true } })
    const base = { paymentId: 'p', amountCents: 100000, paidAt: '2026-12-01', method: 'check', payer: 'homeowner' }
    mockMail.length = 0
    try {
      expect(await sendPaymentReceipt(admin(), co.id, { ...base, invoiceId: one })).toBe('skipped')
      expect(await sendPaymentReceipt(admin(), co.id, { ...base, invoiceId: dep })).toBe('sent')
      expect(await sendPaymentReceipt(admin(), co.id, { ...base, jobId: job, jobRemainingCents: 29900000 })).toBe('sent')
    } finally { await setOrgSettings(co.id, before) }
    expect(mockMail).toHaveLength(2)
    expect(mockMail[0].text).toContain('Still owed')
    expect(mockMail[1].text).not.toMatch(/Still owed|299,000/)
  })

  it('D34 the portal, statement and door list show the client the deposit only, and no "left to pay" for the house', async () => {
    const p = await portal(job)
    expect(p.numbers).toEqual([inv(dep).invoice_number])
    expect(p.money).toBeNull()
    expect(await p.find(one)).toBeNull()
    expect(await p.find(dep)).toMatchObject({ id: dep })
    expect(JSON.stringify(p.home)).not.toContain('First Bank')
    const st = (await loadCustomerStatement(admin(), co.id, customerOf(job)))!
    expect(st.open.map((r) => r.id)).toEqual([dep])
    expect(st.owedCents).toBe(3000000)
    expect((await loadOwedByCustomer(admin(), co.id, [customerOf(job)])).get(customerOf(job))!.totalCents).toBe(3000000)
    // The office still sees both, with the bank named.
    const rows = (await loadUnpaidInvoices(admin(), co.id, { customerId: customerOf(job), jobIds: [job] }))!.rows
    expect(Object.fromEntries(rows.map((r) => [r.id, r.billedTo ?? null]))).toEqual({ [dep]: null, [one]: 'First Bank' })
  })

  it('D35 no pay link, and a link the client already had opens nothing', async () => {
    await expect(createPaymentLink(admin(), co.id, { kind: 'invoice', invoiceId: one }, null)).rejects.toThrow('billed to First Bank')
    const op = { ready: true, featureOn: true, settings: { allowPartial: false, bankPayments: false, autopay: false }, account: null } as never
    const old = (invoice_id: string) => ({ id: 'l', org_id: co.id, kind: 'invoice', invoice_id, customer_id: null, expires_at: '2099-01-01', revoked_at: null }) as never
    expect(await loadPayPageView(admin(), old(one), op)).toBeNull()
    expect(await loadPayPageView(admin(), old(dep), op)).toMatchObject({ state: 'pay' })
  })

  it('D36 late reminders: only the deposit is queued, and one already queued for the bank draw is cancelled', async () => {
    const today = String(inv(one).due_at ?? inv(one).issued_at).slice(0, 10)
    const settings = { ...DEFAULT_CUSTOMER_MESSAGE_SETTINGS, enabled: true, invoiceReminder: true, invoiceReminderDays: [0] }
    const ctx = { admin: admin(), orgId: co.id, timeZone: 'America/New_York', now: new Date(), today, hour: 12, settings, company: { name: 'Test Homes' }, from: { name: 'Test Homes', address: 'office@homes.test' }, replyTo: null, appUrl: 'https://x.test', proposalWord: 'quote', sms: null, autoOn: true, blocked: null, budget: { left: 50 }, stats: { sent: 0, skipped: 0, cancelled: 0, failed: 0, blocked: 0, deferred: 0 }, channel: { channel: 'email', addressFor: (c: { email: string | null }) => c.email, send: async () => { throw new Error('nothing may be sent here') } } } as never
    await scanInvoiceReminders(ctx)
    const queued = sql<any>(`select refs->>'invoiceId' id from customer_messages where org_id='${co.id}' and kind='invoice_reminder'`).map((r) => r.id)
    expect(queued).toContain(dep)
    expect(queued).not.toContain(one)
    const row = await enqueueMessage(admin(), co.id, { kind: 'invoice_reminder', channel: 'email', key: `t:${one}`, customerId: customerOf(job), refs: { invoiceId: one, step: 0 }, sendAfter: new Date() } as never)
    expect(await deliver(ctx, row!)).toBe('cancelled')
  })

  it('D37 when who pays cannot be read the client is shown no job invoice and no balance', async () => {
    const real = admin()
    const failing = new Proxy(real, { get: (t, k) => k === 'from' ? (table: string) => { const q = (t as any).from(table); return table === 'job_funding_payers' ? { select: () => q.select('not_a_column') } : q } : (t as any)[k] })
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const p = await portal(job, failing as never)
      expect(p.numbers).toEqual([])
      expect(p.money).toBeNull()
      await expect(p.find(one)).rejects.toThrow()
    } finally { quiet.mockRestore() }
  })

  it('D38 the bank pays the client, or the client owes the rest of a short draw: it is the client\'s invoice again', async () => {
    await pay(job, one, 8000000)
    await ok(job, 'mark_short', { line_id: (await line(job, 'Draw 1')).id, payer_id: buyer })
    expect((await doc(one)).billTo.name).toBe('Hart Family')
    let p = await portal(job)
    expect(p.home.invoices.find((i) => i.id === one)).toMatchObject({ totalCents: 1000000, balanceCents: 1000000, status: 'sent' })
    await ok(job, 'mark_short', { line_id: (await line(job, 'Draw 1')).id, payer_id: null })
    expect((await portal(job)).numbers).toEqual([inv(dep).invoice_number])
    await ok(job, 'save_payer', { payer_id: bank, pays: 'client' })
    p = await portal(job)
    expect(p.numbers).toHaveLength(2)
    expect(p.money).toMatchObject({ balanceCents: 22000000 })
    expect((await doc(one)).billTo.reference).toBeUndefined()
  })
})

it('D27 deleting a job takes its plan with it (nothing left behind, nothing blocks it)', async () => {
  const { job } = await planned(200000, { draws: [10000000, 10000000] })
  exec(`delete from production_jobs where id='${job}'`)
  expect(sql<any>(`select (select count(*)::int from job_funding_payers where job_id='${job}') p, (select count(*)::int from job_funding_lines where job_id='${job}') l`)).toEqual([{ p: 0, l: 0 }])
})

it('D28 Today: draws with no answer for days and approved money not billed, per company, never a cancelled or answered one', async () => {
  const homes = await makeCompany('Today Homes', BUILDER)
  const keep = co
  co = homes
  try {
    const { job } = await planned(500000, { draws: [1000000, 1000000, 1000000, 1000000] })
    const now = new Date('2026-12-28T17:00:00Z')
    const ask = async (label: string, on: string) => { const l = await line(job, label); await ok(job, 'ask', { line_id: l.id, on }); return l }
    await ask('Draw 1', '2026-12-24')
    await ask('Draw 2', '2026-12-25')
    const three = await ask('Draw 3', '2026-12-01')
    const a = await ok(job, 'approve', { line_id: three.id, approved_cents: 1000000, on: '2026-12-26' })
    let q = await loadDrawsQueue(admin(), homes.id, now)
    expect(q.items.map((i) => [i.title, i.detail])).toEqual([
      ['Hart Family, Draw 3', 'First Bank · $9,000 · approved 2 days ago, not billed'],
      ['Hart Family, Draw 1', 'First Bank · $10,000 · asked 4 days ago, no answer'],
    ])
    await send(a.invoiceId!)
    q = await loadDrawsQueue(admin(), homes.id, now)
    expect(q.count).toBe(1)
    await voidInvoice(admin(), a.invoiceId!, 'x')
    expect((await loadDrawsQueue(admin(), homes.id, now)).count).toBe(2)
    expect((await loadDrawsQueue(admin(), (await makeCompany('No draws')).id, now)).count).toBe(0)
  } finally {
    co = keep
  }
})

describe('change orders: added days and who pays', () => {
  const stageDates = (job: string) => Object.fromEntries(sql<any>(`select stage_key, start_date::text d from job_stages where job_id='${job}'`).map((r) => [r.stage_key, r.d]))
  async function withStages(job: string) {
    const row = (stage_key: string, start_date: string, done_at: string | null, sort_order: number) => ({ org_id: co.id, job_id: job, stage_key, name: stage_key, start_date, workdays: 5, done_at, sort_order })
    await must(admin().from('job_stages').insert([row('done', '2027-03-01', '2027-03-05T12:00:00Z', 0), row('started', '2020-01-06', null, 1), row('next', '2027-03-04', null, 2), row('last', '2027-03-12', null, 3)]).select('id'), 'stages')
  }
  it('D25 signed days wait for a person, then move the steps not started, over weekends, once', async () => {
    const { job, d, buyer } = await planned(200000, { draws: [20000000] })
    await withStages(job)
    const picked = await changeOrderExtraColumns(admin(), co.id, job, { addedDays: 3, fundingPayerId: buyer })
    expect(picked).toEqual({ ok: true, columns: { added_days: 3, funding_payer_id: buyer } })
    const id = await signChangeOrder(co, d, { coNumber: 'CO-001', original: 200000, updated: 205000 })
    await must(admin().from('job_change_orders').update({ status: 'pending_customer', token_expires_at: '2030-01-01T00:00:00Z', ...(picked.ok ? picked.columns : {}) }).eq('id', id).select('id').single(), 'change order')
    await afterChangeOrderSigned(admin(), co.id, id) // not signed yet: nothing
    expect(stageDates(job).next).toBe('2027-03-04')
    expect((await plan(job)).lines).toHaveLength(1)
    await admin().from('job_change_orders').update({ status: 'completed' }).eq('id', id)
    await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
    await Promise.all([1, 2, 3].map(() => afterChangeOrderSigned(admin(), co.id, id)))
    // Signing only suggests the days. A person confirms, and may lower them.
    expect(stageDates(job).next).toBe('2027-03-04')
    const ctx = { orgId: co.id, userId: co.ownerId, job: { id: job, project_id: d.projectId } }
    expect(await waitingAddedDays(admin(), co.id, ctx.job)).toEqual([{ id, number: 'CO-001', days: 3 }])
    const other = await planned(1000)
    expect(await confirmAddedDays(admin(), { ...ctx, job: { id: other.job, project_id: other.d.projectId } }, { changeOrderId: id, days: 3 })).toMatchObject({ status: 404 })
    expect(await confirmAddedDays(admin(), ctx, { changeOrderId: id, days: -1 })).toMatchObject({ status: 400 })
    const taps = await Promise.all([1, 2, 3].map(() => confirmAddedDays(admin(), ctx, { changeOrderId: id, days: 3 })))
    expect(taps.filter((r) => 'ok' in r && !r.already)).toHaveLength(1)
    expect(await waitingAddedDays(admin(), co.id, ctx.job)).toEqual([])
    // Thu Mar 4 + 3 work days = Tue Mar 9; Fri Mar 12 + 3 = Wed Mar 17.
    expect(stageDates(job)).toEqual({ done: '2027-03-01', started: '2020-01-06', next: '2027-03-09', last: '2027-03-17' })
    expect(await plan(job)).toMatchObject({ notPlacedCents: 0, lines: [{}, { amountCents: 500000, payerId: buyer }] })
    expect(await addedDaysOf(admin(), co.id, id)).toBe(3)
    expect(sql<any>(`select count(*)::int c from production_job_changes where job_id='${job}' and source='schedule'`)[0].c).toBe(1)

    // The schedule board names who moved a trade. The person who confirmed these days did not.
    const mover = await makeUser(co.id, 'operations', 'Morgan Mover')
    await must(admin().from('production_job_changes').insert({ org_id: co.id, job_id: job, changed_by: mover, source: 'schedule', changed_at: '2026-01-01T00:00:00Z', changes: [{ field: 'scheduled_date', label: 'Day', old: null, new: '2027-01-05' }] }).select('id'), 'move')
    const sub = await must(admin().from('sub_contractors').insert({ org_id: co.id, company_name: 'Crew' }).select('id').single(), 'crew') as { id: string }
    const wo = await must(admin().from('work_orders').insert({ org_id: co.id, job_id: job, title: 'Roof', status: 'pending', work_order_type: 'install', trade: 'roofing', created_by: co.ownerId }).select('id').single(), 'trade') as { id: string }
    const lost = await assignInstallTrade(admin(), { orgId: co.id, schedulingUserId: '', by: { userId: await makeUser(co.id, 'operations', 'Third'), subId: null } }, { workOrderId: wo.id, subId: sub.id, scheduledDate: '2027-01-06', expect: { scheduledDate: '2027-01-04', subId: null } })
    expect(lost).toMatchObject({ status: 409, body: { error: 'Morgan just moved this' } })
  })

  it('D25b the database itself refuses a change order of another job; one saved on the project before the job existed is fine', async () => {
    const { job, d } = await planned(200000, { draws: [20000000] })
    const other = await planned(1000)
    const id = await signChangeOrder(co, d, { coNumber: 'CO-001', original: 200000, updated: 205000 })
    await must(admin().from('job_change_orders').update({ added_days: 3 }).eq('id', id).select('id').single(), 'days')
    const apply = (p_job: string) => admin().rpc('apply_change_order_days', { p_org: co.id, p_job, p_co: id, p_user: co.ownerId, p_days: 3, p_moves: [] })
    expect((await apply(other.job)).error?.message).toBe('change_order_not_found')
    exec(`update job_change_orders set job_id = null where id='${id}'`)
    expect((await apply(other.job)).error?.message).toBe('change_order_not_found')
    expect((await apply(job)).data).toBe('applied')
  })
  it('D26 bad picks are refused; a company without the plan is asked nothing and stores nothing', async () => {
    const { job, buyer } = await planned(200000)
    const other = await planned(200000)
    for (const bad of [-1, 1.5, 366, 'x']) expect((await changeOrderExtraColumns(admin(), co.id, job, { addedDays: bad })).ok).toBe(false)
    expect((await changeOrderExtraColumns(admin(), co.id, job, { fundingPayerId: other.buyer })).ok).toBe(false)
    expect((await changeOrderChoices(admin(), co.id, job)).payers.map((p) => p.id)).toContain(buyer)
    const roofer = await makeCompany('Another Roofing')
    expect(await changeOrderChoices(admin(), roofer.id, null)).toEqual({ addedDays: false, payers: [] })
    expect(await changeOrderExtraColumns(admin(), roofer.id, null, { addedDays: 4 })).toEqual({ ok: true, columns: {} })
  })
})

it('D40 the printed draw request reads the real job: draws, change orders, waivers and photos; marks nothing; a buyer line gets nothing and another company is refused', async () => {
  const { job, d } = await planned(300000, { deposit: 3000000, draws: [10000000, 10000000] })
  await draw(job, 'Draw 1')
  await signChangeOrder(co, d, { coNumber: 'CO-001', original: 300000, updated: 305000 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  const doc = (filename: string, more: Record<string, unknown> = {}) => must(admin().from('documents').insert({ org_id: co.id, job_id: job, filename, storage_path: `${co.id}/${filename}`, category: 'misc', ...more }).select('id').single(), filename)
  await doc('framer-lien-waiver.pdf'); await doc('plans.pdf'); await doc('old-waiver.pdf', { status: 'void' }); await doc('supplier-lien-waiver.pdf', { category: 'cost_attachment' }); await doc('pool-liability-waiver.pdf'); await doc('Client waiver.pdf')
  await must(admin().from('signature_requests').insert({ org_id: co.id, job_id: job, title: 'Client photo waiver', status: 'completed', completed_at: new Date().toISOString(), signing_order: 'parallel', source_path: 'x', source_sha256: 'x', page_count: 1, expires_at: '2030-01-01T00:00:00Z' }).select('id').single(), 'client form')
  const form = await must(admin().from('signature_requests').insert({ org_id: co.id, job_id: job, title: 'Conditional lien waiver', status: 'completed', completed_at: new Date().toISOString(), signing_order: 'parallel', source_path: 'x', source_sha256: 'x', page_count: 1, expires_at: '2030-01-01T00:00:00Z' }).select('id').single(), 'form') as { id: string }
  await must(admin().from('signature_request_signers').insert({ org_id: co.id, request_id: form.id, role_key: 'a', role_label: 'Signer', name: 'Marcus Hale', order_index: 0, is_company: false, status: 'signed', token_hash: `h${job}` }).select('id'), 'signer')
  const photo = (filename: string, more: Record<string, unknown> = {}) => must(admin().from('photos').insert({ org_id: co.id, job_id: job, filename, storage_path: `${co.id}/${filename}`, mime_type: 'image/jpeg', ...more }).select('id').single(), filename)
  const slab = await photo('a.jpg', { caption: 'Slab', mime_type: null }) as { id: string }; await photo('gone.jpg', { deleted_at: new Date().toISOString() }); await photo('b.pdf', { mime_type: 'application/pdf' }); await photo('receipt.jpg', { storage_path: `${co.id}/costs/receipt.jpg`, caption: 'Receipt' })
  const permit = (permit_type: string, more: Record<string, unknown> = {}) => must(admin().from('job_permits').insert({ org_id: co.id, job_id: job, permit_type, permit_number: 'B-1', ...more }).select('id').single(), 'permit') as Promise<{ id: string }>
  const inspected = (permit_id: string, inspection_type: string, result: string) => must(admin().from('job_permit_inspections').insert({ org_id: co.id, job_id: job, permit_id, inspection_type, inspection_date: '2026-12-01', result }).select('id'), 'inspection')
  await inspected((await permit('Building')).id, 'Framing', 'passed')
  await inspected((await permit('Old', { voided_at: new Date().toISOString() })).id, 'Nope', 'failed')
  const two = await line(job, 'Draw 2')
  const ctx = { admin: admin(), orgId: co.id, jobId: job }
  const before = sql<any>(`select count(*)::int c from production_job_changes where job_id='${job}'`)[0].c
  const r = (await loadDrawRequest(ctx, two.id))!
  expect(r).toMatchObject({ client: 'Hart Family', payer: { name: 'First Bank', loan_number: 'L-77' }, askedOn: null, line: { amountCents: 10000000, heldCents: 1000000, netCents: 9000000 },
    originalCents: 30000000, changeOrderCents: 500000, contractCents: 30500000, askedToDateCents: 20000000, heldToDateCents: 2000000, leftCents: 0, inspections: [{ name: 'Framing', permit: 'Building B-1', result: 'passed' }] })
  expect(r.earlier.map((x) => x.label)).toEqual(['Draw 1'])
  expect(r.waivers).toMatchObject([{ title: 'Conditional lien waiver', by: 'Marcus Hale', state: 'signed' }, { title: 'framer-lien-waiver.pdf', state: 'check' }])
  expect(r.photos.map((x) => x.caption)).toEqual(['Slab'])
  // The very link on the page, opened through its route: it signs the stored path, wherever that is kept.
  const [, jobId, photoId] = /^\/api\/ops\/jobs\/([^/]+)\/photos\/([^/]+)\/download$/.exec(r.photos[0].href)!
  const opened = await photoGET(new Request(`http://x${r.photos[0].href}`), { params: { id: jobId, photoId } })
  expect([photoId, opened.status, opened.headers.get('location')]).toEqual([slab.id, 307, `https://files.test/${co.id}/a.jpg`])
  expect(r.missing).toEqual(['framer-lien-waiver.pdf: check that it is signed. It prints only if you say so below.', 'The plan does not add up to the contract yet.'])
  expect((await line(job, 'Draw 2')).state).toBe('not_ready')
  expect(sql<any>(`select count(*)::int c from production_job_changes where job_id='${job}'`)[0].c).toBe(before)
  expect(await loadDrawRequest(ctx, (await line(job, 'Deposit')).id)).toBeNull()
  const other = await makeCompany('Not theirs', BUILDER)
  await expect(loadDrawRequest({ ...ctx, orgId: other.id }, two.id)).rejects.toThrow('job not found')
})

describe('the rest of a short draw, and money taken back', () => {
  const customerOf = (job: string) => sql<any>(`select customer_id from production_jobs where id='${job}'`)[0].customer_id as string
  const home = async (job: string) => (await loadPortalHome(admin(), { sessionId: 's', orgId: co.id, customerId: customerOf(job) }))!
  const seesInvoice = async (job: string, id: string) => (await home(job)).invoices.find((i) => i.id === id) ?? null
  const put = async (job: string, invoiceId: string, amountCents: number, payer: string) => {
    const r = await recordJobInvoicePayment(admin(), co.id, { id: invoiceId, job_id: job, status: inv(invoiceId).status }, { amountCents, paidAt: '2026-12-01', method: 'check', payer, createdBy: co.ownerId, sendReceipt: false } as never)
    if (!r.ok) throw new Error(r.error)
    return sql<any>(`select id from job_payments where job_id='${job}' order by created_at desc limit 1`)[0].id as string
  }
  const undo = async (job: string, paymentId: string) => {
    const r = await undoJobPayment(admin(), { orgId: co.id, jobId: job, paymentId, reason: 'Bounced', actor: { id: co.ownerId, isOwner: true } })
    if (!r.ok) throw new Error(r.error)
  }
  /** Draw 1 bills $90,000; the bank paid `paid`; the client is marked for the rest. */
  async function short(paid: number[] = [8700000]) {
    const p = await planned(300000, { draws: [10000000, 10000000] })
    const one = await draw(p.job, 'Draw 1')
    const pays: string[] = []
    for (const c of paid) pays.push(await put(p.job, one, c, 'financing'))
    await ok(p.job, 'mark_short', { line_id: (await line(p.job, 'Draw 1')).id, payer_id: p.buyer })
    return { ...p, one, pays }
  }
  const billTo = async (id: string) => (await loadInvoiceDocument(admin(), co.id, inv(id))).billTo

  it('D41 the bank payment is undone: the invoice is the bank\'s again, the client sees nothing, and the office can mark somebody again', async () => {
    const { job, one, pays, buyer } = await short()
    expect(await seesInvoice(job, one)).toMatchObject({ totalCents: 300000 })
    await undo(job, pays[0])
    expect(await seesInvoice(job, one)).toBeNull()
    expect((await billTo(one)).name).toBe('First Bank')
    expect(await line(job, 'Draw 1')).toMatchObject({ state: 'billed', shortPayerId: null, paidBy: 'financing' })
    // Paid short again, by another amount: nobody is marked until a person says so.
    await put(job, one, 8000000, 'financing')
    expect(await seesInvoice(job, one)).toBeNull()
    expect(await line(job, 'Draw 1')).toMatchObject({ shortPayerId: null, can: { markShort: true } })
    await ok(job, 'mark_short', { line_id: (await line(job, 'Draw 1')).id, payer_id: buyer })
    expect(await seesInvoice(job, one)).toMatchObject({ totalCents: 1000000 })
  })

  it('D41b one of two bank payments is undone: the client is not asked for the bigger rest; the client\'s own undone payment keeps them marked', async () => {
    const two = await short([5000000, 3700000])
    await undo(two.job, two.pays[1])
    expect(inv(two.one).status).toBe('partially_paid')
    expect(await seesInvoice(two.job, two.one)).toBeNull()
    const own = await short()
    const theirs = await put(own.job, own.one, 300000, 'homeowner')
    expect(await seesInvoice(own.job, own.one)).toMatchObject({ status: 'paid', totalCents: 300000, balanceCents: 0 })
    await undo(own.job, theirs)
    expect(await seesInvoice(own.job, own.one)).toMatchObject({ totalCents: 300000, balanceCents: 300000 })
  })

  it('D41c the short draw is voided and copied: the copy is the bank\'s, also once the money is on it again', async () => {
    const { job, one } = await short()
    await voidInvoice(admin(), one, 'Wrong date', { releaseCents: 8700000, userId: co.ownerId })
    const copy = await duplicateInvoiceAsDraft(admin(), one, co.ownerId)
    expect(inv(copy.id).funding_line_id).toBe(inv(one).funding_line_id)
    await send(copy.id)
    expect(await seesInvoice(job, copy.id)).toBeNull()
    expect((await billTo(copy.id)).name).toBe('First Bank')
    await ok(job, 'use_job_money', { line_id: (await line(job, 'Draw 1')).id, cents: 8700000 })
    expect(inv(copy.id).status).toBe('partially_paid')
    expect(await seesInvoice(job, copy.id)).toBeNull()
  })

  it('D41d the mark alone is never enough: an old one left on a sent invoice still leaves it with the bank', async () => {
    const { job, buyer } = await planned(300000, { draws: [10000000, 10000000] })
    const one = await draw(job, 'Draw 1')
    exec(`update job_funding_lines set short_payer_id='${buyer}' where id='${inv(one).funding_line_id}'`)
    expect(await seesInvoice(job, one)).toBeNull()
    expect((await billTo(one)).name).toBe('First Bank')
    expect((await loadInvoicePayers(admin(), co.id, job, [one])).get(one)?.payer).toBe('financing')
    expect((await line(job, 'Draw 1')).paidBy).toBe('financing')
  })

  it('D42 the funding switch turned off, or the company\'s plan unreadable: the client still sees no bank draw', async () => {
    const { job } = await planned(300000, { draws: [10000000, 10000000] })
    const one = await draw(job, 'Draw 1')
    const before = sql<any>(`select settings from orgs where id='${co.id}'`)[0].settings
    const hidden = async () => {
      expect(await seesInvoice(job, one)).toBeNull()
      expect((await home(job)).jobs.find((j) => j.id === job)?.money ?? null).toBeNull()
      expect((await billTo(one)).name).toBe('First Bank')
      expect((await loadCustomerStatement(admin(), co.id, customerOf(job)))!.open).toEqual([])
      await expect(createPaymentLink(admin(), co.id, { kind: 'invoice', invoiceId: one }, null)).rejects.toThrow('billed to First Bank')
    }
    try {
      await setOrgSettings(co.id, { features: { ...before.features, fundingPlan: false } })
      await hidden()
    } finally { await setOrgSettings(co.id, before) }
    // A plan that cannot be read answers every feature question with no.
    mockPlanUnreadable = true
    try { await hidden() } finally { mockPlanUnreadable = false }
  })

  it('D42b a failed read while the company\'s plan cannot be read either: the client is shown nothing', async () => {
    const { job } = await planned(300000, { draws: [10000000, 10000000] })
    await draw(job, 'Draw 1')
    const real = admin()
    const failing = new Proxy(real, { get: (t, k) => k === 'from' ? (table: string) => { const q = (t as any).from(table); return table === 'job_funding_payers' ? { select: () => q.select('not_a_column') } : q } : (t as any)[k] })
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    mockPlanUnreadable = true
    try {
      const h = (await loadPortalHome(failing, { sessionId: 's', orgId: co.id, customerId: customerOf(job) }))!
      expect([h.invoices, h.jobs.find((j) => j.id === job)?.money ?? null]).toEqual([[], null])
    } finally { mockPlanUnreadable = false; quiet.mockRestore() }
  })

  it('D43 the client marked for the rest sees only "Rest of Draw 1, $3,000", everywhere; our own copy stays as billed', async () => {
    process.env.SMTP_HOST = 'localhost'
    await must(admin().from('orgs').update({ email: 'office@homes.test', phone: '7045550100' }).eq('id', co.id).select('id').single(), 'org email')
    const { job, one } = await short()
    const clean = (text: string) => { for (const w of ['90,000', '87,000', '100,000', '10,000', 'held', 'First Bank']) expect(text).not.toContain(w) }
    const d = await loadInvoiceDocument(admin(), co.id, inv(one))
    expect(d).toMatchObject({ billTo: { name: 'Hart Family' }, balanceCents: 300000, appliedCents: 0, invoice: { total_cents: 300000, subtotal_cents: 300000 }, items: [{ description: 'Rest of Draw 1', line_total_cents: 300000 }] })
    const mail = renderInvoiceEmail(d, { payUrl: 'https://pay.test/x' })
    expect(mail.text).toContain('Rest of Draw 1'); expect(mail.html).toContain('Pay $3,000.00'); clean(mail.html); clean(mail.text)
    clean(JSON.stringify((await home(job)).invoices))
    const op = { ready: true, featureOn: true, settings: { allowPartial: false, bankPayments: false, autopay: false }, account: null } as never
    const page = await loadPayPageView(admin(), { id: 'l', org_id: co.id, kind: 'invoice', invoice_id: one, customer_id: null, expires_at: '2099-01-01', revoked_at: null } as never, op)
    expect(page!.invoice).toMatchObject({ totalCents: 300000, balanceCents: 300000, payableCents: 300000, what: 'Rest of Draw 1' })
    const st = (await loadCustomerStatement(admin(), co.id, customerOf(job)))!
    expect(st.open).toMatchObject([{ id: one, totalCents: 300000, paidCents: 0, balanceCents: 300000 }])
    // The bank's $87,000 is not in the client's list of payments.
    expect(st.payments).toEqual([])
    await put(job, one, 100000, 'homeowner')
    expect(await loadInvoiceDocument(admin(), co.id, inv(one))).toMatchObject({ appliedCents: 100000, balanceCents: 200000, invoice: { total_cents: 300000 } })
    expect((await loadCustomerStatement(admin(), co.id, customerOf(job)))!.payments.map((p) => p.amountCents)).toEqual([100000])
    expect(await loadInvoiceDocument(admin(), co.id, inv(one), { office: true })).toMatchObject({ billTo: { name: 'First Bank' }, invoice: { total_cents: 9000000 }, balanceCents: 200000 })
  })

  it('D43c signed change orders that do not chain: the draw request says the original contract may be wrong', async () => {
    const { job, d } = await planned(300000, { draws: [10000000, 10000000] })
    const said = async () => (await loadDrawRequest({ admin: admin(), orgId: co.id, jobId: job }, (await line(job, 'Draw 1')).id))!.missing.join(' ')
    expect(await said()).not.toContain('original contract')
    await signChangeOrder(co, d, { coNumber: 'CO-001', original: 300000, updated: 305000 })
    await signChangeOrder(co, d, { coNumber: 'CO-002', original: 200000, updated: 201000 })
    expect(await said()).toContain('The signed change orders do not add up from one to the next')
  })

  it('D43b the bank\'s next draw request shows only what the bank paid on the short one', async () => {
    const { job, one } = await short()
    await put(job, one, 300000, 'homeowner')
    const r = (await loadDrawRequest({ admin: admin(), orgId: co.id, jobId: job }, (await line(job, 'Draw 2')).id))!
    expect(r.earlier).toMatchObject([{ label: 'Draw 1', paidCents: 8700000 }])
  })

  it('D44 the statement of a house a bank pays: bank money not on an invoice is left out, the client\'s own is listed; a house without a bank is as before', async () => {
    const { job } = await planned(300000, { draws: [10000000, 10000000] })
    const add = (jobId: string, payer: string, amountCents: number) => recordJobPayment(admin(), { orgId: co.id, jobId, paidAt: new Date().toISOString().slice(0, 10), amountCents, paymentType: 'other', method: 'check', payer, createdBy: co.ownerId } as never)
    await add(job, 'financing', 5000000); await add(job, 'homeowner', 200000)
    expect((await loadCustomerStatement(admin(), co.id, customerOf(job)))!.payments.map((p) => p.amountCents)).toEqual([200000])
    const plain = await house(1000)
    await add(plain.jobId, 'financing', 40000); await add(plain.jobId, 'homeowner', 10000)
    expect((await loadCustomerStatement(admin(), co.id, customerOf(plain.jobId)))!.payments.map((p) => p.amountCents).sort()).toEqual([10000, 40000])
  })

  it('D46 the office\'s own lists: the Customer File counts only what the client owes, and the connector names the bank', async () => {
    const { job, one } = await planned(300000, { deposit: 3000000, draws: [10000000, 10000000] }).then(async (p) => ({ ...p, one: await draw(p.job, 'Draw 1') }))
    const dep = (await ok(job, 'bill', { line_id: (await line(job, 'Deposit')).id })).invoiceId!
    await send(dep)
    const jobs = sql<any>(`select id, status, sale_amount::float, allow_close_with_balance, close_balance_by from production_jobs where id='${job}'`)
    const { money: file, failed } = await loadFileMoney(admin(), { canViewJobBilling: true, viewer: { orgId: co.id, role: 'admin' }, records: { jobs }, customer: { id: customerOf(job) } } as never)
    expect(failed).toBe(false)
    expect(file).toMatchObject({ owedCents: 3000000, owingJobIds: [job] })
    const profile = sql<any>(`select * from users where id='${co.ownerId}'`)[0]
    const listed = (await listInvoices.run({ admin: admin(), orgId: co.id, profile, userId: co.ownerId } as never, { job_id: job } as never)) as { data: { invoices: Array<{ id: string; billed_to?: string }> } }
    expect(Object.fromEntries(listed.data.invoices.map((i) => [i.id, i.billed_to ?? null]))).toEqual({ [one]: 'First Bank', [dep]: null })
  })

  it('D45 the bank\'s invoice is not emailed to the buyer address typed on the plan either', async () => {
    const { job, buyer } = await planned(300000, { draws: [10000000, 10000000] })
    const one = await draw(job, 'Draw 1')
    await ok(job, 'save_payer', { payer_id: buyer, contact_email: 'hart.home@example.test' })
    expect(await sendCustomerInvoice(admin(), co.id, inv(one), 'Hart.Home@example.test')).toMatchObject({ ok: false, status: 409 })
  })
})

// Last on purpose: it renames the tables, and the API needs a moment to know them again.
it('D31 before the database update: no plan, no Today row, no question on change orders, and invoices and payments work as always', async () => {
  // A draw that is late on Today, so the read at the end can be told from an empty answer.
  const { job: late } = await planned(200000, { draws: [10000000, 10000000] })
  await ok(late, 'ask', { line_id: (await line(late, 'Draw 1')).id, on: '2026-12-01' })
  const d = await house(1000)
  const flip = (on: boolean) => {
    const names = [['job_funding_lines', 'zz_lines'], ['job_funding_payers', 'zz_payers']]
    exec([...names.map(([a, b]) => (on ? `alter table ${a} rename to ${b}` : `alter table ${b} rename to ${a}`)),
      `alter table job_invoices rename column ${on ? 'funding_line_id to zz_line' : 'zz_line to funding_line_id'}`,
      `alter table job_change_orders rename column ${on ? 'added_days to zz_days' : 'zz_days to added_days'}`, "notify pgrst, 'reload schema'"].join('; '))
  }
  flip(true)
  try {
    for (let i = 0; i < 40; i++) { if ((await admin().from('job_funding_payers').select('id').limit(1)).error) break; await new Promise((r) => setTimeout(r, 250)) }
    expect(await loadFundingPlan({ admin: admin(), orgId: co.id, jobId: d.jobId })).toEqual({ ready: false })
    expect(await loadDrawsQueue(admin(), co.id)).toMatchObject({ count: 0, items: [] })
    expect(await changeOrderChoices(admin(), co.id, d.jobId)).toEqual({ addedDays: false, payers: [] })
    const res = await invoicesPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ invoice_kind: 'standard' }) }), { params: { id: d.jobId } })
    const made = (await res.json()).invoice
    expect(res.status).toBe(200)
    await send(made.id)
    expect((await loadInvoicePayers(admin(), co.id, d.jobId, [made.id])).get(made.id)?.payer).toBe('homeowner')
    const cust = sql<any>(`select customer_id from production_jobs where id='${d.jobId}'`)[0].customer_id
    expect((await loadPortalHome(admin(), { sessionId: 's', orgId: co.id, customerId: cust }))!.invoices.map((i) => i.id)).toEqual([made.id])
    expect((await loadInvoiceDocument(admin(), co.id, inv(made.id))).billTo).toMatchObject({ name: 'Hart Family' })
    await pay(d.jobId, made.id, 100000)
    expect(inv(made.id).status).toBe('paid')
  } finally {
    flip(false)
    // Wait on the joined read Today uses: the plain table answers again before its links to payers and jobs do.
    for (let i = 0; ; i++) {
      const back = await loadDrawsQueue(admin(), co.id).then((q) => q.count > 0, () => false)
      if (back) break
      if (i > 80) throw new Error('the renamed tables did not come back')
      await new Promise((r) => setTimeout(r, 250))
    }
  }
})
