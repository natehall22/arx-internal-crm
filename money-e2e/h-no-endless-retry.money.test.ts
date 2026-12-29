/** @jest-environment node */
/** Two people save the same thing: the second is told at once, through the real API (it used to wait without end; migration 202612290530). */
import { randomUUID } from 'node:crypto'

import { admin, exec, makeCompany, must, sql, type Company } from './world'
import { createServicePlan, updateServicePlan } from '@/lib/service-plans-db'

let co: Company
let planId: string
beforeAll(async () => {
  co = await makeCompany('Two Editors Co', { features: { servicePlans: true } })
  exec(`insert into org_trades (org_id, slug, label) values ('${co.id}', 'lawn', 'Lawn') on conflict do nothing`)
  const customer = await must(admin().from('customers').insert({ org_id: co.id, name: 'Pat Homeowner' }).select('id').single(), 'customer')
  const property = await must(admin().from('properties').insert({ org_id: co.id, customer_id: customer.id, address_text: '1 Oak St' }).select('id').single(), 'property')
  const made = await createServicePlan(admin(), co.id, co.ownerId, customer.id, { name: 'Mowing', trade: 'lawn', property_id: property.id, start_date: '2027-03-01', price: 40, billing_basis: 'per_visit', seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }] })
  if (!made.ok) throw new Error(made.error)
  planId = made.plan.id
})
const version = () => sql<{ v: string }>(`select to_json(updated_at)#>>'{}' v from service_plans where id = '${planId}'`)[0].v

it('two people editing one service plan: the first saves, the second is told, and nothing of theirs is written', async () => {
  const opened = version()
  expect(await updateServicePlan(admin(), co.id, co.ownerId, planId, { price: 50, expectedUpdatedAt: opened }, null)).toMatchObject({ ok: true })
  const second = await updateServicePlan(admin(), co.id, co.ownerId, planId, { price: 60, expectedUpdatedAt: opened }, null)
  expect(second).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('changed this plan') })
  expect(sql(`select price::float8 price from service_plans where id = '${planId}'`)[0].price).toBe(50)
  // Opened again: saves.
  expect(await updateServicePlan(admin(), co.id, co.ownerId, planId, { price: 60, expectedUpdatedAt: version() }, null)).toMatchObject({ ok: true })
}, 15000)

it('both at the same moment: one saves, one is told', async () => {
  const opened = version()
  const both = await Promise.all([70, 80].map((price) => updateServicePlan(admin(), co.id, co.ownerId, planId, { price, expectedUpdatedAt: opened }, null)))
  expect(both.map((r) => r.ok).sort()).toEqual([false, true])
  expect(both.find((r) => !r.ok)).toMatchObject({ status: 409 })
}, 15000)

it('recurring commission figured from old lines: answered at once', async () => {
  const period = randomUUID()
  exec(`insert into payroll_periods (id, org_id, period_label, cutoff_at, lock_at, scheduled_pay_date, status) values ('${period}', '${co.id}', 'wk', '2027-03-08', '2027-03-09', '2027-03-12', 'open')`)
  const { error } = await admin().rpc('payroll_add_recurring_commission', { p_org: co.id, p_period: period, p_actor: null, p_lines: [{ user_id: co.ownerId, plan_id: planId, source_key: 'rc:x', amount: 5, reason: 'x', expected_prior: 99, rule: {} }] })
  expect(error?.code).toBe('PT409')
}, 15000)
