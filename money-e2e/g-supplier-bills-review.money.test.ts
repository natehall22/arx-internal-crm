/** @jest-environment node */
/**
 * Scenario G - what the independent review of the Supplier bills page found (2026-12-29), each on the REAL database: every way one paper could
 * still be counted twice, a form that saves twice, words that stop being true, and "only part of it".
 */
import { readFileSync } from 'fs'

import { GET as jobBillsGET } from '@/app/api/ops/jobs/[id]/bills/route'
import { GET as pageGET, POST as pagePOST } from '@/app/api/ops/bills/route'
import { GET as oneGET, POST as onePOST } from '@/app/api/ops/bills/[id]/route'
import { GET as formGET } from '@/app/api/ops/bills/form/route'
import { POST as poBillPOST } from '@/app/api/ops/purchase-orders/[id]/bills/route'
import { GET as costsGET } from '@/app/api/ops/jobs/[id]/cost-lines/route'
import { DELETE as costDELETE } from '@/app/api/ops/jobs/[id]/cost-lines/[costLineId]/route'
import { whereBillGoes, type BillRow } from '@/lib/bill-entry'
import { addJobCostLine, resolveVendorId } from '@/lib/job-cost-ledger'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { addDaysYmd } from '@/lib/service-plans'
import { todayYmd } from '@/lib/timezone'
import { voidingDoes } from '@/lib/trade-bills'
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
let n = 140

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
  co = await makeCompany('Review Roofers', SETTINGS)
  signInAs(co.ownerId)
  abc = (await resolveVendorId(admin(), co.id, 'Tryon Supply', null)) as string
})
beforeEach(() => signInAs(co.ownerId))


const onCard = async (po: string, amount: number, over: Record<string, unknown> = {}) => read((await poBillPOST(req({ amount, clientKey: newKey(), ...over }), { params: { id: po } }))!)
const another = (name: string) => resolveVendorId(admin(), co.id, name, null) as Promise<string>
const totalBooks = (id: string) => qb.company(co.id).all('Bill').filter((x: any) => String(x.PrivateNote).includes(id))
const outbox = (bill: string, type: string) => sql<any>(`select id, status, error_code, skipped_by from integration_outbox where entity_id='${bill}' and event_type='${type}'`)[0]

describe('H1 the same paper on the page and then on the order card', () => {
  it('G1 the same number asks on the card, whatever way it is written and whichever job it is on; yes still records it', async () => {
    const [j, j2] = [await newJob(), await newJob()]
    await saved(j.jobId, 640, { bill_number: 'X-9' })
    const po = await order(j.jobId, 5000)
    const po2 = await order(j2.jobId, 5000)
    for (const [at, amount] of [[po, 640], [po, 700], [po2, 640]] as const) {
      expect(await onCard(at, amount, { billNumber: 'x9' })).toMatchObject({ status: 409, body: { needsConfirm: true, confirmKind: 'duplicate', error: expect.stringContaining('$640.00') } })
    }
    expect(await cost(j.jobId)).toBe(64000)
    expect((await onCard(po2, 640, { billNumber: 'X-9', confirmDuplicate: true })).status).toBe(200)
  })
  it('G2 the same amount asks when the live bill has no order, or either has no number; another numbered bill on the order does not', async () => {
    const j = await newJob()
    await saved(j.jobId, 640, { bill_number: 'P-1' })
    const po = await order(j.jobId, 5000)
    expect((await onCard(po, 640, { billNumber: 'P-2' })).body.confirmKind).toBe('duplicate') // the page's bill has no order
    expect((await onCard(po, 640)).body.confirmKind).toBe('duplicate')
    const j2 = await newJob()
    const po2 = await order(j2.jobId, 5000)
    expect((await onCard(po2, 640, { billNumber: 'P-3' })).status).toBe(200)
    expect((await onCard(po2, 640, { billNumber: 'P-4' })).status).toBe(200) // two deliveries, both numbered, both on the order: as always
    expect((await onCard(po2, 640)).body.confirmKind).toBe('duplicate')
    // On the page's form the bill already on an order says which order.
    const at = sql<any>(`select po_number from supplier_orders where id='${po2}'`)[0].po_number
    expect((await enter(j2.jobId, 640)).body.ask.choices[0]).toMatchObject({ kind: 'bill', order: at })
  })
  it('G3 a company without Supplier bills is never asked: its order card is exactly as it was', async () => {
    const plain = await makeCompany('Plain Roofing', { features: { jobCosts: true } })
    signInAs(plain.ownerId)
    const j = await newJob(plain)
    const v = (await resolveVendorId(admin(), plain.id, 'Tryon Supply', null)) as string
    const mk = async (letter: string) => {
      const o = await must<{ id: string }>(admin().from('supplier_orders').insert({ org_id: plain.id, job_id: j.jobId, vendor_id: letter === 'A' ? v : await resolveVendorId(admin(), plain.id, 'Other', null), po_number: `PL-${letter}`, po_letter: letter, status: 'sent', kind: 'general', first_sent_at: new Date().toISOString() }).select('id').single(), 'po')
      await must(admin().from('purchase_order_lines').insert({ org_id: plain.id, supplier_order_id: o.id, position: 0, description: 'x', quantity: 1, unit_cost: 9000, cost_type: 'material' }).select('id'), 'line')
      return o.id
    }
    const po = await mk('A')
    expect((await onCard(po, 640, { billNumber: 'P-1' })).status).toBe(200)
    expect((await onCard(po, 640)).status).toBe(200)
  })
})

describe('M1 one form, one bill, whatever changed on it', () => {
  it('G4 the same form again with any other detail is refused, and nothing more is saved', async () => {
    const j = await newJob()
    const other = await another('Lake Metals')
    const key = newKey()
    const form = { key, bill_number: 'K-1', due_date: addDaysYmd(today, 9), cost_type: 'material' }
    await saved(j.jobId, 500, form)
    for (const change of [{ vendor_id: other }, { vendor_id: undefined, vendor_name: 'Brand New Supply' }, { due_date: addDaysYmd(today, 10) }, { due_date: null }, { cost_type: 'labor' }, { bill_number: 'K-2' }, { bill_date: today }]) {
      expect([change, await enter(j.jobId, 500, { ...form, ...change })]).toEqual([change, { status: 409, body: { error: expect.stringContaining('other details') } }])
    }
    expect(bills(j.jobId)).toHaveLength(1)
    expect(sql(`select id from vendors where org_id='${co.id}' and name='Brand New Supply'`)).toEqual([])
    // Exactly the same is still "saved", also after the due date was changed on the bill itself.
    await act(bills(j.jobId)[0].id, { action: 'set_due', version: 1, due_date: today })
    expect(await enter(j.jobId, 500, form)).toMatchObject({ status: 200, body: { again: true } })
  })
  it('G5 a new supplier: the same form again is one bill, another new name on it is refused', async () => {
    const j = await newJob()
    const form = { key: newKey(), vendor_id: undefined, vendor_name: 'Yadkin Supply', bill_number: 'K-9' }
    await saved(j.jobId, 80, form)
    expect(await enter(j.jobId, 80, { ...form, vendor_name: ' yadkin  supply ' })).toMatchObject({ status: 200, body: { again: true } })
    expect((await enter(j.jobId, 80, { ...form, vendor_name: 'Yadkin Metals' })).status).toBe(409)
    expect(bills(j.jobId)).toHaveLength(1)
  })
  it('G6 two suppliers on one form at the same instant: one bill', async () => {
    const j = await newJob()
    const other = await another('Lake Metals')
    const key = newKey()
    const all = await Promise.all([abc, other, abc, other].map((vendor_id) => enter(j.jobId, 45, { key, vendor_id, bill_number: 'K-RACE' })))
    expect(all.every((r) => r.status === 200 || r.status === 409)).toBe(true)
    expect(bills(j.jobId)).toHaveLength(1)
    expect(await cost(j.jobId)).toBe(4500)
  })
})

describe('M2 nearly the same number, L1 credits, L3 no number', () => {
  it('G7 zeros in front and dashes: asked, with the bill to open; no saves it; the exact number is refused', async () => {
    const j = await newJob()
    const a = await saved(j.jobId, 11, { bill_number: '00123' })
    const b = await saved(j.jobId, 12, { bill_number: 'INV-0055' })
    expect((await enter(j.jobId, 13, { bill_number: '123' })).body.ask).toMatchObject({ kind: 'near', bill: { id: a.billId, number: '00123' } })
    expect((await enter(j.jobId, 13, { bill_number: 'inv55' })).body.ask).toMatchObject({ kind: 'near', bill: { id: b.billId } })
    expect((await enter(j.jobId, 13, { bill_number: '1230' })).status).toBe(200)
    expect((await enter(j.jobId, 14, { bill_number: '123', not: [a.billId] })).status).toBe(200)
    expect((await enter(j.jobId, 14, { bill_number: '# 00123', not: [a.billId] })).body.ask).toMatchObject({ kind: 'entered' })
  })
  it('G8 a credit with that number is "already entered", not try again for ever', async () => {
    const j = await newJob()
    const po = await order(j.jobId, 5000)
    const c = await onCard(po, 30, { billNumber: 'CR-1', isCredit: true })
    expect(c.status).toBe(200)
    expect((await enter(j.jobId, 90, { bill_number: 'CR-1' })).body.ask).toMatchObject({ kind: 'entered', bill: { id: c.body.billId, credit: true } })
    expect(bills(j.jobId)).toHaveLength(1)
  })
  it('G9 the same bill with no number, typed by two people at once: one is saved, the other is asked', async () => {
    const j = await newJob()
    const two = await Promise.all(Array.from({ length: 6 }, () => enter(j.jobId, 260)))
    expect(two.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409])
    expect(two.filter((r) => r.status === 409).every((r) => r.body.ask?.kind === 'cost' && r.body.ask.choices[0].kind === 'bill')).toBe(true)
    expect(await cost(j.jobId)).toBe(26000)
  })
})

describe('M3 what the form says stays true', () => {
  it('G10 no QuickBooks yet: a bill saved now goes when it is set up later, as the form said; sending turned off: it never does', async () => {
    const j = await newJob()
    const goes = async () => (await read((await formGET(req()))!)).body.goesTo
    exec(`update orgs set settings = jsonb_set(jsonb_set(settings, '{features,quickbooks}', 'false'), '{quickbooks,confirmedAt}', 'null') where id='${co.id}'`)
    expect(await goes()).toMatchObject({ state: 'none' })
    const later = await saved(j.jobId, 71, { bill_number: 'LATER-1' })
    exec(`update orgs set settings = jsonb_set(jsonb_set(settings, '{features,quickbooks}', 'true'), '{quickbooks,confirmedAt}', '"2026-01-02T00:00:00Z"') where id='${co.id}'`)
    await qb.run(co.id)
    expect(totalBooks(later.billId)).toHaveLength(1)

    await must(admin().from('qb_connections').insert({ org_id: co.id, realm_id: `g-${co.id.slice(0, 8)}`, environment: 'sandbox', status: 'connected', refresh_token_ct: 'x' }).select('org_id'), 'connection')
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,bills,enabled}', 'false') where id='${co.id}'`)
    expect(await goes()).toMatchObject({ state: 'off' })
    // Off, and an owner turns it on before the sender's next run: it still goes, so the form says "for now".
    const onAgain = await saved(j.jobId, 73, { bill_number: 'OFF-0' })
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,bills,enabled}', 'true') where id='${co.id}'`)
    await qb.run(co.id)
    expect(totalBooks(onAgain.billId)).toHaveLength(1)
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,bills,enabled}', 'false') where id='${co.id}'`)
    expect(whereBillGoes(await goes(), billDate).text).toContain('Not sent to QuickBooks for now')
    const never = await saved(j.jobId, 72, { bill_number: 'OFF-1' })
    await qb.run(co.id)
    // Off, and the setup not finished: nothing has decided about it yet, so it may still go.
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,confirmedAt}', 'null') where id='${co.id}'`)
    expect(await goes()).toMatchObject({ state: 'none' })
    exec(`update orgs set settings = jsonb_set(jsonb_set(settings, '{quickbooks,bills,enabled}', 'true'), '{quickbooks,confirmedAt}', '"2026-01-02T00:00:00Z"') where id='${co.id}'`)
    await qb.run(co.id)
    expect(totalBooks(never.billId)).toEqual([])
  })
})

describe('the matched cost', () => {
  it('G11 (L4) one with no supplier takes the bill’s, and loses it again on void', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 410)
    const before = lines(j.jobId)
    const b = await saved(j.jobId, 410, { bill_number: 'L4', tie: id, tie_cents: 41000 })
    expect(sql(`select vendor_id from job_cost_lines where id='${id}'`)).toEqual([{ vendor_id: abc }])
    await voidIt(b.billId)
    expect(lines(j.jobId)).toEqual(before)
  })
  it('G12 (L5) sent, voided with no line for it, matched again: the line to skip is made, and it goes once that is done', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 95, { vendorId: abc })
    const first = await saved(j.jobId, 95, { bill_number: 'L5', tie: id, tie_cents: 9500 })
    await qb.run(co.id)
    await voidIt(first.billId)
    exec(`delete from integration_outbox where entity_id='${first.billId}' and event_type='bill.voided'`)
    const second = await saved(j.jobId, 95, { bill_number: 'L5', tie: id, tie_cents: 9500 })
    await qb.run(co.id)
    expect(outbox(second.billId, 'bill.recorded')).toMatchObject({ status: 'failed', error_code: 'earlier_bill' })
    expect(outbox(first.billId, 'bill.voided')).toMatchObject({ status: 'failed', error_code: 'bill_voided' })
    const { retryRow, skipRow } = await import('@/lib/quickbooks/outbox')
    await skipRow(admin(), co.id, outbox(first.billId, 'bill.voided').id, { by: co.ownerId })
    await retryRow(admin(), co.id, outbox(second.billId, 'bill.recorded').id)
    await qb.run(co.id)
    expect(totalBooks(second.billId)).toHaveLength(1)
  })
  it('G13 (L2) the database refuses a cost that is not this bill’s: amount, approval, commission, source, job', () => {
    const jobId = sql<any>(`select id from production_jobs where org_id='${co.id}' limit 1`)[0].id
    const good = { org_id: co.id, job_id: jobId, vendor_id: abc, description: 'x', amount: 5, cost_type: 'material', source: 'vendor_bill', status: 'active', approved: false, deduct_from_commission_base: false, incurred_on: billDate }
    let i = 0
    const call = (over: object) => exec(`select enter_vendor_bill('${co.id}', null, 'direct-l2-${++i}', '${JSON.stringify({ vendor_id: abc, job_id: jobId, amount: 5, cost_type: 'material', bill_number: `L2-${i}` })}', '${JSON.stringify({ ...good, ...over })}')`)
    for (const bad of [{ amount: 6 }, { approved: true }, { deduct_from_commission_base: true }, { source: 'manual' }, { job_id: co.id }, { vendor_id: co.id }, { status: 'archived' }]) expect(() => call(bad)).toThrow(/bad_cost/)
    call({})
  })
})

describe('only part of it, more bills are coming', () => {
  const amounts = (jobId: string) => sql<any>(`select amount::float a from job_cost_lines where job_id='${jobId}' and status='active' order by amount`).map((x) => x.a)
  it('G14 the bill is its own cost, the first one drops by it, the total stays; the rest is still there for the next bill; void puts it back', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 1000, { vendorId: abc, costType: 'subcontractor' })
    const before = lines(j.jobId)
    const a = await saved(j.jobId, 400, { bill_number: 'PT-1', tie: id, tie_cents: 100000, part: true })
    expect(a.costLineId).not.toBe(id)
    expect(amounts(j.jobId)).toEqual([400, 600])
    expect(sql(`select distinct cost_type from job_cost_lines where job_id='${j.jobId}'`)).toEqual([{ cost_type: 'subcontractor' }])
    const ask = (await enter(j.jobId, 650, { bill_number: 'PT-2' })).body.ask
    expect(ask.choices).toMatchObject([{ kind: 'cost', id, amountCents: 60000 }])
    const b = await saved(j.jobId, 650, { bill_number: 'PT-2', tie: id, tie_cents: 60000 })
    expect(amounts(j.jobId)).toEqual([400, 650])
    // Voided in the "wrong" order, everything still ends where it started.
    await voidIt(a.billId)
    expect(amounts(j.jobId)).toEqual([650])
    await voidIt(b.billId)
    expect(lines(j.jobId).filter((x: any) => x.l.status === 'active')).toEqual(before)
  })
  it('G15 part of an approved cost stops; part of the whole, or of less than the bill, is refused; many at once never take more than there is', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 1000, { vendorId: abc })
    for (const amount of [1000, 1100]) expect((await enter(j.jobId, amount, { tie: id, tie_cents: 100000, part: true })).status).toBe(400)
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => enter(j.jobId, 300, { bill_number: `PR-${i}`, tie: id, tie_cents: 100000, part: true })))
    expect(all.filter((r) => r.status === 200)).toHaveLength(1)
    expect(await cost(j.jobId)).toBe(100000)
    exec(`update job_cost_lines set approved = true where id='${id}'`)
    expect((await enter(j.jobId, 100, { bill_number: 'PR-9', tie: id, tie_cents: 70000, part: true })).body.ask).toMatchObject({ kind: 'approved' })
    expect(await cost(j.jobId)).toBe(100000)
  })
})

describe('after the clearance: what is said is what happens', () => {
  it('G18 voiding a part says what the job total does, and it does that: the rest is there, billed, or deleted', async () => {
    const sheet = async (id: string) => (await read((await oneGET(req(), { params: { id } }))!)).body.bills.find((b: any) => b.id === id)
    for (const rest of ['here', 'billed', 'gone'] as const) {
      const j = await newJob()
      const id = await typed(j.jobId, 1000, { vendorId: abc })
      const a = await saved(j.jobId, 400, { bill_number: `V-${rest}`, tie: id, tie_cents: 100000, part: true })
      if (rest === 'billed') await saved(j.jobId, 600, { bill_number: 'V-rest', tie: id, tie_cents: 60000 })
      if (rest === 'gone') {
        const boss = await makeUser(co.id, 'admin', 'Del')
        signInAs(boss)
        const costs = (await read((await costsGET(req(), { params: { id: j.jobId } }))!)).body.costLines
        expect(costs.map((c: any) => [c.id === id, c.part_billed ?? false]).sort()).toEqual([[false, false], [true, true]]) // the delete question warns on the rest only
        expect((await costDELETE(req(), { params: { id: j.jobId, costLineId: id } }))!.status).toBe(200)
        signInAs(co.ownerId)
      }
      const b = await sheet(a.billId)
      expect(b.restOfCost).toBe(rest)
      const before = await cost(j.jobId)
      await voidIt(a.billId)
      const drop = before - (await cost(j.jobId))
      expect([rest, drop, /goes down by \$400/.test(voidingDoes(b))]).toEqual([rest, rest === 'here' ? 0 : 40000, rest !== 'here'])
    }
  })
  it('G19 the same form with another answer is "other details", never "saved"; the same answer, or none, still is', async () => {
    const no = { status: 409, body: { error: expect.stringContaining('other details') } }
    const j = await newJob()
    const id = await typed(j.jobId, 1000, { vendorId: abc })
    const answers = { whole: { tie: id, tie_cents: 100000 }, part: { tie: id, tie_cents: 100000, part: true }, fresh: { not: [id] } }
    for (const [first, a] of Object.entries(answers)) {
      const form = { key: newKey(), bill_number: `AN-${first}` }
      const b = await saved(j.jobId, 400, { ...form, ...a })
      for (const [then, x] of Object.entries(answers)) expect([first, then, await enter(j.jobId, 400, { ...form, ...x })]).toMatchObject([first, then, first === then ? { status: 200, body: { again: true, billId: b.billId } } : no])
      expect(await enter(j.jobId, 400, form)).toMatchObject({ status: 200, body: { again: true } })
      await voidIt(b.billId)
    }
    // Both on their way at once: one bill, and only its own answer hears "saved".
    const form = { key: newKey(), bill_number: 'AN-RACE' }
    const sent = await Promise.all([answers.whole, answers.fresh, answers.part, answers.whole, answers.fresh, answers.part].map((a) => enter(j.jobId, 400, { ...form, ...a })))
    expect(sent.map((r) => r.status).sort()).toEqual([200, 200, 409, 409, 409, 409])
    expect(sent[0].status === sent[3].status && sent[1].status === sent[4].status && sent[2].status === sent[5].status).toBe(true)
    expect(bills(j.jobId).filter((b) => b.status === 'active')).toHaveLength(1)
  })
})

describe('the QuickBooks state of a bill', () => {
  it('G16 waiting, in QuickBooks, needs you, not sent; nothing at all for a company that does not send bills', async () => {
    const j = await newJob()
    const state = async (id: string) => (await list()).find((b) => b.id === id)?.quickBooks ?? null
    const a = await saved(j.jobId, 61, { bill_number: 'ST-1' })
    const old = await saved(j.jobId, 62, { bill_number: 'ST-2', bill_date: '2025-12-30' })
    expect([await state(a.billId), await state(old.billId)]).toEqual(['waiting', 'not_sent'])
    await qb.run(co.id)
    expect([await state(a.billId), await state(old.billId)]).toEqual(['sent', 'not_sent'])
    exec(`delete from qb_links where crm_id='${a.billId}'; update integration_outbox set status='failed', error_kind='needs_you' where entity_id='${a.billId}'`)
    expect(await state(a.billId)).toBe('needs_you')
    expect((await read((await oneGET(req(), { params: { id: a.billId } }))!)).body.bills.find((b: any) => b.id === a.billId).quickBooks).toBe('needs_you')
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,bills,enabled}', 'false') where id='${co.id}'`)
    expect(await state(a.billId)).toBeNull()
    exec(`update orgs set settings = jsonb_set(settings, '{quickbooks,bills,enabled}', 'true') where id='${co.id}'`)
  })
})

describe('M4 taking the update off', () => {
  it('G17 refuses while a live bill is matched to a cost, and says so; nothing is changed', async () => {
    const j = await newJob()
    const id = await typed(j.jobId, 77, { vendorId: abc })
    await saved(j.jobId, 78, { bill_number: 'RB', tie: id, tie_cents: 7700 })
    const off = readFileSync('supabase/rollbacks/202612290520_all_bills.rollback.sql', 'utf8')
    expect(() => exec(off)).toThrow(/matched/)
    expect(off.split('begin;')[0]).toMatch(/refuses/i)
    expect((await list()).length).toBeGreaterThan(0)
  })
})
