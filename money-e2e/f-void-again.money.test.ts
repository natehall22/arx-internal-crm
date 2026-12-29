/** @jest-environment node */
/** Voiding an invoice that is void already, on the real database: it finishes what is missing and never undoes what people did since. */
import { randomUUID } from 'node:crypto'
import { admin, exec, makeCompany, makeUser, must, qbMapping, sql, type Company } from './world'
import { seedSignedRoofingJob } from './roofing'
import { signInAs } from './auth-mock'
import { PATCH } from '@/app/api/invoices/[invoiceId]/route'
import { finalizeAndSendInvoice } from '@/lib/invoices'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { voidAdjustment } from '@/lib/payroll-adjustments'
import { recordJobPayment } from '@/lib/job-payment-record'
jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())
const v = (id: string, o: object = {}) => PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ action: 'void', reason: 'Wrong lot', ...o }) }), { params: { invoiceId: id } })
let co: Company
beforeAll(async () => { process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'; co = await makeCompany('Void Again Co', { features: { quickbooks: true, projectTools: true, servicePlans: true }, quickbooks: qbMapping({ invoiceMode: 'per_invoice' }) }); signInAs(co.ownerId) })
const snap = (job: string) => ({
  job: sql<any>(`select sale_amount, commission_comp_base from production_jobs where id='${job}'`)[0],
  paid: sql<any>(`select l.*, p.status pstatus from payroll_payout_lines l join payroll_periods p on p.id=l.payroll_period_id where l.job_id='${job}'`),
  snaps: sql<any>(`select * from payroll_job_snapshots where job_id='${job}'`),
  adj: sql<any>(`select id, amount, base_delta, status, payroll_period_id from payroll_adjustments where job_id='${job}' order by created_at, id`),
  lines: sql<any>(`select id, invoice_id, updated_at from lot_work_lines where job_id='${job}' order by id`),
  inv: sql<any>(`select id, status, void_reason, voided_at from job_invoices where job_id='${job}' order by id`),
  pays: sql<any>(`select * from job_payments where job_id='${job}' order by id`),
  links: sql<any>(`select ip.* from invoice_payments ip join job_invoices i on i.id=ip.invoice_id where i.job_id='${job}' order by ip.id`),
  outbox: sql<any>(`select entity_id, event_type, status, attempt_count, idempotency_key, updated_at from integration_outbox where org_id='${co.id}' order by id`),
  hist: sql<any>(`select count(*)::int c from production_job_changes where job_id='${job}'`),
})
async function lot(n: number) {
  const d = await seedSignedRoofingJob(co, { n, contractTotal: 20000, salesTax: 0 })
  const prop = await must(admin().from('properties').insert({ org_id: co.id, customer_id: d.customerId, address_text: `${n} Lot St`, community: 'Oak Ridge', lot: String(n) }).select('id').single(), 'property')
  exec(`update production_jobs set property_id='${prop.id}' where id='${d.jobId}'`)
  const inv = await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: d.jobId, customer_id: d.customerId, invoice_number: `L-${n}`, status: 'draft', subtotal_cents: 100000, tax_cents: 0, total_cents: 100000 }).select('id').single(), 'inv')
  const line = await must(admin().from('lot_work_lines').insert({ org_id: co.id, job_id: d.jobId, description: 'Sod', qty: 1, unit_price_cents: 100000, line_date: '2026-11-01', invoice_id: inv.id }).select('id').single(), 'line')
  await must(admin().from('job_invoice_items').insert({ invoice_id: inv.id, description: 'Sod', qty: 1, unit_price_cents: 100000, line_total_cents: 100000, lot_work_line_id: line.id }).select('id').single(), 'item')
  await finalizeAndSendInvoice(admin(), inv.id, null)
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: d.jobId })
  return { ...d, inv: inv.id as string, line: line.id as string }
}
async function paidWeek(job: string, base: number) {
  const u = await makeUser(co.id, 'sales_rep', 'Closer')
  const [p, ps, s] = [randomUUID(), randomUUID(), randomUUID()]
  const c = JSON.stringify({ plan: { plan_type: 'percentage' }, calculation: { effectiveRate: 7, totalAmount: base * 0.07 } })
  exec(`set session_replication_role=replica;
   insert into payroll_periods (id, org_id, period_label, cutoff_at, lock_at, scheduled_pay_date, status) values ('${p}','${co.id}','wk ${p.slice(0, 5)}', timestamptz '2026-11-09 04:59:59+00' - (random()*80000)::int * interval '1 second','2026-11-10','2026-11-13','locked');
   insert into payroll_job_snapshots (id, org_id, payroll_period_snapshot_id, payroll_period_id, job_id, commission_base) values ('${s}','${co.id}','${ps}','${p}','${job}',${base});
   insert into payroll_payout_lines (org_id, payroll_period_id, payroll_job_snapshot_id, job_id, user_id, participant_role, gross_amount, net_amount, comp_plan_snapshot) values ('${co.id}','${p}','${s}','${job}','${u}','owner',${base * 0.07},${base * 0.07},'${c}'::jsonb);`)
  return u
}
it('lot job: void, 8 repeats at once, weeks later: nothing moves, one QuickBooks row, paid rows byte-identical', async () => {
  const j = await lot(11)
  expect(Number(snap(j.jobId).job.commission_comp_base)).toBe(21000)
  await paidWeek(j.jobId, 21000)
  const before = snap(j.jobId)
  // many at once on a live invoice
  const st = await Promise.all(Array.from({ length: 8 }, () => v(j.inv).then((r) => r.status)))
  for (const x of st) expect([200, 409]).toContain(x)
  const a = snap(j.jobId)
  expect(a.paid).toEqual(before.paid); expect(a.snaps).toEqual(before.snaps)
  expect(a.adj.map((x: any) => [Number(x.amount), Number(x.base_delta)])).toEqual([[-70, -1000]])
  expect(Number(a.job.commission_comp_base)).toBe(20000)
  exec(`update integration_outbox set status='completed', attempt_count=1 where org_id='${co.id}'`)
  exec(`update payroll_periods set status='locked' where id='${a.adj[0].payroll_period_id}'`) // the clawback week is approved too
  const b = snap(j.jobId)
  expect(await Promise.all(Array.from({ length: 8 }, () => v(j.inv, { release_cents: 100000 }).then((r) => r.status)))).toEqual(Array(8).fill(200))
  expect(snap(j.jobId)).toEqual(b)
  expect(b.outbox.filter((o: any) => o.entity_id === j.inv && o.event_type === 'invoice.voided')).toHaveLength(1)
})
it('QuickBooks row missing: 10 repeats at once make exactly one', async () => {
  const j = await lot(12); await v(j.inv)
  exec(`delete from integration_outbox where entity_id='${j.inv}' and event_type='invoice.voided'`)
  await Promise.all(Array.from({ length: 10 }, () => v(j.inv)))
  expect(snap(j.jobId).outbox.filter((o: any) => o.entity_id === j.inv && o.event_type === 'invoice.voided')).toHaveLength(1)
})
it('owner removed the take-back on purpose; stale tab repeats', async () => {
  const j = await lot(13); await paidWeek(j.jobId, 21000); await v(j.inv)
  const a = snap(j.jobId).adj
  expect(await voidAdjustment(admin(), co.id, a[0].id)).toEqual({ ok: true })
  await v(j.inv)
  expect(snap(j.jobId).adj.map((x: any) => x.status)).toEqual(['void'])
  expect(Number(snap(j.jobId).job.commission_comp_base)).toBe(20000)
})
it('line billed again on a new invoice and paid: old one tapped changes nothing', async () => {
  const j = await lot(14); await paidWeek(j.jobId, 21000); await v(j.inv)
  const n = await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: j.jobId, customer_id: j.customerId, invoice_number: 'L-14b', status: 'draft', subtotal_cents: 100000, tax_cents: 0, total_cents: 100000 }).select('id').single(), 'inv2')
  await must(admin().from('lot_work_lines').update({ invoice_id: n.id }).eq('id', j.line).select('id').single(), 'relink')
  await must(admin().from('job_invoice_items').insert({ invoice_id: n.id, description: 'Sod', qty: 1, unit_price_cents: 100000, line_total_cents: 100000, lot_work_line_id: j.line }).select('id').single(), 'item2')
  await finalizeAndSendInvoice(admin(), n.id, null)
  await recordJobPayment(admin(), { orgId: co.id, jobId: j.jobId, paidAt: '2026-11-20', amountCents: 2100000, paymentType: 'final', method: 'check', payer: 'homeowner', createdBy: null })
  const b = snap(j.jobId)
  expect((await v(j.inv)).status).toBe(200)
  expect(snap(j.jobId)).toEqual(b)
})
it('hand-set base on an old lot job, and a plain fixed job', async () => {
  const j = await lot(15); await v(j.inv); await paidWeek(j.jobId, 20000)
  exec(`update production_jobs set commission_comp_base=18000 where id='${j.jobId}'`)
  exec(`update job_invoices set voided_at = now() - interval '61 minutes' where id='${j.inv}'`)
  exec(`delete from integration_outbox where entity_id='${j.inv}'`)
  const h = snap(j.jobId); expect((await v(j.inv)).status).toBe(200); expect(snap(j.jobId)).toEqual(h)
  const d = await seedSignedRoofingJob(co, { n: 16, contractTotal: 9000, salesTax: 0 })
  const i = await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: d.jobId, customer_id: d.customerId, invoice_number: 'P-16', status: 'sent', subtotal_cents: 900000, tax_cents: 0, total_cents: 900000 }).select('id').single(), 'inv')
  await v(i.id); await paidWeek(d.jobId, 9000)
  exec(`update production_jobs set commission_comp_base=7000, sale_amount=9000 where id='${d.jobId}'`)
  const b = snap(d.jobId); await v(i.id); expect(snap(d.jobId)).toEqual(b)
})
it('hourly job: repeat weeks later is a no-op', async () => {
  const d = await seedSignedRoofingJob(co, { n: 17, contractTotal: 500, salesTax: 0 })
  exec(`update production_jobs set billing_mode='time_materials' where id='${d.jobId}'`)
  const mk = async (no: string) => (await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: d.jobId, customer_id: d.customerId, invoice_number: no, status: 'sent', issued_at: '2026-11-01', subtotal_cents: 100000, tax_cents: 0, total_cents: 100000 }).select('id').single(), 'inv')).id as string
  await mk('H-1'); await mk('H-2'); const a = await mk('H-3')
  await recordJobPayment(admin(), { orgId: co.id, jobId: d.jobId, paidAt: '2026-11-01', amountCents: 200000, paymentType: 'final', method: 'check', payer: 'homeowner', createdBy: null })
  await paidWeek(d.jobId, 3000); const q = await v(a); if (q.status === 409) { const qb = await q.json(); const c = qb.confirm_release_cents; expect((await v(a, { release_cents: c })).status).toBe(200) }
  const b = snap(d.jobId)
  expect(b.adj).toHaveLength(1)
  await Promise.all([v(a), v(a), v(a)]); expect(snap(d.jobId)).toEqual(b)
  expect(await voidAdjustment(admin(), co.id, b.adj[0].id)).toEqual({ ok: true })
  const c2 = snap(d.jobId); await v(a); expect(snap(d.jobId)).toEqual(c2)
})
it('money on it: unconfirmed never voids; money added between question and yes is refused; confirmed burst keeps payment once', async () => {
  const d = await seedSignedRoofingJob(co, { n: 18, contractTotal: 9000, salesTax: 0 })
  const i = (await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: d.jobId, customer_id: d.customerId, invoice_number: 'M-1', status: 'sent', subtotal_cents: 900000, tax_cents: 0, total_cents: 900000 }).select('id').single(), 'inv')).id as string
  await recordJobPayment(admin(), { orgId: co.id, jobId: d.jobId, paidAt: '2026-11-01', amountCents: 100000, paymentType: 'deposit', method: 'check', payer: 'homeowner', createdBy: null, applyToInvoiceIds: [i] } as never)
  const r = await v(i); const q = await r.json(); expect([r.status, q.confirm_release_cents]).toEqual([409, 100000])
  await recordJobPayment(admin(), { orgId: co.id, jobId: d.jobId, paidAt: '2026-11-02', amountCents: 50000, paymentType: 'deposit', method: 'check', payer: 'homeowner', createdBy: null, applyToInvoiceIds: [i] } as never)
  expect((await v(i, { release_cents: 100000 })).status).toBe(409)
  expect(snap(d.jobId).inv[0].status).not.toBe('void')
  const pays = snap(d.jobId).pays
  await Promise.all([1, 2, 3, 4].map(() => v(i, { release_cents: 150000 })))
  const e = snap(d.jobId); expect([e.inv[0].status, e.links.length, e.hist[0].c]).toEqual(['void', 0, expect.any(Number)]); expect(e.pays).toEqual(pays)
  await v(i, { release_cents: 150000 }); expect(snap(d.jobId)).toEqual(e)
  expect(sql<any>(`select count(*)::int c from production_job_changes where job_id='${d.jobId}' and changes::text like '%invoice_money_kept%'`)[0].c).toBe(1)
})
const plain = async (j: { jobId: string; customerId: string }, no: string) => (await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: j.jobId, customer_id: j.customerId, invoice_number: no, status: 'sent', issued_at: '2026-11-02', subtotal_cents: 50000, tax_cents: 0, total_cents: 50000 }).select('id').single(), 'plain')).id as string
it('the owner removed an EARLIER take-back; another, ordinary invoice on that job is voided and sent again: it stays removed', async () => {
  const j = await lot(31); await paidWeek(j.jobId, 21000); await v(j.inv)
  expect(await voidAdjustment(admin(), co.id, snap(j.jobId).adj[0].id)).toEqual({ ok: true })
  const b = await plain(j, 'B-31')
  expect((await v(b)).status).toBe(200)
  const s = snap(j.jobId)
  expect(s.adj.map((x: any) => x.status)).toEqual(['void'])
  expect((await v(b)).status).toBe(200)
  expect(snap(j.jobId)).toEqual(s)
})
it('the app clock ahead of the database: a line removed after the void still stays removed', async () => {
  const j = await lot(32); await paidWeek(j.jobId, 21000); await v(j.inv)
  await voidAdjustment(admin(), co.id, snap(j.jobId).adj[0].id)
  exec(`update job_invoices set voided_at = (select max(created_at) + interval '40 milliseconds' from payroll_adjustments where job_id='${j.jobId}') where id='${j.inv}'`)
  const s = snap(j.jobId)
  expect((await v(j.inv)).status).toBe(200)
  expect(snap(j.jobId)).toEqual(s)
})
