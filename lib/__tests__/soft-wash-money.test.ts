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

import { readFileSync } from 'fs'
import { join } from 'path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { PICK_CREW_FOR_DONE, applyVisitAction, loadVisits } from '@/lib/service-plans-db'
import { loadSoftWashSubOwed, markSoftWashSubPaid, onSoftWashVisitDone, setSoftWashShare } from '@/lib/soft-wash-money'
import { softWashShareCents, subOwedTotals } from '@/lib/soft-wash'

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
      sub_contractors: [{ id: 'sub1', org_id: ORG, company_name: 'Wash Sub' }],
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

  it('pay follows the calendar: a sub picked in the setup is NOT owed a wash done by our own crew', async () => {
    const d = seed()
    d.tables.sub_contractors[0].tracks_time = true
    await done(d, 'v1')
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(0)
  })

  it('pay follows the calendar: a sub picked in the setup, wash scheduled to ANOTHER outside sub -> that sub is owed', async () => {
    const d = seed()
    d.tables.sub_contractors.push({ id: 'sub2', org_id: ORG, company_name: 'Other Sub' })
    d.tables.work_orders.find((w) => w.id === 'v1')!.assigned_sub_id = 'sub2'
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'done' }, { userId: null, subId: 'sub2' }, { now: NOW, onlySubId: 'sub2' })).ok).toBe(true)
    expect(await loadSoftWashSubOwed(d.client, ORG)).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', owedCents: 15_000, subId: 'sub2', subName: 'Other Sub' })] })
  })

  it('office Done on an UNASSIGNED soft wash: refused until who did it is picked; then assigned + done in one save, share on that crew', async () => {
    const d = seed({ noSub: true })
    d.tables.work_orders.find((w) => w.id === 'v1')!.assigned_sub_id = null
    const office = (a: Record<string, unknown>) => applyVisitAction(d.client, ORG, 'v1', { action: 'done', ...a } as never, { userId: 'u1', subId: null }, { now: NOW })
    expect(await office({})).toMatchObject({ ok: false, status: 409, error: PICK_CREW_FOR_DONE })
    expect(d.tables.work_orders.find((w) => w.id === 'v1')!.status).toBe('scheduled')
    expect(sent).toHaveLength(0)
    expect(await office({ subId: 'nope' })).toMatchObject({ ok: false, status: 400 })
    expect((await office({ subId: 'sub1' })).ok).toBe(true)
    expect(d.tables.work_orders.find((w) => w.id === 'v1')).toMatchObject({ status: 'completed', assigned_sub_id: 'sub1' })
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
    expect(sent).toHaveLength(1)
  })

  it('an unassigned ORDINARY visit may still be done by the office with no crew (only soft wash asks)', async () => {
    const d = seed()
    d.tables.work_orders.find((w) => w.id === 'm1')!.assigned_sub_id = null
    expect((await applyVisitAction(d.client, ORG, 'm1', { action: 'done' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
  })

  it('done on our own crew -> reopen -> moved to an outside sub -> done: the share follows the crew (0 -> 50%)', async () => {
    const d = seed({ email: null })
    d.tables.sub_contractors[0].tracks_time = true
    await done(d, 'v1')
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(0)
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'reopen' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    d.tables.sub_contractors.push({ id: 'sub2', org_id: ORG, company_name: 'Other Sub' })
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'assign', subId: 'sub2' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'done' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
  })

  it('crew unreadable: the share is left blank (logged) but the customer is still billed and emailed once', async () => {
    const d = seed()
    const client = d.client as unknown as { from: (t: string) => unknown }
    const realFrom = client.from.bind(client)
    const broken = { maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }
    client.from = (t: string) => (t === 'sub_contractors' ? { select: () => ({ eq: () => ({ ...broken, eq: () => broken }) }) } : realFrom(t))
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBeNull()
    expect(sent).toHaveLength(1)
    expect(await onSoftWashVisitDone(d.client, ORG, 'v1', null, NOW)).toEqual({ done: false, reason: 'already' })
    expect(sent).toHaveLength(1)
  })

  it('reassigning a wash moves it between crew-day lists (the only calendar a sub sees: it reads the crew live)', async () => {
    const d = seed()
    d.tables.sub_contractors.push({ id: 'sub2', org_id: ORG, company_name: 'Other Sub' })
    const listOf = async (subId: string) => (await loadVisits(d.client, ORG, { from: '2026-12-19', to: '2026-12-19', subId, accessNotes: true })).map((v) => v.id)
    expect(await listOf('sub1')).toContain('v1')
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'assign', subId: 'sub2' }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    expect(await listOf('sub1')).not.toContain('v1')
    expect(await listOf('sub2')).toContain('v1')
    // The old crew's link can no longer act on it either.
    expect(await done(d, 'v1')).toMatchObject({ ok: false, status: 404 })
  })

  it('moving a wash takes it off the old day; taking the crew off takes it off the sub\u2019s list', async () => {
    const d = seed()
    d.tables.service_plans.find((p) => p.id === 'sw')!.status = 'active'
    const listOf = async (day: string) => (await loadVisits(d.client, ORG, { from: day, to: day, subId: 'sub1', accessNotes: true })).map((v) => v.id)
    const moved = await applyVisitAction(d.client, ORG, 'v1', { action: 'move', date: '2026-12-21' }, { userId: 'u1', subId: null }, { now: NOW })
    expect(moved).toEqual({ ok: true })
    expect(await listOf('2026-12-19')).not.toContain('v1')
    expect(await listOf('2026-12-21')).toContain('v1')
    expect((await applyVisitAction(d.client, ORG, 'v1', { action: 'assign', subId: null }, { userId: 'u1', subId: null }, { now: NOW })).ok).toBe(true)
    expect(await listOf('2026-12-21')).not.toContain('v1')
  })

  it('service visits put nothing on Google / Outlook: no calendar sync in the visit writer (so there is no stale event to remove)', () => {
    const src = readFileSync(join(process.cwd(), 'lib/service-plans-db.ts'), 'utf8')
    expect(src).not.toMatch(/google-calendar|install-calendar|job-trade-calendar|appointment-calendar-sync|outlook/i)
  })

  it('sub owed totals: per sub, unpaid only, biggest first', () => {
    expect(subOwedTotals([
      { subId: 'a', subName: 'A', owedCents: 15_000, paidAt: null },
      { subId: 'b', subName: 'B', owedCents: 22_500, paidAt: null },
      { subId: 'a', subName: 'A', owedCents: 15_000, paidAt: null },
      { subId: 'a', subName: 'A', owedCents: 15_000, paidAt: '2026-12-01T00:00:00Z' },
      { subId: 'c', subName: 'C', owedCents: 0, paidAt: null },
    ])).toEqual([{ subId: 'a', subName: 'A', owedCents: 30_000, washes: 2 }, { subId: 'b', subName: 'B', owedCents: 22_500, washes: 1 }])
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

describe('sub owed: small fixes (2026-12-21)', () => {
  const breakCrewReads = (d: ReturnType<typeof seed>) => {
    const client = d.client as unknown as { from: (t: string) => unknown }
    const realFrom = client.from.bind(client)
    const broken = { maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }
    client.from = (t: string) => (t === 'sub_contractors' ? { select: () => ({ eq: () => ({ ...broken, eq: () => broken }) }) } : realFrom(t))
    return () => void (client.from = realFrom)
  }

  it('a NULL share is listed as "needs a share decision"; an owner sets who did it once (audited); not on an open wash', async () => {
    const d = seed()
    const heal = breakCrewReads(d)
    expect((await done(d, 'v1')).ok).toBe(true)
    heal()
    const list = await loadSoftWashSubOwed(d.client, ORG, NOW)
    expect(list).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', needsShare: true, owedCents: 0 })] })
    audits.length = 0
    expect(await setSoftWashShare(d.client, ORG, 'v1', 'nope', 'u-owner')).toMatchObject({ ok: false, status: 400 })
    expect(await setSoftWashShare(d.client, OTHER, 'v1', 'sub1', 'u-owner')).toMatchObject({ ok: false, status: 404 })
    expect(await setSoftWashShare(d.client, ORG, 'v1', 'sub1', 'u-owner')).toEqual({ ok: true, owedCents: 15_000 })
    expect(await setSoftWashShare(d.client, ORG, 'v1', null, 'u-owner')).toMatchObject({ ok: false, status: 409 })
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')).toMatchObject({ sub_cost_cents: 15_000, sub_owed_to_id: 'sub1' })
    expect(audits).toEqual([expect.objectContaining({ tool: 'soft_wash.set_share', recordIds: ['v1'] })])
    expect(await loadSoftWashSubOwed(d.client, ORG, NOW)).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', owedCents: 15_000, subName: 'Wash Sub' })] })
    expect(sent).toHaveLength(1) // setting the share never bills or emails again
    // Not done (scheduled) → refused.
    d.tables.work_orders.find((w) => w.id === 'm1')!.status = 'scheduled'
    expect(await setSoftWashShare(d.client, ORG, 'm1', null, 'u-owner')).toMatchObject({ ok: false })
  })

  it('flagged at Done: the crew-unreadable Done stamps sub_share_unknown_at (after billing); older than 365 days is not listed', async () => {
    const d = seed()
    const heal = breakCrewReads(d)
    await done(d, 'v1')
    heal()
    const c = d.tables.service_visit_charges.find((x) => x.work_order_id === 'v1')!
    expect(c.sub_share_unknown_at).toBe(NOW.toISOString())
    c.sub_share_unknown_at = new Date(NOW.getTime() - 366 * 86_400_000).toISOString()
    expect(await loadSoftWashSubOwed(d.client, ORG, NOW)).toEqual({ rows: [] })
  })

  it('a wash done while the softWash switch was OFF is never listed for a decision', async () => {
    const d = seed()
    swOn = false
    await done(d, 'v1')
    swOn = true
    expect(d.tables.service_visit_charges.find((x) => x.work_order_id === 'v1')!.sub_cost_cents).toBeNull()
    expect(await loadSoftWashSubOwed(d.client, ORG, NOW)).toEqual({ rows: [] })
  })

  it('owner pick wins the claim over a re-Done (no invoice sent yet): the pick bills once, the Done finds it taken, one email', async () => {
    const d = seed()
    // A re-Done after a reopen voided the draft: done again, share still NULL (flagged earlier), no live invoice.
    const w = d.tables.work_orders.find((x) => x.id === 'v1')!
    Object.assign(w, { status: 'completed', completed_at: NOW.toISOString(), completed_by: 'u1' })
    d.tables.service_visit_charges.find((x) => x.work_order_id === 'v1')!.sub_share_unknown_at = NOW.toISOString()
    expect(await setSoftWashShare(d.client, ORG, 'v1', 'sub1', 'u-owner')).toEqual({ ok: true, owedCents: 15_000 })
    expect(sent).toHaveLength(1)
    expect(await onSoftWashVisitDone(d.client, ORG, 'v1', null, NOW)).toEqual({ done: false, reason: 'already' })
    expect(sent).toHaveLength(1)
  })

  it('"nobody is owed" writes 0 and drops it off the list', async () => {
    const d = seed()
    const heal = breakCrewReads(d)
    await done(d, 'v1')
    heal()
    expect(await setSoftWashShare(d.client, ORG, 'v1', null, 'u-owner')).toEqual({ ok: true, owedCents: 0 })
    expect(await loadSoftWashSubOwed(d.client, ORG, NOW)).toEqual({ rows: [] })
  })

  it('the row shows the crew the share was owed to at Done, not the visit’s crew now', async () => {
    const d = seed()
    d.tables.sub_contractors.push({ id: 'sub2', org_id: ORG, company_name: 'Other Sub' })
    await done(d, 'v1')
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_owed_to_id).toBe('sub1')
    d.tables.work_orders.find((w) => w.id === 'v1')!.assigned_sub_id = 'sub2'
    expect(await loadSoftWashSubOwed(d.client, ORG, NOW)).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', subId: 'sub1', subName: 'Wash Sub' })] })
  })

  it('before migration 202612210050 the claim still writes (retry without the column) and the list falls back to the visit’s crew', async () => {
    const d = seed()
    const client = d.client as unknown as { from: (t: string) => unknown }
    const realFrom = client.from.bind(client)
    const missing = { data: null, error: { code: '42703', message: 'column service_visit_charges.sub_owed_to_id does not exist' } }
    // Any chain on the new column answers "missing column" (filters chain; awaiting it resolves to the error).
    const fails = (): unknown => new Proxy({}, { get: (_t, k) => (k === 'then' ? (res: (v: unknown) => void) => res(missing) : () => fails()) })
    client.from = (t: string) => {
      const b = realFrom(t) as Record<string, (...a: unknown[]) => unknown>
      if (t !== 'service_visit_charges') return b
      return {
        ...b,
        update: (v: Record<string, unknown>) => ('sub_owed_to_id' in v ? fails() : b.update(v)),
        select: (cols: string) => (String(cols).includes('sub_owed_to_id') ? fails() : b.select(cols)),
      }
    }
    expect((await done(d, 'v1')).ok).toBe(true)
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_cost_cents).toBe(15_000)
    expect(sent).toHaveLength(1)
    expect(await loadSoftWashSubOwed(d.client, ORG, NOW)).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', subId: 'sub1', owedCents: 15_000 })] })
  })

  it('Mark paid refuses a wash that is no longer done (reopened), even with a share on it', async () => {
    const d = seed()
    await done(d, 'v1')
    d.tables.work_orders.find((w) => w.id === 'v1')!.status = 'scheduled'
    expect(await markSoftWashSubPaid(d.client, ORG, 'v1', 'u-owner', NOW)).toMatchObject({ ok: false, status: 409 })
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')!.sub_paid_at).toBeNull()
  })
})

describe('sub owed list + Mark paid (one writer)', () => {
  it('lists the done wash, marks it paid once with an audit row; another company cannot', async () => {
    const d = seed()
    await done(d, 'v1')
    const list = await loadSoftWashSubOwed(d.client, ORG)
    expect(list).toEqual({ rows: [expect.objectContaining({ visitId: 'v1', owedCents: 15_000, subName: 'Wash Sub', customerName: 'Pat', customerPaid: false, paidAt: null })] })
    expect(await markSoftWashSubPaid(d.client, OTHER, 'v1', 'u-owner', NOW)).toMatchObject({ ok: false, status: 404 })
    expect(await markSoftWashSubPaid(d.client, ORG, 'v1', 'u-owner', NOW)).toEqual({ ok: true })
    expect(await markSoftWashSubPaid(d.client, ORG, 'v1', 'u-owner', NOW)).toMatchObject({ ok: false, status: 409 })
    expect(d.tables.service_visit_charges.find((c) => c.work_order_id === 'v1')).toMatchObject({ sub_paid_by: 'u-owner', sub_paid_at: NOW.toISOString() })
    expect(audits).toHaveLength(1)
  })
})
