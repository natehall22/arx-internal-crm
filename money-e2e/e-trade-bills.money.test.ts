/** @jest-environment node */
/**
 * Scenario E - trade bills (home builder) on the REAL database: SQL functions of migration 202612290310, through the app's own routes and
 * action door. The claim to prove: marking a bill OK to pay, held, waiting or paid moves NO money number anywhere. Cost, profit,
 * commission, customer payments, reports and QuickBooks are read back after every step.
 */
import { admin, cents, exec, makeCompany, makeUser, must, qbMapping, QbWorld, sql, type Company } from './world'
import { seedSignedRoofingJob, type RoofingDeal } from './roofing'
import { jobPageMoney, opsBoardJob, rptCosts, rptJob } from './readers'
import { signInAs } from './auth-mock'
import { readFileSync } from 'fs'
import { GET as billsGET, POST as billsPOST } from '@/app/api/ops/jobs/[id]/bills/route'
import { GET as budgetGET } from '@/app/api/ops/jobs/[id]/budget/route'
import { GET as historyGET } from '@/app/api/ops/jobs/[id]/history/route'
import { POST as poBillPOST } from '@/app/api/ops/purchase-orders/[id]/bills/route'
import { DELETE as poBillDELETE } from '@/app/api/ops/purchase-orders/[id]/bills/[billId]/route'
import { jobDirectCost, resolveVendorId } from '@/lib/job-cost-ledger'
import { loadJobCommissions } from '@/lib/job-commission-actual'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { setBudgetLine } from '@/lib/project-tools/budget-db'
import { addDaysYmd } from '@/lib/service-plans'
import { todayYmd } from '@/lib/timezone'
import { withHouse, type TradeBill } from '@/lib/trade-bills'
import { loadBillsDueQueue } from '@/lib/trade-bills-today'

jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())

const BUILDER = { profile: { id: 'home_builder', version: 13 }, features: { projectTools: true, tradeBills: true, jobCosts: true, quickbooks: true }, quickbooks: qbMapping() }
const today = todayYmd('America/New_York')
const qb = new QbWorld()
let co: Company
let job: RoofingDeal
let framer: string
let po: string
let poN = 0

const req = (body?: unknown) => new Request('http://x', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }) as never
const post = async (body: Record<string, unknown>, jobId = job.jobId): Promise<{ status: number; body: any }> => { const r = (await billsPOST(req(body), { params: { id: jobId } }))!; return { status: r.status, body: (await r.json()) as any } }
const view = async (jobId = job.jobId) => (await (await billsGET(req(), { params: { id: jobId } })).json()) as any
const bill = async (id: string): Promise<TradeBill> => (await view()).bills.find((b: TradeBill) => b.id === id)
const change = async (id: string, action: string, input: Record<string, unknown>) => { const r = await post({ action, bill_id: id, version: (await bill(id)).version, ...input }); if (r.status !== 200) throw new Error(`${action}: ${JSON.stringify(r)}`); return r }
let k = 0
const pay = (id: string, amount: number, over: Record<string, unknown> = {}) => post({ action: 'record_payment', bill_id: id, amount, paid_on: today, method: 'check', check_number: '1041', key: `key-${++k}-xxxx`, ...over })
async function order(lines: Array<[string, number, string, string | null]>, jobId = job.jobId, vendor = framer): Promise<string> {
  const o = await must<{ id: string }>(admin().from('supplier_orders').insert({ org_id: co.id, job_id: jobId, vendor_id: vendor, po_number: `PO-${++poN}`, po_letter: String.fromCharCode(64 + poN), status: 'sent', kind: 'general', first_sent_at: new Date().toISOString() }).select('id').single(), 'po')
  await must(admin().from('purchase_order_lines').insert(lines.map(([description, unit_cost, cost_type, cost_code], position) => ({ org_id: co.id, supplier_order_id: o.id, position, description, quantity: 1, unit_cost, cost_type, cost_code }))).select('id'), 'po lines')
  return o.id
}
async function addBill(poId: string, amount: number, over: Record<string, unknown> = {}): Promise<string> {
  const r = (await poBillPOST(req({ amount, clientKey: `bill-${++k}-xxxx`, ...over }), { params: { id: poId } }))!
  const b = (await r.json()) as any
  if (!b.ok) throw new Error(`bill: ${JSON.stringify(b)}`)
  return b.billId
}
/** Every number that must not move, from every reader. */
async function money(jobId = job.jobId) {
  const row = (await admin().from('production_jobs').select('sale_amount, commission_comp_base, dealer_fee_amount, status').eq('id', jobId).single()).data as any
  const page = await jobPageMoney(jobId)
  const board = await opsBoardJob(jobId)
  const rpt = rptJob(jobId)
  return JSON.stringify({
    row, payments: page.summary, commission: (await loadJobCommissions(admin(), co.id, [jobId])).get(jobId) ?? null,
    cost: cents(jobDirectCost(page.cost, row.dealer_fee_amount)), board: board?.job_costs, boardCollected: board?.collected_cents,
    rpt, rptCosts: rptCosts(jobId).map((c) => [c.description, c.amount, c.cost_type]),
    lines: sql(`select amount, cost_type, status, approved, incurred_on from job_cost_lines where job_id='${jobId}' order by created_at, id`),
    outbox: sql(`select event_type, entity_id, count(*)::int n from integration_outbox where org_id='${co.id}' and event_type like 'bill.%' group by 1, 2 order by 1, 2`),
  })
}
const costCents = async () => cents((await jobPageMoney(job.jobId)).cost.total)
const house = async () => { const b = (await (await budgetGET(req(), { params: { id: job.jobId } })).json()) as any; return { ...withHouse(b.view, b.codes, b.house), house: b.house } }

beforeAll(async () => {
  co = await makeCompany('Test Homes', BUILDER)
  signInAs(co.ownerId)
  job = await seedSignedRoofingJob(co, { n: 1, contractTotal: 500000, salesTax: 0, customerName: 'Hart Family' })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job.jobId })
  framer = (await resolveVendorId(admin(), co.id, 'Tri-County Framing', null)) as string
  po = await order([['Framing labor', 20000, 'subcontractor', 'labor'], ['Lumber', 5000, 'material', null]])
})

describe('one bill, from recorded to paid', () => {
  let id: string
  it('E1 recording it: due date, the order’s main code, the cost counted once, one QuickBooks event', async () => {
    id = await addBill(po, 18000, { billNumber: 'TC-1', dueDate: addDaysYmd(today, 3) })
    expect(await bill(id)).toMatchObject({ amountCents: 1800000, dueDate: addDaysYmd(today, 3), costCode: 'labor', okToPay: null, heldCents: 0, settledCents: 0, waitsOn: null })
    expect(await costCents()).toBe(1800000)
    expect(sql<any>(`select cost_code from job_cost_lines where purchase_order_bill_id='${id}'`)).toEqual([{ cost_code: 'labor' }])
  })
  it('E2 OK to pay, held, part paid, paid: every money number stays exactly the same', async () => {
    await qb.run(co.id)
    const before = await money()
    const books = JSON.stringify(qb.company(co.id).store)
    await change(id, 'ok_to_pay', { ok: true })
    expect(await money()).toBe(before)
    expect(await bill(id)).toMatchObject({ settledCents: 0, okToPay: { by: expect.any(String) } })
    await change(id, 'set_held', { amount: 1800 })
    expect((await pay(id, 10000)).status).toBe(200)
    expect(await money()).toBe(before)
    const over = await pay(id, 6200.01, { check_number: '1042' })
    expect(over).toMatchObject({ status: 409, body: { openCents: 620000 } })
    expect((await pay(id, 6200, { check_number: '1042' })).status).toBe(200)
    await change(id, 'set_held', { amount: 0 })
    expect((await pay(id, 1800, { method: 'ach', check_number: '99' })).status).toBe(200)
    const b = await bill(id)
    expect(b).toMatchObject({ settledCents: 1800000, heldCents: 0 })
    expect(b.payments.map((p) => [p.amountCents, p.method, p.checkNumber])).toEqual([[1000000, 'check', '1041'], [620000, 'check', '1042'], [180000, 'ach', null]])
    expect(await money()).toBe(before)
    await qb.run(co.id)
    await qb.run(co.id)
    expect(JSON.stringify(qb.company(co.id).store)).toBe(books)
    expect(Object.keys(qb.company(co.id).store).filter((x) => /billpayment/i.test(x))).toEqual([])
  })
  it('E3 the same payment sent twice, and at the same moment, is one payment', async () => {
    const b2 = await addBill(po, 1000, { billNumber: 'TC-2' })
    const key = 'same-key-1234'
    const both = await Promise.all([pay(b2, 400, { key }), pay(b2, 400, { key })])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect((await bill(b2)).settledCents).toBe(40000)
    // Two people, two forms, each for all that is left: one wins.
    const race = await Promise.all([pay(b2, 600, { check_number: '1' }), pay(b2, 600, { check_number: '2' })])
    expect(race.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await bill(b2)).settledCents).toBe(100000)
  })
  it('E3b the same form with another amount is refused, and so is one whose payment was taken off; the same check asks first', async () => {
    const b = await addBill(po, 1000, { billNumber: 'TC-3B' })
    const key = 'form-key-3b'
    const first = { key, check_number: '2001' }
    expect((await pay(b, 300, first)).status).toBe(200)
    expect(await pay(b, 300, first)).toMatchObject({ status: 200, body: { changed: false } })
    for (const other of [pay(b, 301, first), pay(b, 300, { ...first, check_number: '2002' }), pay(b, 300, { ...first, method: 'ach' }), pay(b, 300, { ...first, note: 'x' })]) expect((await other)).toMatchObject({ status: 409, body: { error: expect.stringContaining('other details') } })
    expect((await bill(b)).settledCents).toBe(30000)

    expect(await pay(b, 100, { check_number: ' 2001 ' })).toMatchObject({ status: 409, body: { needsConfirm: true, error: 'This check is already recorded. Record it again?' } })
    expect((await bill(b)).settledCents).toBe(30000)
    expect((await pay(b, 100, { check_number: '2001', confirm_check: true })).status).toBe(200)
    expect((await bill(b)).settledCents).toBe(40000)

    await post({ action: 'remove_payment', bill_id: b, payment_id: (await bill(b)).payments[0].id })
    expect(await pay(b, 300, { ...first, confirm_check: true })).toMatchObject({ status: 409, body: { error: expect.stringContaining('taken off') } })
    expect((await bill(b)).settledCents).toBe(10000)
  })
  it('E4 a bill with a payment cannot be voided; taken off, it can, and only then the cost leaves', async () => {
    const b3 = await addBill(po, 500, { billNumber: 'TC-3' })
    const cost = await costCents()
    await pay(b3, 500)
    const del = () => poBillDELETE(new Request('http://x', { method: 'DELETE' }) as never, { params: { id: po, billId: b3 } })
    expect((await del())!.status).toBe(409)
    expect(() => exec(`update purchase_order_bills set status='void' where id='${b3}'`)).toThrow(/bill_has_payments/)
    expect(await costCents()).toBe(cost)
    const p = (await bill(b3)).payments[0]
    expect((await post({ action: 'remove_payment', bill_id: b3, payment_id: p.id })).body).toMatchObject({ ok: true, changed: true })
    expect((await post({ action: 'remove_payment', bill_id: b3, payment_id: p.id })).body).toMatchObject({ ok: true, changed: false })
    expect(await costCents()).toBe(cost)
    expect((await del())!.status).toBe(200)
    expect(await costCents()).toBe(cost - 50000)
    expect(await pay(b3, 1)).toMatchObject({ status: 409 })
  })
  it('E5 a stale screen is refused, and changes one at a time leave their history, hidden from people without money', async () => {
    const b = await bill(id)
    await change(id, 'set_due', { due_date: today })
    expect((await post({ action: 'set_due', bill_id: id, version: b.version, due_date: null })).status).toBe(409)
    const seen = JSON.stringify(await (await historyGET(req(), { params: { id: job.jobId } }))!.json())
    expect(seen).toContain('Tri-County Framing bill #TC-1: OK to pay')
    expect(seen).toContain('$10,000.00')
    const crew = await makeUser(co.id, 'field_tech', 'Finn')
    signInAs(crew)
    expect(JSON.stringify(await (await historyGET(req(), { params: { id: job.jobId } }))!.json())).not.toContain('Tri-County')
    expect((await billsGET(req(), { params: { id: job.jobId } }))!.status).toBe(403)
    expect((await pay(id, 1)).status).toBe(403)
    signInAs(co.ownerId)
  })
})

describe('credits', () => {
  it('E6 a credit settles a bill once, never past what is left of it, only for the same vendor and house; cost does not move again', async () => {
    const b = await addBill(po, 900, { billNumber: 'TC-6' })
    const c = await addBill(po, 300, { billNumber: 'CR-6', isCredit: true })
    const before = await money()
    expect((await pay(b, 300.01, { credit_bill_id: c })).status).toBe(409)
    expect((await pay(b, 200, { credit_bill_id: c })).status).toBe(200)
    expect((await pay(b, 200, { credit_bill_id: c })).status).toBe(409)
    expect((await pay(c, 10)).status).toBe(409)
    expect((await post({ action: 'ok_to_pay', bill_id: c, version: (await bill(c)).version, ok: true })).status).toBe(409)
    expect(await money()).toBe(before)
    expect((await bill(c)).settledCents).toBe(20000)
    expect((await poBillDELETE(new Request('http://x', { method: 'DELETE' }) as never, { params: { id: po, billId: c } }))!.status).toBe(409)
    const other = (await resolveVendorId(admin(), co.id, 'Ridge Roofing', null)) as string
    const po2 = await order([['Roof', 9000, 'subcontractor', null]], job.jobId, other)
    const theirs = await addBill(po2, 9000)
    expect((await pay(theirs, 50, { credit_bill_id: c })).status).toBe(409)
  })
})

describe('the house', () => {
  it('E7 an order and its bill are the same money; paid is real money only; left takes both off once', async () => {
    const fresh = await seedSignedRoofingJob(co, { n: 2, contractTotal: 300000, salesTax: 0, customerName: 'Doyle Family' })
    const was = job
    job = fresh
    try {
      const o = await order([['Framing labor', 20000, 'subcontractor', 'labor']])
      await setBudgetLine(admin(), { orgId: co.id, userId: co.ownerId, jobId: fresh.jobId }, { code: 'labor', amount: 25000 })
      expect((await house()).rows.find((r) => r.code === 'labor')).toMatchObject({ orderedCents: 2000000, billedCents: 0, paidCents: 0, toComeCents: 2000000, leftCents: 500000 })
      const b = await addBill(o, 12000)
      expect((await house()).rows.find((r) => r.code === 'labor')).toMatchObject({ billedCents: 1200000, toComeCents: 800000, leftCents: 500000 })
      await pay(b, 5000)
      const c = await addBill(o, 1000, { isCredit: true })
      await pay(b, 1000, { credit_bill_id: c })
      const h = await house()
      expect(h.rows.find((r) => r.code === 'labor')).toMatchObject({ actual: 11000, billedCents: 1100000, paidCents: 500000, toComeCents: 900000, leftCents: 500000 })
      // Moved to another code: spent follows, the total does not change.
      const total = h.totals
      const cost = await costCents()
      await change(b, 'set_code', { cost_code: 'materials' })
      expect((await house()).totals).toEqual(total)
      expect(await costCents()).toBe(cost)
    } finally { job = was }
  })
})

describe('Today, and who may touch what', () => {
  it('E8 only bills still owed and due within a week; another company sees and changes nothing', async () => {
    const late = await addBill(po, 77, { billNumber: 'LATE', dueDate: addDaysYmd(today, -2) })
    await addBill(po, 78, { billNumber: 'FAR', dueDate: addDaysYmd(today, 30) })
    const q = await loadBillsDueQueue(admin(), co.id)
    expect(q.items.map((i) => [i.title, i.note])).toEqual([['Tri-County Framing #LATE, Hart Family', '$77 · 2 days late · not OK’d yet']])
    await pay(late, 77)
    expect((await loadBillsDueQueue(admin(), co.id)).count).toBe(0)

    const other = await makeCompany('Other Homes', BUILDER)
    signInAs(other.ownerId)
    expect((await billsGET(req(), { params: { id: job.jobId } }))!.status).toBe(404)
    expect((await pay(late, 1)).status).toBe(404)
    const direct = await admin().rpc('record_vendor_bill_payment', { p_org: other.id, p_user: other.ownerId, p_bill: late, p_amount: 1, p_paid_on: today, p_method: 'cash', p_check: null, p_note: null, p_key: 'cross-1234', p_credit_bill: null })
    expect(direct.error?.message).toMatch(/bill_not_found/)
    expect((await loadBillsDueQueue(admin(), other.id)).count).toBe(0)
    signInAs(co.ownerId)
  })
  it('E9 waits on is its own fact: it stops nothing', async () => {
    const b = await addBill(po, 60, { billNumber: 'W' })
    const r = await admin().rpc('set_vendor_bill', { p_org: co.id, p_user: co.ownerId, p_bill: b, p_version: 1, p_patch: { waits_on_line_id: '11111111-1111-4111-8111-111111111111', waits_on_label: 'Draw 4' } })
    expect(r.data).toEqual({ changed: true, version: 2 })
    expect((await bill(b)).waitsOn).toMatchObject({ label: 'A draw taken off the plan' })
    expect((await pay(b, 60)).status).toBe(200)
    expect(await bill(b)).toMatchObject({ okToPay: null, settledCents: 6000 })
  })
  it('E10 switched off: the bill is saved exactly as before, nothing of this is offered', async () => {
    const plain = await makeCompany('Plain Roofing', { features: { quickbooks: false } })
    const d = await seedSignedRoofingJob(plain, { n: 1, contractTotal: 1000, salesTax: 0 })
    const v = await resolveVendorId(admin(), plain.id, 'ABC', null)
    const o = await must<{ id: string }>(admin().from('supplier_orders').insert({ org_id: plain.id, job_id: d.jobId, vendor_id: v, po_number: 'P-1', po_letter: 'A', status: 'sent', kind: 'general', first_sent_at: new Date().toISOString() }).select('id').single(), 'po')
    signInAs(plain.ownerId)
    await addBill(o.id, 50, { dueDate: today, costCode: 'labor' })
    expect(sql(`select due_date, cost_code, ok_to_pay_at, held_amount from purchase_order_bills where org_id='${plain.id}'`)).toEqual([{ due_date: null, cost_code: null, ok_to_pay_at: null, held_amount: 0 }])
    expect(sql(`select cost_code from job_cost_lines where org_id='${plain.id}'`)).toEqual([{ cost_code: null }])
    expect((await billsGET(req(), { params: { id: d.jobId } })).status).toBe(403)
    signInAs(co.ownerId)
  })
})

describe('the update itself', () => {
  const file = (f: string) => readFileSync(`supabase/${f}`, 'utf8')
  it('E11 run twice changes nothing; rolled back, bills and costs stay and the app works as before it; then on again', async () => {
    const kept = () => JSON.stringify([sql(`select id, amount, status, cost_line_id from purchase_order_bills where org_id='${co.id}' order by id`), sql(`select id, amount, status, cost_code from job_cost_lines where org_id='${co.id}' order by id`)])
    const paid = () => sql<any>(`select count(*)::int n from vendor_bill_payments`)[0].n
    const [before, payments] = [kept(), paid()]
    exec(file('migrations/202612290310_vendor_bill_payments.sql'))
    expect([kept(), paid()]).toEqual([before, payments])
    exec(file('rollbacks/202612290310_vendor_bill_payments.rollback.sql'))
    expect(kept()).toBe(before)
    expect(await view()).toEqual({ ready: false })
    expect((await (await budgetGET(req(), { params: { id: job.jobId } })).json() as any).house).toBeUndefined()
    expect(await loadBillsDueQueue(admin(), co.id)).toMatchObject({ count: 0 })
    const cost = await costCents()
    const plain = await addBill(po, 10, { billNumber: 'BEFORE', dueDate: today })
    expect(await costCents()).toBe(cost + 1000)
    expect((await poBillDELETE(new Request('http://x', { method: 'DELETE' }) as never, { params: { id: po, billId: plain } }))!.status).toBe(200)
    expect(await costCents()).toBe(cost)
    exec(file('migrations/202612290310_vendor_bill_payments.sql'))
    expect(kept()).not.toBe(before) // only the bill recorded and voided in between
    expect(paid()).toBe(0)
  })
})
