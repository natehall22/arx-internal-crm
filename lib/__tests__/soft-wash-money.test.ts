/** @jest-environment node */
/**
 * Door soft wash money: Done → the sub's 50% (once) + the draft invoice + the pay-link email through the existing sender, a double
 * tap never sends twice, no email = office note, switch off = nothing; the owner's "sub owed" list and its one Mark paid writer.
 */
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/org-features-server', () => ({ getOrgFeatureState: async () => ({ features: {}, profileId: 'roofing' }), isOrgFeatureOn: async () => true }))
let swOn = true
jest.mock('@/lib/org-features', () => {
  const actual = jest.requireActual('@/lib/org-features')
  return { ...actual, loadOrgFeatures: async (...a: unknown[]) => ({ ...(await actual.loadOrgFeatures(...a)), softWash: swOn }) }
})
const sent: Array<{ invoiceId: string; to: string }> = []
const live: { tables: Record<string, Array<Record<string, unknown>>> | null } = { tables: null }
jest.mock('@/lib/online-payments/autopay', () => ({
  sendCustomerInvoiceOnline: async (_admin: unknown, _org: string, invoice: { id: string }, to: string) => {
    sent.push({ invoiceId: invoice.id, to })
    const row = live.tables?.job_invoices.find((i) => i.id === invoice.id) // the real sender issues the draft
    if (row) row.status = 'sent'
    return { ok: true, invoice: { ...invoice, status: 'sent' } }
  },
}))
const audits: unknown[] = []
jest.mock('@/lib/ai-connector/audit', () => ({ writeAudit: async (_a: unknown, e: unknown) => void audits.push(e) }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { applyVisitAction } from '@/lib/service-plans-db'
import { loadSoftWashSubOwed, markSoftWashSubPaid, onSoftWashVisitDone } from '@/lib/soft-wash-money'
import { softWashShareCents } from '@/lib/soft-wash'

const ORG = 'org-a'
const OTHER = 'org-b'
const NOW = new Date('2026-12-19T15:00:00Z')
const relations = {
  job_invoice_items: { job_invoices: { table: 'job_invoices', fk: 'invoice_id' } },
  job_invoices: { job_invoice_items: { table: 'job_invoice_items', fk: 'invoice_id', many: true } },
}
const wo = (id: string, plan: string) => ({
  id, org_id: ORG, work_order_type: 'service_visit', visit_step: 'service', status: 'scheduled', service_plan_id: plan, customer_id: 'c1', property_id: 'p1',
  scheduled_date: '2026-12-19', service_planned_date: '2026-12-19', assigned_sub_id: 'sub1', completed_at: null, updated_at: '2026-12-01T00:00:00Z',
})

const SW_SUB = '22222222-2222-4222-8222-222222222222'
function seed(o: { email?: string | null; price?: number; key?: string; autoDraft?: boolean; noSub?: boolean } = {}) {
  const db = createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Wash Co', settings: { features: { servicePlans: true }, ...(o.noSub ? {} : { softWash: { subId: SW_SUB } }), ...(o.autoDraft ? { serviceBilling: { autoDraftOnDone: true } } : {}) }, timezone: 'America/New_York' }],
      customers: [{ id: 'c1', org_id: ORG, name: 'Pat', email: o.email === undefined ? 'pat@example.com' : o.email, tax_exempt: false }],
      properties: [{ id: 'p1', org_id: ORG, customer_id: 'c1', address_text: '1 Oak St' }],
      sub_contractors: [{ id: 'sub1', org_id: ORG, name: 'Wash Sub' }],
      service_plans: [
        { id: 'sw', org_id: ORG, customer_id: 'c1', property_id: 'p1', name: 'Soft wash', billing_basis: 'per_visit', price: o.price ?? 300, taxable: false, quote_approval_id: 'qa1', one_off: true },
        { id: 'mow', org_id: ORG, customer_id: 'c1', property_id: 'p1', name: 'Mowing', billing_basis: 'per_visit', price: 45, taxable: false, quote_approval_id: 'qa2' },
      ],
      quote_approvals: [{ id: 'qa1', org_id: ORG, proposal_id: 'pr1' }, { id: 'qa2', org_id: ORG, proposal_id: 'pr2' }],
      proposals: [{ id: 'pr1', org_id: ORG, estimate_source_key: o.key ?? 'softwash:abcdefgh' }, { id: 'pr2', org_id: ORG, estimate_source_key: null }],
      work_orders: [wo('v1', 'sw'), wo('m1', 'mow')],
      service_visit_charges: [
        { work_order_id: 'v1', org_id: ORG, price: o.price ?? 300, taxable: false, sub_cost_cents: null, sub_paid_at: null, sub_paid_by: null },
        { work_order_id: 'm1', org_id: ORG, price: 45, taxable: false, sub_cost_cents: null, sub_paid_at: null, sub_paid_by: null },
      ],
      job_invoices: [],
      job_invoice_items: [],
      invoice_payments: [],
      payment_links: [],
      online_payments: [],
      activities: [],
    },
    {
      relations,
      rpc: {
        create_service_invoice: (args, t) => {
          const lines = args.p_lines as Array<Record<string, unknown>>
          const held = lines.some((l) => t.job_invoice_items.some((it) => it.work_order_id === l.work_order_id && t.job_invoices.some((i) => i.id === it.invoice_id && i.status !== 'void')))
          if (held) return { invoice_id: null, skipped: [{}] }
          const id = `00000000-0000-4000-8000-${String(t.job_invoices.length + 1).padStart(12, '0')}`
          const totals = args.p_totals as Record<string, unknown>
          t.job_invoices.push({ id, org_id: args.p_org, customer_id: args.p_customer, job_id: null, status: 'draft', invoice_kind: 'service', total_cents: totals.total_cents })
          lines.forEach((l, i) => t.job_invoice_items.push({ id: `${id}-${i}`, invoice_id: id, ...l }))
          return { invoice_id: id, skipped: [] }
        },
      },
    }
  )
  live.tables = db.tables
  return db
}
const done = (d: ReturnType<typeof seed>, id: string) => applyVisitAction(d.client, ORG, id, { action: 'done' }, { userId: null, subId: 'sub1' }, { now: NOW, onlySubId: 'sub1' })

beforeEach(() => {
  swOn = true
  sent.length = 0
  audits.length = 0
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('split', () => {
  it('sub 50 / rep 25 of the price, whole cents', () => {
    expect(softWashShareCents(30_000, 'sub')).toBe(15_000)
    expect(softWashShareCents(30_000, 'rep')).toBe(7_500)
    expect(softWashShareCents(45_001, 'sub')).toBe(22_501)
    expect(softWashShareCents(0, 'sub')).toBe(0)
  })
})

describe('sub taps Done', () => {
  it('sub owed 50% + a draft (owner auto-draft setting OFF) + ONE pay-link email to the customer', async () => {
    const d = seed()
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
    expect(d.tables.job_invoices).toHaveLength(1)
    expect(d.tables.job_invoice_items[0]).toMatchObject({ work_order_id: 'v1' })
    expect(sent).toEqual([{ invoiceId: d.tables.job_invoices[0].id, to: 'pat@example.com' }])
  })

  it('double Done = one email (the second tap is refused; a direct retry finds the claim taken)', async () => {
    const d = seed()
    await done(d, 'v1')
    expect((await done(d, 'v1')).ok).toBe(false)
    expect(await onSoftWashVisitDone(d.client, ORG, 'v1', null, NOW)).toEqual({ done: false, reason: 'already' })
    expect(sent).toHaveLength(1)
    expect(d.tables.job_invoices).toHaveLength(1)
  })

  it('no sub picked, office assigned an OUTSIDE sub by hand: 50% owed, on the sub owed list', async () => {
    const d = seed({ noSub: true })
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
    expect(sent).toHaveLength(1)
    expect(await loadSoftWashSubOwed(d.client, ORG)).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', owedCents: 15_000, subName: 'Wash Sub' })] })
  })

  it('no sub picked, done by one of our own clocking crews: billed and emailed once, nothing owed', async () => {
    const d = seed({ noSub: true })
    d.tables.sub_contractors[0].tracks_time = true
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(0)
    expect(sent).toHaveLength(1)
    expect(await loadSoftWashSubOwed(d.client, ORG)).toEqual({ rows: [] })
  })

  it('a sub picked in the setup: 50% even when the visit is on one of our own crews (unchanged)', async () => {
    const d = seed()
    d.tables.sub_contractors[0].tracks_time = true
    await done(d, 'v1')
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
  })

  it('no soft wash sub picked, visit left UNASSIGNED (office Done): billed and emailed once as usual, but nothing is owed to a sub', async () => {
    const d = seed({ noSub: true })
    d.tables.work_orders.find((w) => w.id === 'v1')!.assigned_sub_id = null
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'done' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(0)
    expect(sent).toHaveLength(1)
    expect(await onSoftWashVisitDone(d.client, ORG, 'v1', null, NOW)).toEqual({ done: false, reason: 'already' })
    expect(sent).toHaveLength(1)
    expect(await loadSoftWashSubOwed(d.client, ORG)).toEqual({ rows: [] })
    expect(await markSoftWashSubPaid(d.client, ORG, 'v1', 'u-owner', NOW)).toMatchObject({ ok: false, status: 409 })
  })

  it('custom price: sub owed is 50% of it', async () => {
    const d = seed({ price: 450 })
    await done(d, 'v1')
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(22_500)
  })

  it('no customer email: nothing sent, the invoice stays a draft, an office note without any amount', async () => {
    const d = seed({ email: null })
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(sent).toHaveLength(0)
    expect(d.tables.job_invoices[0].status).toBe('draft')
    expect(d.tables.activities).toHaveLength(1)
    expect(String(d.tables.activities[0].body)).toMatch(/No customer email/)
    expect(String(d.tables.activities[0].body)).not.toMatch(/\$/)
  })

  it('switch off: nothing happens', async () => {
    swOn = false
    const d = seed()
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBeNull()
    expect(d.tables.job_invoices).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('an ordinary plan visit is untouched', async () => {
    const d = seed()
    await done(d, 'm1')
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'm1')!.sub_cost_cents).toBeNull()
    expect(sent).toHaveLength(0)
  })

  it('invoice writer throws: an office note (no amount), nothing sent, the completion and the sub share stand', async () => {
    const d = seed()
    const client = d.client as unknown as { rpc: (...a: unknown[]) => unknown }
    client.rpc = async () => { throw new Error('db down') }
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(sent).toHaveLength(0)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
    expect(d.tables.activities).toHaveLength(1)
    expect(String(d.tables.activities[0].body)).toMatch(/invoice could not be made/)
    expect(String(d.tables.activities[0].body)).not.toMatch(/\$/)
  })

  it('done → reopen (draft voided) → done again: billed and emailed once more; with a live invoice, never twice', async () => {
    const d = seed({ email: null }) // first Done: no email, the draft stays a draft
    await done(d, 'v1')
    expect(d.tables.job_invoices).toHaveLength(1)
    // The reopen voids the unsent draft; the customer's email is added meanwhile.
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'reopen' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    expect(d.tables.job_invoices[0].status).toBe('void')
    d.tables.customers[0].email = 'pat@example.com'
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.job_invoices.filter((i) => i.status !== 'void')).toHaveLength(1)
    expect(sent).toHaveLength(1)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
    // A retry with that live invoice still on the visit does nothing.
    expect(await onSoftWashVisitDone(d.client, ORG, 'v1', null, NOW)).toEqual({ done: false, reason: 'already' })
    expect(sent).toHaveLength(1)
  })

  it('owner auto-draft ON: done → reopen → done again sends exactly one email (the auto draft made first is still sent)', async () => {
    const d = seed({ email: null, autoDraft: true })
    await done(d, 'v1')
    expect(sent).toHaveLength(0)
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'reopen' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    d.tables.customers[0].email = 'pat@example.com'
    expect((await done(d, 'v1')).ok).toBe(true)
    const liveInv = d.tables.job_invoices.filter((x) => x.status !== 'void')
    expect(liveInv).toHaveLength(1)
    expect(sent).toEqual([{ invoiceId: liveInv[0].id, to: 'pat@example.com' }])
    expect(await onSoftWashVisitDone(d.client, ORG, 'v1', null, NOW)).toEqual({ done: false, reason: 'already' })
    expect(sent).toHaveLength(1)
  })

  it('migration not applied (no sub_cost_cents column): no automatic email, completion stands', async () => {
    const d = seed()
    const client = d.client as unknown as { from: (t: string) => Record<string, unknown> }
    const realFrom = client.from.bind(client)
    client.from = (t: string) => {
      if (t !== 'service_visit_charges') return realFrom(t)
      const b = realFrom(t) as Record<string, (...a: unknown[]) => unknown>
      return { ...b, select: (cols: string) => (String(cols).includes('sub_cost_cents') ? { eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: '42703', message: 'column sub_cost_cents does not exist' } }) }) } : b.select(cols)) }
    }
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(sent).toHaveLength(0)
  })
})

describe('sub owed list + Mark paid (one writer)', () => {
  it('lists the done wash, marks it paid once with an audit row; another company cannot', async () => {
    const d = seed()
    await done(d, 'v1')
    const list = await loadSoftWashSubOwed(d.client, ORG)
    expect(list).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', owedCents: 15_000, subName: 'Wash Sub', customerName: 'Pat', customerPaid: false, paidAt: null })] })
    expect(await markSoftWashSubPaid(d.client, OTHER, 'v1', 'u-owner', NOW)).toMatchObject({ ok: false, status: 409 })
    expect(await markSoftWashSubPaid(d.client, ORG, 'v1', 'u-owner', NOW)).toEqual({ ok: true })
    expect(await markSoftWashSubPaid(d.client, ORG, 'v1', 'u-owner', NOW)).toMatchObject({ ok: false, status: 409 })
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')).toMatchObject({ sub_paid_by: 'u-owner', sub_paid_at: NOW.toISOString() })
    expect(audits).toHaveLength(1)
  })
})
