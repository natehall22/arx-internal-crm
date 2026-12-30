/** @jest-environment node */
/**
 * Scenario F - the Supplier bills page on the REAL database (migration 202612290520), through the app's own routes. The claims to prove: a cost
 * is never counted twice and never half saved; voiding puts back exactly what was there; one bill per form; QuickBooks gets each cost once;
 * and a bill entered the old way is sent exactly as before.
 */
import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'

import { DELETE as costDELETE, PATCH as costPATCH } from '@/app/api/ops/jobs/[id]/cost-lines/[costLineId]/route'
import { GET as jobBillsGET } from '@/app/api/ops/jobs/[id]/bills/route'
import { GET as pageGET, POST as pagePOST } from '@/app/api/ops/bills/route'
import { GET as oneGET, POST as onePOST } from '@/app/api/ops/bills/[id]/route'
import { GET as formGET } from '@/app/api/ops/bills/form/route'
import { POST as poBillPOST } from '@/app/api/ops/purchase-orders/[id]/bills/route'
import { DELETE as poBillDELETE } from '@/app/api/ops/purchase-orders/[id]/bills/[billId]/route'
import type { BillRow } from '@/lib/bill-entry'
import { addJobCostLine, resolveVendorId } from '@/lib/job-cost-ledger'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { loadBillsDueQueue } from '@/lib/trade-bills-today'
import { addDaysYmd } from '@/lib/service-plans'
import { todayYmd } from '@/lib/timezone'
import { signInAs } from './auth-mock'
import { jobPageMoney } from './readers'
import { seedSignedRoofingJob, type RoofingDeal } from './roofing'
import { admin, cents, exec, makeCompany, makeUser, must, qbMapping, QbWorld, sql, type Company } from './world'

jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())

const SETTINGS = { features: { tradeBills: true, jobCosts: true, quickbooks: true }, quickbooks: qbMapping() }
const today = todayYmd('America/New_York')
const billDate = addDaysYmd(today, -3)
const qb = new QbWorld()
let co: Company
let abc: string
let n = 40

const req = (body?: unknown, url = 'http://x/api') => new Request(url, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }) as never
const read = async (r: Response | undefined): Promise<{ status: number; body: any }> => ({ status: r!.status, body: await r!.json() })
const newJob = async (c = co, over: Partial<Parameters<typeof seedSignedRoofingJob>[1]> = {}): Promise<RoofingDeal> => {
  const j = await seedSignedRoofingJob(c, { n: ++n, contractTotal: 20000, salesTax: 0, customerName: `Family ${n}`, email: `f${n}@example.test`, ...over })
  await syncJobSaleAndCommissionBase(admin(), { orgId: c.id, jobId: j.jobId })
  return j
}
let k = 0
const newKey = () => `form-${++k}-xxxx`
const enter = async (jobId: string, amount: number, over: Record<string, unknown> = {}) => read((await pagePOST(req({ action: 'enter', key: newKey(), vendor_id: abc, bill_date: billDate, amount, job_id: jobId, ...over })))!)
const saved = async (jobId: string, amount: number, over: Record<string, unknown> = {}): Promise<{ billId: string; costLineId: string }> => {
  const r = await enter(jobId, amount, over)
  if (r.status !== 200) throw new Error(`enter: ${JSON.stringify(r)}`)
  return r.body
}
const act = async (id: string, body: Record<string, unknown>) => read((await onePOST(req(body), { params: { id } }))!)
const voidIt = async (id: string) => { const r = await act(id, { action: 'void' }); if (r.status !== 200) throw new Error(`void: ${JSON.stringify(r)}`) }
const list = async (paid = false, q = ''): Promise<BillRow[]> => (await read((await pageGET(req(undefined, `http://x/api?${paid ? 'paid=1' : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`)))!)).body.bills
const typed = async (jobId: string, amount: number, over: Partial<Parameters<typeof addJobCostLine>[1]> = {}, orgId = co.id): Promise<string> => {
  const r = await addJobCostLine(admin(), { orgId, jobId, userId: null, description: 'Shingles', amount, costType: 'material', vendorId: null, source: 'manual', ...over })
  if (!r.ok) throw new Error(r.error)
  return r.line.id
}
/** Every column of the job's cost lines, but the stamp that says "touched". */
const lines = (jobId: string) => sql(`select to_jsonb(l) - 'updated_at' as l from job_cost_lines l where job_id='${jobId}' order by created_at, id`)
const bills = (jobId: string) => sql<any>(`select * from purchase_order_bills where job_id='${jobId}' order by created_at, id`)
const cost = async (jobId: string) => cents((await jobPageMoney(jobId)).cost.total)
const inBooks = (): any[] => qb.company(co.id).all('Bill')
const order = async (jobId: string, unit: number, over: Record<string, unknown> = {}): Promise<string> => {
  const o = await must<{ id: string }>(admin().from('supplier_orders').insert({ org_id: co.id, job_id: jobId, vendor_id: abc, po_number: `PO-F${++n}`, po_letter: 'A', status: 'sent', kind: 'general', first_sent_at: new Date().toISOString(), ...over }).select('id').single(), 'po')
  await must(admin().from('purchase_order_lines').insert({ org_id: co.id, supplier_order_id: o.id, position: 0, description: 'Shingles', quantity: 1, unit_cost: unit, cost_type: 'material' }).select('id'), 'po line')
  return o.id
}

beforeAll(async () => {
  co = await makeCompany('Test Roofers', SETTINGS)
  signInAs(co.ownerId)
  abc = (await resolveVendorId(admin(), co.id, 'Tryon Supply', null)) as string
})
beforeEach(() => signInAs(co.ownerId))

describe('a bill with no purchase order', () => {
  it('F1 one bill, one cost born unapproved, in the job’s history, on the page and on the job; void takes exactly that off', async () => {
    const j = await newJob()
    const before = lines(j.jobId)
    const b = await saved(j.jobId, 4120, { bill_number: '88213', due_date: addDaysYmd(today, 4) })
    expect(bills(j.jobId)).toMatchObject([{ id: b.billId, supplier_order_id: null, cost_line_id: b.costLineId, tied_cost: null, bill_number: '88213' }])
    expect(lines(j.jobId)).toMatchObject([{ l: { id: b.costLineId, purchase_order_bill_id: b.billId, source: 'vendor_bill', amount: 4120, approved: false, deduct_from_commission_base: false, incurred_on: billDate, vendor_id: abc, description: 'Vendor bill – Tryon Supply #88213' } }])
    expect(await cost(j.jobId)).toBe(412000)
    expect((await list()).find((x) => x.id === b.billId)).toMatchObject({ vendorName: 'Tryon Supply', ref: j.jobNumber, amountCents: 412000, settledCents: 0, dueDate: addDaysYmd(today, 4) })
    expect((await read((await jobBillsGET(req(), { params: { id: j.jobId } }))!)).body.bills).toMatchObject([{ id: b.billId, poId: null, poLabel: '' }])
    expect(JSON.stringify(sql(`select changes from production_job_changes where job_id='${j.jobId}'`))).toContain('Tryon Supply bill #88213: entered')
    expect((await loadBillsDueQueue(admin(), co.id)).items.find((x) => x.id === b.billId)?.href).toBe(`/ops/bills?bill=${b.billId}`)
    await voidIt(b.billId)
    await voidIt(b.billId) // again does nothing more
    expect(lines(j.jobId).filter((x: any) => x.l.status === 'active')).toEqual(before)
    expect(await cost(j.jobId)).toBe(0)
    expect((await list()).some((x) => x.id === b.billId)).toBe(false)
  })
  it('F2 whole or not at all: a cost the database refuses leaves no bill, and a payment stops a void', async () => {
    const j = await newJob()
    exec(`alter table job_cost_lines add constraint test_refuse check (job_id <> '${j.jobId}') not valid`)
    try { expect((await enter(j.jobId, 50, { bill_number: 'HALF' })).status).toBe(503) } finally { exec('alter table job_cost_lines drop constraint test_refuse') }
    expect(bills(j.jobId)).toEqual([])
    const b = await saved(j.jobId, 50, { bill_number: 'HALF' })
    expect((await act(b.billId, { action: 'record_payment', amount: 50, paid_on: today, method: 'cash', key: newKey() })).status).toBe(200)
    expect(await act(b.billId, { action: 'void' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('Take the payment off first') } })
    expect(await cost(j.jobId)).toBe(5000)
    expect((await list()).some((x) => x.id === b.billId)).toBe(false)
    expect((await list(true, 'tryon half')).map((x) => x.id)).toEqual([b.billId])
    expect(await list(true, 'nobody')).toEqual([])
  })
  it('F3 the same form 8 times at once is one bill; sent again later too; with another amount it is refused', async () => {
    const j = await newJob()
    const key = newKey()
    const all = await Promise.all(Array.from({ length: 8 }, () => enter(j.jobId, 300, { key, bill_number: 'EIGHT' })))
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(200))
    expect(new Set(all.map((r) => r.body.billId)).size).toBe(1)
    expect(bills(j.jobId)).toHaveLength(1)
    expect(await cost(j.jobId)).toBe(30000)
    expect(await enter(j.jobId, 300, { key, bill_number: 'EIGHT' })).toMatchObject({ status: 200, body: { again: true } })
    expect(await enter(j.jobId, 301, { key, bill_number: 'EIGHT' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('other details') } })
    await voidIt(all[0].body.billId)
    expect(await enter(j.jobId, 300, { key, bill_number: 'EIGHT' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('voided') } })
    expect(await cost(j.jobId)).toBe(0)
  })
  it('F3b 8 forms at once with the same new supplier make one supplier and one bill', async () => {
    const j = await newJob()
    const all = await Promise.all(Array.from({ length: 8 }, () => enter(j.jobId, 75, { vendor_id: undefined, vendor_name: 'Catawba Gutter Supply', bill_number: 'NEW-1' })))
    // A name or a number taken a moment ago is a plain answer or "try again", never a second one.
    expect(all.filter((r) => r.status === 200)).toHaveLength(1)
    expect(sql(`select id from vendors where org_id='${co.id}' and name='Catawba Gutter Supply'`)).toHaveLength(1)
    expect(await cost(j.jobId)).toBe(7500)
  })
})

describe('the bill for a cost that is already there', () => {
  it('F4 same amount: it asks, yes adds nothing and changes nothing but the link; void restores the row exactly', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 4120, { source: 'product_order_mirror' })
    await typed(j.jobId, 99)
    exec(`update job_cost_lines set approved = true, approved_by = '${co.ownerId}', approved_at = now() where id = '${id}'`)
    const before = lines(j.jobId)
    const asked = await enter(j.jobId, 4120, { bill_number: 'T-1' })
    expect(asked).toMatchObject({ status: 409, body: { ask: { kind: 'cost', choices: [{ kind: 'cost', id, amountCents: 412000, supplier: null, approved: true }] } } })
    expect(bills(j.jobId)).toEqual([])
    const b = await saved(j.jobId, 4120, { bill_number: 'T-1', tie: id, tie_cents: 412000 })
    expect(b.costLineId).toBe(id)
    expect(await cost(j.jobId)).toBe(421900)
    expect(lines(j.jobId)).toEqual(before.map((x: any) => (x.l.id === id ? { l: { ...x.l, purchase_order_bill_id: b.billId, vendor_id: abc } } : x)))
    await voidIt(b.billId)
    expect(lines(j.jobId)).toEqual(before)
  })
  it('F5 another amount: the cost becomes the bill’s; it can’t be edited or deleted underneath; void restores it, its code too', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 4000, { vendorId: abc })
    const before = lines(j.jobId)
    const b = await saved(j.jobId, 4310.55, { bill_number: 'T-2', tie: id, tie_cents: 400000 })
    expect(await cost(j.jobId)).toBe(431055)
    const at = { params: { id: j.jobId, costLineId: id } }
    expect((await costPATCH(req({ amount: 1 }), at))!.status).toBe(409)
    signInAs(await makeUser(co.id, 'admin', 'Ada'))
    expect((await costDELETE(req(), at))!.status).toBe(409)
    signInAs(co.ownerId)
    expect(await cost(j.jobId)).toBe(431055)
    expect(JSON.stringify(sql(`select changes from production_job_changes where job_id='${j.jobId}'`))).toContain('cost on the job')
    exec(`update job_cost_lines set cost_code = 'labor' where id = '${id}'; update purchase_order_bills set cost_code = 'labor' where id = '${b.billId}'`)
    // Payroll looked at the bill's amount; the old amount goes back for review, as any changed cost does.
    exec(`update job_cost_lines set approved = true, approved_by = '${co.ownerId}', approved_at = now() where id = '${id}'`)
    await voidIt(b.billId)
    expect(lines(j.jobId)).toEqual(before)
  })
  it('F6 payroll approved it at another amount: it stops, says so, and nothing moved; also when the approval lands in between', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 4000, { vendorId: abc })
    exec(`update job_cost_lines set approved = true where id = '${id}'`)
    const before = lines(j.jobId)
    expect(await enter(j.jobId, 4100, { tie: id, tie_cents: 400000 })).toMatchObject({ status: 409, body: { ask: { kind: 'approved', costCents: 400000 } } })
    // Past the first look, the database itself refuses.
    expect(() => exec(`select enter_vendor_bill('${co.id}', null, 'direct-key-1', jsonb_build_object('vendor_id', '${abc}', 'job_id', '${j.jobId}', 'amount', 4100, 'cost_type', 'material'), null, '${id}', 4000)`)).toThrow(/cost_approved/)
    expect(lines(j.jobId)).toEqual(before)
    expect(bills(j.jobId)).toEqual([])
    expect((await enter(j.jobId, 4000, { tie: id, tie_cents: 400000 })).status).toBe(200)
  })
  it('F7 no adds a new cost; several are offered, nearest first; crew time, the lender fee and other suppliers never', async () => {
    const j = await newJob()
    const far = await typed(j.jobId, 900, { vendorId: abc })
    const same = await typed(j.jobId, 1000, { vendorId: abc })
    const near = await typed(j.jobId, 1010, { vendorId: abc })
    const alike = (await resolveVendorId(admin(), co.id, 'Tryon Supply Co.', null)) as string
    const other = (await resolveVendorId(admin(), co.id, 'Lake Dumpsters', null)) as string
    const twin = await typed(j.jobId, 1000, { vendorId: alike })
    await typed(j.jobId, 1000, { vendorId: other })
    await typed(j.jobId, 1000, { source: 'time_entries' })
    await typed(j.jobId, 1000, { description: 'Lender / dealer fee', source: 'dealer_fee_sync' })
    const before = await cost(j.jobId)
    const ask = (await enter(j.jobId, 1000)).body.ask
    expect(ask.choices.map((c: any) => c.id).sort()).toEqual([far, same, near, twin].sort())
    expect(ask.choices.at(-1).id).toBe(far)
    // Said no to one of them: the others are still a question.
    expect((await enter(j.jobId, 1000, { not: [same] })).status).toBe(409)
    await saved(j.jobId, 1000, { not: ask.choices.map((c: any) => c.id) })
    expect(await cost(j.jobId)).toBe(before + 100000)
  })
  it('F8 two people match two bills to one cost at once: one wins, the other is told, the cost counts once', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 700, { vendorId: abc })
    const both = await Promise.all(Array.from({ length: 6 }, (_, i) => enter(j.jobId, 700, { bill_number: `RACE-${i}`, tie: id, tie_cents: 70000 })))
    expect(both.filter((r) => r.status === 200)).toHaveLength(1)
    expect(both.filter((r) => r.status === 409)).toHaveLength(5)
    expect(bills(j.jobId)).toHaveLength(1)
    expect(await cost(j.jobId)).toBe(70000)
    // A cost somebody changed since it was shown is asked about again, never overwritten.
    const id2 = await typed(j.jobId, 200, { vendorId: abc })
    exec(`update job_cost_lines set amount = 210 where id = '${id2}'`)
    expect(await enter(j.jobId, 200, { tie: id2, tie_cents: 20000 })).toMatchObject({ status: 409, body: { error: expect.stringContaining('changed that cost') } })
  })
})

describe('already entered', () => {
  it('F9 the same supplier and number, written another way, on any job: refused, with the bill to open; two at once make one', async () => {
    const [j, j2] = [await newJob(), await newJob()]
    const b = await saved(j.jobId, 10, { bill_number: 'INV 77' })
    expect(await enter(j2.jobId, 10, { bill_number: '#inv77' })).toMatchObject({ status: 409, body: { ask: { kind: 'entered', bill: { id: b.billId, amountCents: 1000, job: expect.stringContaining(j.jobNumber) } } } })
    const two = await Promise.all([enter(j2.jobId, 20, { bill_number: 'TWO' }), enter(j2.jobId, 20, { bill_number: 'two' })])
    expect(two.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await cost(j2.jobId)).toBe(2000)
    // Another supplier may use the same number. A voided bill frees it.
    const other = (await resolveVendorId(admin(), co.id, 'Ridge Metals', null)) as string
    expect((await enter(j.jobId, 11, { vendor_id: other, bill_number: 'INV 77' })).status).toBe(200)
    await voidIt(b.billId)
    expect((await enter(j2.jobId, 12, { bill_number: 'INV 77' })).status).toBe(200)
  })
  it('F10 a bill saved on its order without a number, same amount: "is it this one?", never a second cost in silence', async () => {
    const j = await newJob()
    const po = await order(j.jobId, 5000)
    const old = await read((await poBillPOST(req({ amount: 640, clientKey: newKey() }), { params: { id: po } }))!)
    expect(await enter(j.jobId, 640, { bill_number: 'LATER' })).toMatchObject({ status: 409, body: { ask: { kind: 'cost', choices: [{ kind: 'bill', id: old.body.billId }] } } })
    expect(await cost(j.jobId)).toBe(64000)
  })
})

describe('orders and visits', () => {
  it('F11 the job’s sent order takes the bill; over it asks; a draft or a material order does not take it, the bill still has a home', async () => {
    const j = await newJob()
    const po = await order(j.jobId, 1000)
    const b = await saved(j.jobId, 600, { bill_number: 'O-1' })
    expect(bills(j.jobId)[0].supplier_order_id).toBe(po)
    const over = await enter(j.jobId, 500, { bill_number: 'O-2' })
    expect(over.body.ask).toMatchObject({ kind: 'over', billedCents: 60000 })
    // Someone else billed the order after the question: it is asked again, not waved through.
    const poBill = await read((await poBillPOST(req({ amount: 100, billNumber: 'O-3', clientKey: newKey() }), { params: { id: po } }))!)
    expect(poBill.status).toBe(200)
    expect((await enter(j.jobId, 500, { bill_number: 'O-2', over_billed_cents: 60000 })).body.ask).toMatchObject({ kind: 'over', billedCents: 70000 })
    await saved(j.jobId, 500, { bill_number: 'O-2', over_billed_cents: 70000 })
    expect(sql(`select status from supplier_orders where id='${po}'`)).toEqual([{ status: 'billed' }])
    await voidIt(b.billId)
    expect(sql(`select status from supplier_orders where id='${po}'`)).toEqual([{ status: 'sent' }])
    // A bill matched to a cost, voided from its order's own card, puts the cost back too.
    const id = await typed(j.jobId, 40, { vendorId: abc })
    const t = await saved(j.jobId, 45, { bill_number: 'O-4', tie: id, tie_cents: 4000 })
    expect((await poBillDELETE(new Request('http://x', { method: 'DELETE' }) as never, { params: { id: po, billId: t.billId } }))!.status).toBe(200)
    expect(sql(`select amount::float, status, purchase_order_bill_id from job_cost_lines where id='${id}'`)).toEqual([{ amount: 40, status: 'active', purchase_order_bill_id: null }])

    const roof = await newJob()
    await order(roof.jobId, 9000, { kind: 'materials' })
    await saved(roof.jobId, 8800, { bill_number: 'SHINGLES' })
    expect(bills(roof.jobId)[0].supplier_order_id).toBeNull()
    expect(await cost(roof.jobId)).toBe(880000)
  })
  it('F12 a bill on a visit’s order is listed with its visit, and opens, is OK’d, held and paid from the page', async () => {
    const { customerId } = await newJob()
    const wo = await must<{ id: string; work_order_number: string }>(admin().from('work_orders').insert({ org_id: co.id, customer_id: customerId, title: 'Repair', status: 'pending', created_by: co.ownerId }).select('id, work_order_number').single(), 'visit')
    const po = await order(null as never, 200, { job_id: null, po_letter: null, work_order_id: wo.id })
    const r = await read((await poBillPOST(req({ amount: 200, billNumber: 'V-1', clientKey: newKey() }), { params: { id: po } }))!)
    const id = r.body.billId as string
    expect((await list()).find((b) => b.id === id)).toMatchObject({ jobId: null, visitId: wo.id, ref: String(wo.work_order_number), customer: `Family ${n - 1}` })
    const one = async () => (await read((await oneGET(req(), { params: { id } }))!)).body
    expect(await one()).toMatchObject({ for: expect.stringContaining('Visit'), jobId: null, files: { see: false }, bills: [{ id }] })
    expect((await act(id, { action: 'ok_to_pay', version: 1, ok: true })).status).toBe(200)
    expect((await act(id, { action: 'set_held', version: 2, amount: 20 })).status).toBe(200)
    expect((await act(id, { action: 'record_payment', amount: 180, paid_on: today, method: 'check', check_number: '9', key: newKey() })).status).toBe(200)
    expect((await one()).bills[0]).toMatchObject({ settledCents: 18000, heldCents: 2000 })
  })
})

describe('who', () => {
  const doors = async (jobId: string, billId: string) => {
    const s = [
      (await pageGET(req())!).status, (await formGET(req())!).status, (await formGET(req(undefined, 'http://x/api?q=oak'))!).status,
      (await oneGET(req(), { params: { id: billId } })!).status, (await act(billId, { action: 'ok_to_pay', version: 1, ok: true })).status,
      (await enter(jobId, 5)).status, (await pagePOST(req({ action: 'terms', vendor_id: abc, days: 5 }))!).status, (await jobBillsGET(req(), { params: { id: jobId } })!).status,
    ]
    return s
  }
  it('F13 the switch off, the money switch off, field roles and closers: every door is shut, on the page and the job alike', async () => {
    const j = await newJob()
    const b = await saved(j.jobId, 5, { bill_number: 'WHO' })
    const none = Array(8).fill(403)
    for (const role of ['field_tech', 'setter', 'canvasser', 'closer', 'sales_rep']) {
      const u = await makeUser(co.id, role, `No ${role}`)
      exec(`insert into user_permissions (org_id, user_id, permission_id) select '${co.id}', '${u}', id from permissions where name in ('money:record', 'reports:financials', 'jobs:view') on conflict do nothing`)
      signInAs(u)
      expect([role, await doors(j.jobId, b.billId)]).toEqual([role, none])
    }
    const off = await makeUser(co.id, 'admin', 'Off')
    exec(`insert into permission_denials (org_id, user_id, permission_name) values ('${co.id}', '${off}', 'money:record')`)
    signInAs(off)
    expect(await doors(j.jobId, b.billId)).toEqual(none)

    const plain = await makeCompany('No Bills Roofing', { features: { jobCosts: true } })
    signInAs(plain.ownerId)
    expect(await doors(j.jobId, b.billId)).toEqual(none)
  })
  it('F14 a person limited to some work sees, opens, finds and adds only those jobs’ and visits’ bills', async () => {
    const [mine, theirs] = [await newJob(), await newJob()]
    exec(`update customers set category = 'commercial' where id = '${mine.customerId}'; update customers set category = 'residential' where id = '${theirs.customerId}'`)
    const a = await saved(mine.jobId, 21, { bill_number: 'LIM-1' })
    const b = await saved(theirs.jobId, 22, { bill_number: 'LIM-2' })
    signInAs(await makeUser(co.id, 'operations', 'Lim', { category_limit: ['commercial'] }))
    expect((await list()).map((x) => x.id)).toEqual([a.billId])
    expect((await oneGET(req(), { params: { id: b.billId } })!).status).toBe(404)
    expect((await act(b.billId, { action: 'ok_to_pay', version: 1, ok: true })).status).toBe(404)
    expect((await enter(theirs.jobId, 23)).status).toBe(404)
    const found = async (q: string) => (await read((await formGET(req(undefined, `http://x/api?q=${q}`)))!)).body.jobs.map((x: any) => x.id)
    expect(await found(mine.jobNumber)).toEqual([mine.jobId])
    expect(await found(theirs.jobNumber)).toEqual([])
    // The number is taken on a job they can't see: said, with no way in and nothing about it.
    expect((await enter(mine.jobId, 22, { bill_number: 'LIM-2' })).body.ask).toEqual({ kind: 'entered', bill: { id: null, number: null, amountCents: 0, dueDate: null, job: null, credit: false } })
  })
  it('F15 two companies: nothing of one is seen, matched or changed from the other', async () => {
    const j = await newJob()
    const b = await saved(j.jobId, 31, { bill_number: 'ORG' })
    const line = await typed(j.jobId, 32, { vendorId: abc })
    const other = await makeCompany('Other Roofing', SETTINGS)
    const theirJob = await newJob(other)
    const theirVendor = (await resolveVendorId(admin(), other.id, 'Tryon Supply', null)) as string
    signInAs(other.ownerId)
    expect(await list()).toEqual([])
    expect((await oneGET(req(), { params: { id: b.billId } })!).status).toBe(404)
    expect((await act(b.billId, { action: 'void' })).status).toBe(404)
    expect((await enter(j.jobId, 5, { vendor_id: theirVendor })).status).toBe(404)
    expect((await enter(theirJob.jobId, 5)).status).toBe(409)
    expect((await enter(theirJob.jobId, 32, { vendor_id: theirVendor, tie: line, tie_cents: 3200 })).status).toBe(409)
    expect((await pagePOST(req({ action: 'terms', vendor_id: abc, days: 5 }))!).status).toBe(404)
    // The same number and the same key are free here.
    expect((await enter(theirJob.jobId, 31, { vendor_id: theirVendor, bill_number: 'ORG' })).status).toBe(200)
    expect(sql(`select status, amount::float from purchase_order_bills where id='${b.billId}'`)).toEqual([{ status: 'active', amount: 31 }])
  })
})

describe('QuickBooks', () => {
  const sent = (billId: string) => inBooks().filter((x) => String(x.PrivateNote).includes(billId))
  it('F16 a new bill goes once, with its due date; a matched cost that was never sent goes once too', async () => {
    const j = await newJob()
    const due = addDaysYmd(today, 27)
    const b = await saved(j.jobId, 410, { bill_number: 'QB-1', due_date: due })
    const id = await typed(j.jobId, 55, { vendorId: abc })
    const t = await saved(j.jobId, 56, { bill_number: 'QB-2', tie: id, tie_cents: 5500 })
    await qb.run(co.id)
    await qb.run(co.id)
    expect(sent(b.billId)).toMatchObject([{ TxnDate: billDate, DueDate: due, DocNumber: 'QB-1', TotalAmt: 410 }])
    expect(sent(t.billId)).toMatchObject([{ TotalAmt: 56 }])
    expect(sent(t.billId)[0].DueDate).toBeUndefined()
  })
  it('F17 matched, sent, voided, entered again: held until an owner says the first is gone from QuickBooks, then sent', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 88, { vendorId: abc })
    const first = await saved(j.jobId, 88, { bill_number: 'QB-3', tie: id, tie_cents: 8800 })
    await qb.run(co.id)
    await voidIt(first.billId)
    const second = await saved(j.jobId, 88, { bill_number: 'QB-3', tie: id, tie_cents: 8800 })
    await qb.run(co.id)
    expect(sent(second.billId)).toEqual([])
    const row = (bill: string, type: string) => sql<any>(`select id, status, error_code from integration_outbox where entity_id='${bill}' and event_type='${type}'`)[0]
    expect(row(second.billId, 'bill.recorded')).toMatchObject({ status: 'failed', error_code: 'earlier_bill' })
    const { retryRow, skipRow } = await import('@/lib/quickbooks/outbox')
    expect(await skipRow(admin(), co.id, row(first.billId, 'bill.voided').id, { by: co.ownerId, reason: 'Deleted there' })).toBe(true)
    expect(await retryRow(admin(), co.id, row(second.billId, 'bill.recorded').id)).toBe(true)
    await qb.run(co.id)
    expect(sent(second.billId)).toHaveLength(1)
  })
  it('F18 a bill entered the old way, on its order, is sent as it was before this change, field for field', async () => {
    const j = await newJob()
    const po = await order(j.jobId, 5000)
    const r = await read((await poBillPOST(req({ amount: 1234.56, billNumber: 'OLD-1', billDate, notes: 'ridge vent', clientKey: newKey() }), { params: { id: po } }))!)
    await qb.run(co.id)
    const [doc] = sent(r.body.billId)
    const number = sql<any>(`select po_number from supplier_orders where id='${po}'`)[0].po_number
    const { Id: _i, SyncToken: _s, TotalAmt: _t, Balance: _b, MetaData: _m, ...body } = doc
    expect(body).toEqual({
      VendorRef: body.VendorRef, TxnDate: billDate, DocNumber: 'OLD-1', PrivateNote: `[crm:bill:${r.body.billId}]`,
      Line: [{ Amount: 1234.56, Description: `PO ${number} — material — ridge vent`, DetailType: 'AccountBasedExpenseLineDetail', AccountBasedExpenseLineDetail: { AccountRef: { value: 'acct-exp' }, CustomerRef: body.Line[0].AccountBasedExpenseLineDetail.CustomerRef, BillableStatus: 'NotBillable' } }],
    })
  })
  it('F19 the form says where the bill goes, from the company’s own connection and settings', async () => {
    const goes = async () => (await read((await formGET(req()))!)).body.goesTo
    expect(await goes()).toEqual({ state: 'none', startDate: null })
    await must(admin().from('qb_connections').insert({ org_id: co.id, realm_id: `r-${randomUUID().slice(0, 8)}`, environment: 'sandbox', status: 'connected', refresh_token_ct: 'x' }).select('org_id'), 'connection')
    expect(await goes()).toEqual({ state: 'on', startDate: '2026-01-01' })
    exec(`update qb_connections set status='needs_reconnect' where org_id='${co.id}'`)
    expect((await goes()).state).toBe('reconnect')
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,confirmedAt}', 'null') where id='${co.id}'`)
    expect((await goes()).state).toBe('setup')
    // Off is settled only while the sender runs (scenario G10); with the setup not finished it may still go later.
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,bills,enabled}', 'false') where id='${co.id}'`)
    expect((await goes()).state).toBe('none')
    exec(`update qb_connections set status='connected' where org_id='${co.id}'; update orgs set settings = jsonb_set(settings, '{quickbooks,confirmedAt}', '"2026-01-02T00:00:00Z"') where id='${co.id}'`)
    expect((await goes()).state).toBe('off')
  })
})

describe('terms and the update itself', () => {
  it('F20 a supplier’s terms are saved with a line in its log, checked, and never both kinds', async () => {
    const terms = async (b: Record<string, unknown>) => (await pagePOST(req({ action: 'terms', vendor_id: abc, ...b }))!).status
    expect([await terms({ days: 30 }), await terms({ days: 400 }), await terms({ day: 32 }), await terms({ days: 5, day: 5 }), await terms({ day: 10 })]).toEqual([200, 400, 400, 400, 200])
    expect((await read((await formGET(req()))!)).body.suppliers.find((s: any) => s.id === abc)).toMatchObject({ terms: { days: null, day: 10 } })
    expect(sql(`select count(*)::int n from supplier_audit_log where vendor_id='${abc}'`)).toEqual([{ n: 2 }])
  })
  it('F21 run twice it changes nothing; before it, the page says not ready and bills on a job work as always; then on again', async () => {
    const file = (f: string) => readFileSync(`supabase/${f}`, 'utf8')
    const kept = () => JSON.stringify([sql(`select id, supplier_order_id, amount, status, cost_line_id from purchase_order_bills order by id`), sql(`select id, amount, status, approved, purchase_order_bill_id from job_cost_lines order by id`)])
    // Taking it off refuses while a live bill is matched to a cost (scenario G17); here none is.
    exec(`update purchase_order_bills set tied_cost = null where tied_cost is not null`)
    const before = kept()
    exec(file('migrations/202612290520_all_bills.sql'))
    expect(kept()).toBe(before)
    exec(file('rollbacks/202612290520_all_bills.rollback.sql'))
    exec(`notify pgrst, 'reload schema'`)
    await new Promise((r) => setTimeout(r, 1500))
    try {
      expect(kept()).toBe(before)
      expect((await read((await pageGET(req()))!)).body).toEqual({ ready: false })
      const j = await newJob()
      expect((await enter(j.jobId, 5)).status).toBe(503)
      const po = await order(j.jobId, 500)
      const r = await read((await poBillPOST(req({ amount: 70, billNumber: 'PRE', dueDate: today, clientKey: newKey() }), { params: { id: po } }))!)
      expect(r.status).toBe(200)
      expect((await read((await jobBillsGET(req(), { params: { id: j.jobId } }))!)).body).toMatchObject({ ready: true, canAdd: false, bills: [{ id: r.body.billId, amountCents: 7000 }] })
      expect((await loadBillsDueQueue(admin(), co.id)).items.find((x) => x.id === r.body.billId)?.href).toBe(`/ops/jobs/${j.jobId}?tab=money#job-bills`)
      expect((await poBillDELETE(new Request('http://x', { method: 'DELETE' }) as never, { params: { id: po, billId: r.body.billId } }))!.status).toBe(200)
      expect(await cost(j.jobId)).toBe(0)
    } finally {
      exec(file('migrations/202612290520_all_bills.sql'))
      exec(`notify pgrst, 'reload schema'`)
      await new Promise((r) => setTimeout(r, 1500))
    }
    expect((await read((await pageGET(req()))!)).body.ready).toBe(true)
  })
})
