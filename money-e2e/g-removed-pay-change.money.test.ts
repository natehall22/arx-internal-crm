/** @jest-environment node */
/**
 * A commission change line an owner REMOVED stays removed: a payment or an invoice edit on the job never brings it back, the base going
 * back writes nothing, and past the removed line only the part beyond is written. On the real database, with the SQL writer from before migration 202612290510 and with
 * the one after it (the app is live for a while on the old one).
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { admin, exec, makeCompany, makeUser, must, sql, type Company } from './world'
import { seedSignedRoofingJob, signChangeOrder, type RoofingDeal } from './roofing'
import { signInAs } from './auth-mock'
import { PATCH } from '@/app/api/invoices/[invoiceId]/route'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { recordJobPayment } from '@/lib/job-payment-record'
import { voidAdjustment } from '@/lib/payroll-adjustments'
import { syncCommissionChangesForJob } from '@/lib/payroll-commission-change'

jest.mock('@/lib/auth', () => require('./auth-mock').mockAuthModule())

const DIR = join(process.cwd(), 'supabase/migrations')
const FN = /create or replace function public\.payroll_add_commission_changes\([\s\S]*?\n\$\$;/
const fnIn = (end: string) => FN.exec(readFileSync(join(DIR, readdirSync(DIR).find((f) => f.endsWith(end))!), 'utf8'))![0]
const BEFORE = fnIn('_hourly_billing.sql')
const AFTER = fnIn('_removed_commission_change_stays.sql')

let co: Company
let n = 700
beforeAll(async () => {
  process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
  co = await makeCompany('Removed Pay Co')
  signInAs(co.ownerId)
})
afterAll(() => {
  exec(AFTER)
  delete process.env.PAYROLL_PAY_WEEK_ENABLED
})

type Line = { id: string; amount: number; base_delta: number; status: string; reason: string; payroll_period_id: string }
const rows = (job: string) => sql<Line>(`select id, amount::float8 amount, base_delta::float8 base_delta, status, reason, payroll_period_id from payroll_adjustments where job_id = '${job}' and kind = 'commission_change' order by created_at, id`)
const lines = (job: string) => rows(job).map((r) => [r.amount, r.status])
const remove = async (job: string) => {
  for (const r of rows(job).filter((x) => x.status === 'pending')) expect(await voidAdjustment(admin(), co.id, r.id)).toEqual({ ok: true })
}
const pay = (job: string, cents: number) =>
  recordJobPayment(admin(), { orgId: co.id, jobId: job, paidAt: '2026-11-22', amountCents: cents, paymentType: 'final', method: 'check', payer: 'homeowner', createdBy: null, applyToInvoices: false } as never)
const patch = async (invoiceId: string, body: object) => {
  const res = await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }) as never, { params: { invoiceId } } as never)
  expect(res.status).toBe(200)
}
const invoice = async (d: RoofingDeal, status: string, cents = 100000) =>
  (await must(admin().from('job_invoices').insert({ org_id: co.id, job_id: d.jobId, customer_id: d.customerId, invoice_number: `R-${randomUUID().slice(0, 8)}`, status, issued_at: '2026-11-01', subtotal_cents: cents, tax_cents: 0, total_cents: cents }).select('id').single(), 'invoice')).id as string

/** The week that paid this job (closer 7% of `base`), approved. */
async function paidWeek(job: string, base: number): Promise<string> {
  const user = await makeUser(co.id, 'sales_rep', 'Closer')
  const [p, ps, s] = [randomUUID(), randomUUID(), randomUUID()]
  const snap = JSON.stringify({ plan: { plan_type: 'percentage' }, calculation: { effectiveRate: 7, totalAmount: base * 0.07 } })
  exec(`set session_replication_role = replica;
    insert into payroll_periods (id, org_id, period_label, cutoff_at, lock_at, scheduled_pay_date, status) values ('${p}', '${co.id}', 'wk ${p.slice(0, 5)}', timestamptz '2026-11-09 04:59:59+00' - ${n} * interval '1 second', '2026-11-10', '2026-11-13', 'locked');
    insert into payroll_job_snapshots (id, org_id, payroll_period_snapshot_id, payroll_period_id, job_id, commission_base) values ('${s}', '${co.id}', '${ps}', '${p}', '${job}', ${base});
    insert into payroll_payout_lines (org_id, payroll_period_id, payroll_job_snapshot_id, job_id, user_id, participant_role, gross_amount, net_amount, comp_plan_snapshot) values ('${co.id}', '${p}', '${s}', '${job}', '${user}', 'owner', ${base * 0.07}, ${base * 0.07}, '${snap}'::jsonb);`)
  return user
}

/** By the hour: three $1,000 invoices, all paid, commission paid on $3,000; plus a draft nobody was sent. */
async function hourly() {
  const d = await seedSignedRoofingJob(co, { n: ++n, contractTotal: 500, salesTax: 0 })
  exec(`update production_jobs set billing_mode = 'time_materials' where id = '${d.jobId}'`)
  const inv = [await invoice(d, 'sent'), await invoice(d, 'sent'), await invoice(d, 'sent')]
  const draft = await invoice(d, 'draft')
  await pay(d.jobId, 300000)
  const user = await paidWeek(d.jobId, 3000)
  return { ...d, inv, draft, user }
}
/** Fixed price: $20,000 signed and paid in full, commission paid on $20,000; plus a draft invoice. */
async function fixed() {
  const d = await seedSignedRoofingJob(co, { n: ++n, contractTotal: 20000, salesTax: 0 })
  await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: d.jobId })
  await pay(d.jobId, 2000000)
  const draft = await invoice(d, 'draft')
  const user = await paidWeek(d.jobId, 20000)
  const change = async (coNumber: string, original: number, updated: number) => {
    await signChangeOrder(co, d, { coNumber, original, updated })
    await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: d.jobId })
  }
  return { ...d, draft, user, change }
}
const editDraft = (id: string) => patch(id, { action: 'add_item', description: 'Dump fee', qty: 1, unit_price_cents: 100 })
const waiting = (job: string) => sql(`select commission_change_wait w from production_jobs where id = '${job}'`)[0].w

describe.each([['before the migration', BEFORE], ['after the migration', AFTER]])('new app, %s', (_name, fn) => {
  beforeAll(() => exec(fn))

  it('by the hour, a drop: removed, then a payment, an invoice edit and a repeat sync bring nothing back; the next drop is only the new $1,000', async () => {
    const j = await hourly()
    await patch(j.inv[2], { action: 'void', reason: 'Wrong hours' })
    expect(lines(j.jobId)).toEqual([[-70, 'pending']])
    await remove(j.jobId)
    await pay(j.jobId, 1000)
    await editDraft(j.draft)
    await syncCommissionChangesForJob(admin(), co.id, j.jobId)
    expect(lines(j.jobId)).toEqual([[-70, 'void']])
    await patch(j.inv[1], { action: 'void', reason: 'Wrong hours' })
    expect(lines(j.jobId)).toEqual([[-70, 'void'], [-70, 'pending']])
    expect(rows(j.jobId)[1]).toMatchObject({ base_delta: -1000 })
    expect(rows(j.jobId)[1].reason).toContain('paid base $3,000.00 → $1,000.00 (−$2,000.00), less −$1,000.00 removed earlier = −$1,000.00 ×')
    expect(waiting(j.jobId)).toBeNull()
  })

  it('by the hour, a raise: removed, stays removed; more paid hours pay only on the new money', async () => {
    const j = await hourly()
    await invoice(j, 'sent')
    await pay(j.jobId, 100000)
    expect(lines(j.jobId)).toEqual([[70, 'pending']])
    await remove(j.jobId)
    await pay(j.jobId, 1000)
    await editDraft(j.draft)
    expect(lines(j.jobId)).toEqual([[70, 'void']])
    await invoice(j, 'sent', 200000)
    await pay(j.jobId, 200000)
    expect(lines(j.jobId)).toEqual([[70, 'void'], [140, 'pending']])
  })

  it('fixed price, a drop and then a second drop', async () => {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    expect(lines(j.jobId)).toEqual([[-140, 'pending']])
    await remove(j.jobId)
    await pay(j.jobId, 1000)
    await editDraft(j.draft)
    expect(lines(j.jobId)).toEqual([[-140, 'void']])
    await j.change('2', 18000, 17000)
    expect(lines(j.jobId)).toEqual([[-140, 'void'], [-70, 'pending']])
  })

  it('fixed price, a raise and then a second raise', async () => {
    const j = await fixed()
    await j.change('1', 20000, 24000)
    await pay(j.jobId, 400000)
    expect(lines(j.jobId)).toEqual([[280, 'pending']])
    await remove(j.jobId)
    await pay(j.jobId, 1000)
    await editDraft(j.draft)
    expect(lines(j.jobId)).toEqual([[280, 'void']])
    await j.change('2', 24000, 25000)
    await pay(j.jobId, 100000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [70, 'pending']])
  })

  it('a raise removed, then its change order is voided: the rep loses nothing; a real drop after that is taken in full', async () => {
    const j = await fixed()
    await j.change('1', 20000, 24000)
    await pay(j.jobId, 400000)
    await remove(j.jobId)
    exec(`update job_change_orders set status = 'voided' where job_id = '${j.jobId}'`)
    await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: j.jobId })
    expect(sql(`select commission_comp_base::float8 b from production_jobs where id = '${j.jobId}'`)[0].b).toBe(20000)
    expect(lines(j.jobId)).toEqual([[280, 'void']])
    await j.change('2', 20000, 19000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-70, 'pending']])
    await syncCommissionChangesForJob(admin(), co.id, j.jobId)
    expect(lines(j.jobId)).toHaveLength(2)
  })

  it('by the hour, a drop removed, then the invoice is sent again: no extra pay; then a raise removed too, and both stay away', async () => {
    const j = await hourly()
    await patch(j.inv[2], { action: 'void', reason: 'Wrong hours' })
    await remove(j.jobId)
    await invoice(j, 'sent')
    await syncCommissionChangesForJob(admin(), co.id, j.jobId)
    expect(lines(j.jobId)).toEqual([[-70, 'void']])
    await invoice(j, 'sent')
    await pay(j.jobId, 100000)
    expect(lines(j.jobId)).toEqual([[-70, 'void'], [70, 'pending']])
    await remove(j.jobId)
    await patch(j.inv[1], { action: 'void', reason: 'Wrong hours' })
    await patch(j.inv[0], { action: 'void', reason: 'Wrong hours' })
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[-70, 'void'], [70, 'void']])
  })

  it('two syncs at once after a removal: nothing comes back', async () => {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    await remove(j.jobId)
    const sync = () => syncCommissionChangesForJob(admin(), co.id, j.jobId)
    await Promise.all([sync(), sync()])
    expect(lines(j.jobId)).toEqual([[-140, 'void']])
  })

  it('removed twice in a row (the owner removes the second line too): both stay removed', async () => {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    await remove(j.jobId)
    await j.change('2', 18000, 17000)
    await remove(j.jobId)
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[-140, 'void'], [-70, 'void']])
  })
})

describe('a raise and its take-back both removed (needs removed_at, so after the migration)', () => {
  beforeAll(() => exec(AFTER))
  const voidOrders = async (job: string) => {
    exec(`update job_change_orders set status = 'voided' where job_id = '${job}'`)
    await syncJobSaleAndCommissionBase(admin(), { orgId: co.id, jobId: job })
  }
  const removeOne = async (job: string, i: number) => expect(await voidAdjustment(admin(), co.id, rows(job)[i].id)).toEqual({ ok: true })
  const both = async () => {
    const j = await fixed()
    await j.change('1', 20000, 24000)
    await pay(j.jobId, 400000)
    await voidOrders(j.jobId)
    expect(lines(j.jobId)).toEqual([[280, 'pending'], [-280, 'pending']])
    return j
  }

  it.each([[[0, 1]], [[1, 0]]])('removed in the order %j: nothing comes back, and a real drop is taken in full', async (order) => {
    const j = await both()
    for (const i of order) await removeOne(j.jobId, i)
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-280, 'void']])
    await j.change('2', 20000, 17000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-280, 'void'], [-210, 'pending']])
  })

  it('removed a week apart, with a sync between: the cancelling line is taken back too, then the real drop', async () => {
    const j = await both()
    await removeOne(j.jobId, 0)
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-280, 'pending'], [280, 'pending']])
    exec(`alter table payroll_adjustments disable trigger user; update payroll_adjustments set created_at = created_at - interval '7 days', removed_at = removed_at - interval '7 days' where job_id = '${j.jobId}'; alter table payroll_adjustments enable trigger user`)
    await removeOne(j.jobId, 1)
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-280, 'void'], [280, 'pending'], [-280, 'pending']])
    await j.change('2', 20000, 17000)
    expect(lines(j.jobId).slice(4)).toEqual([[-210, 'pending']])
  })

  it('the same two rows, but the raise was removed before a real drop to 16,000 was written: the drop stays forgiven', async () => {
    const j = await fixed()
    await j.change('1', 20000, 24000)
    await pay(j.jobId, 400000)
    await remove(j.jobId)
    exec(`update job_change_orders set status = 'voided' where job_id = '${j.jobId}'`)
    await j.change('2', 20000, 16000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-280, 'pending']])
    await remove(j.jobId)
    await j.change('3', 16000, 17000)
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[280, 'void'], [-280, 'void']])
  })

  it('the mirror: a drop and its return both removed, then a paid raise', async () => {
    const j = await fixed()
    await j.change('1', 20000, 17000)
    await voidOrders(j.jobId)
    expect(lines(j.jobId)).toEqual([[-210, 'pending'], [210, 'pending']])
    await remove(j.jobId)
    await j.change('2', 20000, 23000)
    await pay(j.jobId, 300000)
    expect(lines(j.jobId)).toEqual([[-210, 'void'], [210, 'void'], [210, 'pending']])
  })

  it('a database without the column yet: the app still reads, writes and keeps a removed line away', async () => {
    exec(`${BEFORE} drop trigger trg_payroll_adjustment_removed_at on payroll_adjustments; alter table payroll_adjustments drop column removed_at; notify pgrst, 'reload schema'`)
    try {
      await new Promise((r) => setTimeout(r, 1500))
      const j = await fixed()
      await j.change('1', 20000, 18000)
      await remove(j.jobId)
      await pay(j.jobId, 1000)
      await j.change('2', 18000, 17000)
      expect(lines(j.jobId)).toEqual([[-140, 'void'], [-70, 'pending']])
    } finally {
      exec(`${readFileSync(join(DIR, readdirSync(DIR).find((f) => f.endsWith('_removed_commission_change_stays.sql'))!), 'utf8')} notify pgrst, 'reload schema'`)
      await new Promise((r) => setTimeout(r, 1500))
    }
  })
})

describe('an approval taking the week while the owner taps Remove', () => {
  beforeAll(() => exec(AFTER))
  const claim = (period: string) => exec(`update payroll_periods set lock_claim_token = gen_random_uuid(), lock_claimed_at = now() where id = '${period}'`)
  const release = (period: string) => exec(`update payroll_periods set lock_claim_token = null, lock_claimed_at = null where id = '${period}'`)
  /** The real client, with `run` called right before / right after the removal's own write. */
  function around(when: 'before' | 'after', run: () => void) {
    const db = admin()
    return new Proxy(db, {
      get(t, k) {
        if (k !== 'from') return Reflect.get(t, k)
        return (table: string) => {
          const q = t.from(table)
          if (table !== 'payroll_adjustments') return q
          return new Proxy(q, {
            get(qt, qk) {
              if (qk !== 'update') return Reflect.get(qt, qk).bind(qt)
              return (v: never) => {
                const b = qt.update(v)
                const then = b.then.bind(b)
                b.then = ((ok: never, bad: never) => {
                  if (when === 'before') run()
                  return then((r) => {
                    if (when === 'after') run()
                    return r
                  }).then(ok, bad)
                }) as never
                return b
              }
            },
          })
        }
      },
    }) as ReturnType<typeof admin>
  }

  it('the approval got there first: refused, the line stays and is paid with the week', async () => {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    const [l] = rows(j.jobId)
    expect(await voidAdjustment(around('before', () => claim(l.payroll_period_id)), co.id, l.id)).toMatchObject({ ok: false, status: 409 })
    release(l.payroll_period_id)
    expect(lines(j.jobId)).toEqual([[-140, 'pending']])
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[-140, 'pending']])
  })

  it('the removal got there first: it is removed, says so, and stays removed (also for syncs during and after the approval)', async () => {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    const [l] = rows(j.jobId)
    expect(await voidAdjustment(around('after', () => claim(l.payroll_period_id)), co.id, l.id)).toEqual({ ok: true })
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[-140, 'void']])
    release(l.payroll_period_id)
    await pay(j.jobId, 1000)
    expect(lines(j.jobId)).toEqual([[-140, 'void']])
  })

  it('the week was approved and paid in between: refused, the paid line is untouched', async () => {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    const [l] = rows(j.jobId)
    const paid = () => exec(`set session_replication_role = replica; update payroll_adjustments set status = 'applied', applied_at = now() where id = '${l.id}'`)
    expect(await voidAdjustment(around('before', paid), co.id, l.id)).toMatchObject({ ok: false, status: 409 })
    expect(lines(j.jobId)).toEqual([[-140, 'applied']])
  })
})

describe('the SQL writer on its own', () => {
  it('five syncs at once with a new change after a removal: one line, every caller answered', async () => {
    exec(AFTER)
    const j = await fixed()
    await j.change('1', 20000, 18000)
    await remove(j.jobId)
    exec(`update production_jobs set commission_comp_base = 17000 where id = '${j.jobId}'`)
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => syncCommissionChangesForJob(admin(), co.id, j.jobId)))
    expect(all.reduce((t, r) => t + r.added, 0)).toBe(1)
    expect(lines(j.jobId)).toEqual([[-140, 'void'], [-70, 'pending']])
    expect(waiting(j.jobId)).toBeNull()
  })

  async function setup() {
    const j = await fixed()
    await j.change('1', 20000, 18000)
    const [l] = rows(j.jobId)
    await remove(j.jobId)
    const write = (line: object) =>
      admin().rpc('payroll_add_commission_changes', { p_org: co.id, p_job: j.jobId, p_period: l.payroll_period_id, p_source_period: null, p_actor: null, p_lines: [{ user_id: j.user, amount: -70, base_delta: -1000, reason: 'x', ...line }] })
    return { j, write }
  }

  it('old app (no expected_covered) on the new function: the same check as today, so its lines are still written', async () => {
    exec(AFTER)
    const { write } = await setup()
    expect((await write({ expected_prior: -2000 })).error?.code).toBe('PT409')
    expect((await write({ expected_prior: 0 })).error).toBeNull()
    expect((await write({ expected_prior: 0 })).error?.code).toBe('PT409') // one live line now
  })

  it('a line written AND removed since the app read: refused by the new function (the old one cannot see it)', async () => {
    exec(AFTER)
    const { write } = await setup()
    expect((await write({ expected_prior: 0, expected_covered: 0 })).error?.code).toBe('PT409')
    expect((await write({ expected_prior: -2000, expected_covered: -2000 })).error?.code).toBe('PT409') // removed since the read: figured from a live line
    expect((await write({ expected_prior: 0, expected_covered: -2000 })).error).toBeNull()
    exec(BEFORE)
    const old = await setup()
    expect((await old.write({ expected_prior: 0, expected_covered: 0 })).error).toBeNull()
  })

  it('server only, as before', () => {
    const file = readFileSync(join(DIR, readdirSync(DIR).find((f) => f.endsWith('_removed_commission_change_stays.sql'))!), 'utf8')
    exec(file) // the money build opens every function to every role; the file itself closes this one again
    const sig = 'public.payroll_add_commission_changes(uuid, uuid, uuid, uuid, uuid, jsonb)'
    const [r] = sql(`select has_function_privilege('anon', '${sig}', 'execute') a, has_function_privilege('authenticated', '${sig}', 'execute') u, has_function_privilege('service_role', '${sig}', 'execute') s, (select proconfig from pg_proc where oid = '${sig}'::regprocedure) c`)
    expect(r).toEqual({ a: false, u: false, s: true, c: ['search_path=public, pg_temp'] })
  })
})
