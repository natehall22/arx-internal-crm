/** @jest-environment node */
/**
 * Billing work on another lot's PO (lib/lot-po-billing*.ts) and "Bill leftover from PO" (invoiceLotWork with a pick): the writer's
 * checks (company, builder, draft only, database not updated), the picker's order, and the staff-only note never reaching the customer.
 */
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
jest.mock('@/lib/sales-tax-server', () => ({ computeCustomerSalesTax: async () => ({ taxableCents: 0, taxCents: 0, taxLines: [] }) }))
jest.mock('@/lib/integrations', () => ({ enqueuePaymentRecorded: async () => undefined, enqueueRecordEvent: async () => undefined }))
const recorded: unknown[][] = []
jest.mock('@/lib/job-changes', () => ({ recordJobChanges: (...a: unknown[]) => { recorded.push(a); return Promise.resolve() } }))

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { renderInvoiceEmail } from '@/lib/invoice-email'
import { lotBudgetOf } from '@/lib/lot-budget'
import { BILL_TO_LOT_NOT_READY, NOT_A_LOT, ONLY_DRAFT, OTHER_BUILDER, TARGET_NEEDS_PO, billToLotMatches, leftText, overBudgetNote, parseLeftoverNote, sortBillToLotOptions } from '@/lib/lot-po-billing'
import { billInvoiceToLot, carryBilledToLot, followJobPoOnDrafts, loadBillToLotOptions, loadCrossLotLinks } from '@/lib/lot-po-billing-db'
import { checkLeftoverPick, invoiceLotWork } from '@/lib/lot-work-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const X = 'org-b'
type Row = Record<string, unknown>

function world(over: { invStatus?: string; standalone?: boolean } = {}) {
  return createFakeDb({
    production_jobs: [
      { id: 'j190', org_id: O, customer_id: 'horton', property_id: 'p190', customer_po: 'PO-190', status: 'scheduled', cancelled_at: null, job_number: 'J-190', po_budget_cents: 10_000 },
      { id: 'j263', org_id: O, customer_id: 'horton', property_id: 'p263', customer_po: 'PO-263', status: 'complete', cancelled_at: null, job_number: 'J-263', po_budget_cents: 500_000 },
      { id: 'j264', org_id: O, customer_id: 'horton', property_id: 'p264', customer_po: null, status: 'complete', cancelled_at: null, job_number: 'J-264', po_budget_cents: null },
      { id: 'jother', org_id: O, customer_id: 'lennar', property_id: 'p9', customer_po: 'PO-L', status: 'complete', cancelled_at: null, job_number: 'J-9', po_budget_cents: null },
      { id: 'jhouse', org_id: O, customer_id: 'horton', property_id: 'phouse', customer_po: null, status: 'complete', cancelled_at: null, job_number: 'J-H', po_budget_cents: null },
      { id: 'jx', org_id: X, customer_id: 'horton', property_id: 'px', customer_po: 'PO-X', status: 'complete', cancelled_at: null, job_number: 'J-X', po_budget_cents: null },
    ],
    properties: [
      { id: 'p190', org_id: O, community: 'Oak Ridge', lot: '190', address_text: '190 Oak Ridge Dr' },
      { id: 'p263', org_id: O, community: 'Pine Hill', lot: '263', address_text: '263 Pine Hill Ln' },
      { id: 'p264', org_id: O, community: 'Pine Hill', lot: '264', address_text: '264 Pine Hill Ln' },
      { id: 'p9', org_id: O, community: 'Elm Park', lot: '9', address_text: '9 Elm' },
      { id: 'phouse', org_id: O, community: null, lot: null, address_text: '1 Main St' },
      { id: 'px', org_id: X, community: 'Oak Ridge', lot: '1', address_text: 'x' },
    ],
    customers: [{ id: 'horton', org_id: O, default_po: 'HORTON-DEFAULT' }],
    job_invoices: [
      over.standalone
        ? { id: 'inv1', org_id: O, job_id: null, customer_id: 'horton', property_id: 'p190', status: over.invStatus ?? 'draft', customer_po: 'HORTON-DEFAULT', billed_to_job_id: null, invoice_number: 'INV-1', total_cents: 6_000, tax_cents: 0 }
        : { id: 'inv1', org_id: O, job_id: 'j190', customer_id: null, property_id: null, status: over.invStatus ?? 'draft', customer_po: 'PO-190', billed_to_job_id: null, invoice_number: 'INV-1', total_cents: 6_000, tax_cents: 0 },
      { id: 'old', org_id: O, job_id: 'j263', customer_id: null, property_id: null, status: 'sent', customer_po: 'PO-263', billed_to_job_id: null, invoice_number: 'INV-0', total_cents: 497_000, tax_cents: 0 },
    ],
  })
}

/** The same client, but any read naming billed_to_job_id fails like Postgres before migration 202612190040. */
function withoutColumn(client: { from: (t: string) => unknown }) {
  const missing = { data: null, error: { code: '42703', message: 'column job_invoices.billed_to_job_id does not exist' } }
  const chain: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === 'then' ? (res: (v: unknown) => void) => res(missing) : () => chain) })
  return {
    ...client,
    from: (t: string) => {
      const real = client.from(t) as Record<string, (...a: unknown[]) => unknown>
      if (t !== 'job_invoices') return real
      return new Proxy(real, { get: (r, k) => (k === 'select' ? (cols: string, ...rest: unknown[]) => (String(cols).includes('billed_to_job_id') ? chain : r.select(cols, ...rest)) : k === 'update' ? (v: Row) => ('billed_to_job_id' in v ? chain : r.update(v)) : r[k as string]) })
    },
  }
}

beforeEach(() => recorded.splice(0))

describe('billInvoiceToLot — the one writer', () => {
  it('bills a draft on another lot of the same builder: sets the target and that lot’s PO, history on both lots', async () => {
    const db = world()
    const r = await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })
    expect(r).toEqual({ ok: true, changed: true })
    const inv = (db.tables.job_invoices as Row[]).find((i) => i.id === 'inv1')!
    expect(inv).toMatchObject({ billed_to_job_id: 'j263', customer_po: 'PO-263', job_id: 'j190' }) // the work stays on lot 190
    expect(recorded.map((a) => a[2])).toEqual(['j190', 'j263'])
    expect(JSON.stringify(recorded[1][5])).toContain('Lot 190')
  })

  it('a double tap writes nothing the second time; back to its own PO restores the job’s PO', async () => {
    const db = world()
    await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })).toEqual({ ok: true, changed: false })
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: null })).toEqual({ ok: true, changed: true })
    expect((db.tables.job_invoices as Row[])[0]).toMatchObject({ billed_to_job_id: null, customer_po: 'PO-190' })
  })

  it('refuses a lot of another company (not found), another builder, a job that is not on a lot', async () => {
    const db = world()
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'jx' })).toMatchObject({ ok: false, status: 404 })
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'jother' })).toEqual({ ok: false, status: 409, error: OTHER_BUILDER })
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'jhouse' })).toEqual({ ok: false, status: 409, error: NOT_A_LOT })
    // another company's invoice is not found either
    expect(await billInvoiceToLot(db.client as never, X, 'u1', { invoiceId: 'inv1', targetJobId: 'jx' })).toMatchObject({ ok: false, status: 404 })
    expect((db.tables.job_invoices as Row[])[0]).toMatchObject({ billed_to_job_id: null, customer_po: 'PO-190' })
    expect(recorded).toHaveLength(0)
  })

  it('an issued invoice never changes', async () => {
    for (const status of ['sent', 'paid', 'partially_paid', 'void']) {
      const db = world({ invStatus: status })
      expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })).toEqual({ ok: false, status: 409, error: ONLY_DRAFT })
      expect((db.tables.job_invoices as Row[])[0].billed_to_job_id).toBeNull()
    }
  })

  it('never refuses on budget: a lot already over still takes the invoice', async () => {
    const db = world()
    ;(db.tables.production_jobs as Row[]).find((j) => j.id === 'j263')!.po_budget_cents = 1
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })).toEqual({ ok: true, changed: true })
  })

  it('a stand-alone mowing-visit invoice: the builder is its customer; history goes to the lot at its property; back = the builder’s default PO', async () => {
    const db = world({ standalone: true })
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })).toEqual({ ok: true, changed: true })
    expect((db.tables.job_invoices as Row[])[0]).toMatchObject({ billed_to_job_id: 'j263', customer_po: 'PO-263' })
    expect(recorded.map((a) => a[2])).toEqual(['j190', 'j263'])
    await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: null })
    expect((db.tables.job_invoices as Row[])[0]).toMatchObject({ billed_to_job_id: null, customer_po: 'HORTON-DEFAULT' })
  })

  it('before the database update: the writer says so, the picker hides, the lot card shows nothing — nothing throws', async () => {
    const db = world()
    const c = withoutColumn(db.client as never)
    expect(await billInvoiceToLot(c as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })).toEqual({ ok: false, status: 409, error: BILL_TO_LOT_NOT_READY })
    expect(await loadBillToLotOptions(c as never, O, 'inv1')).toEqual({ available: false })
    expect(await loadCrossLotLinks(c as never, O, 'j190')).toEqual({ ready: false, out: [], in: [] })
  })
})

describe('the picker and the lot lines', () => {
  it('lists only this builder’s other live lots (any development), most Left first, unknown budgets after, with PO #', async () => {
    const db = world()
    const v = await loadBillToLotOptions(db.client as never, O, 'inv1')
    if (!v.available) throw new Error('expected available')
    expect(v.options.map((o) => o.jobId)).toEqual(['j263', 'j264']) // not its own lot, not Lennar's, not a house, not another company's
    expect(v.options[0]).toMatchObject({ po: 'PO-263', lotLabel: 'Lot 263 · Pine Hill' })
    expect(v.options[0].budget?.leftCents).toBe(3_000) // 5,000.00 − 4,970.00 issued
    expect(v.options[1].budget).toBeNull()
    expect(overBudgetNote(v.options[0].budget, v.invoicePreTaxCents)).toMatch(/more than the \$30.00 left/)
  })

  it('both lots say where the invoice is billed', async () => {
    const db = world()
    await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })
    expect((await loadCrossLotLinks(db.client as never, O, 'j190')).out).toEqual([expect.objectContaining({ invoiceNumber: 'INV-1', lotLabel: 'Lot 263 · Pine Hill', po: 'PO-263' })])
    expect((await loadCrossLotLinks(db.client as never, O, 'j263')).in).toEqual([expect.objectContaining({ invoiceNumber: 'INV-1', lotLabel: 'Lot 190 · Oak Ridge' })])
  })

  it('pure helpers: order, search, words', () => {
    const b = (left: number | null) => (left == null ? null : lotBudgetOf(10_000, 10_000 - left))
    const rows = [{ lotLabel: 'Lot 9', budget: b(null) }, { lotLabel: 'Lot 2', budget: b(-5) }, { lotLabel: 'Lot 10', budget: b(100) }, { lotLabel: 'Lot 3', budget: b(900) }]
    expect(sortBillToLotOptions(rows).map((r) => r.lotLabel)).toEqual(['Lot 3', 'Lot 10', 'Lot 9', 'Lot 2'])
    expect(billToLotMatches({ lotLabel: 'Lot 263 · Pine Hill', address: '263 Pine', po: 'PO-77', jobNumber: 'J-1' }, 'pine po-77')).toBe(true)
    expect(billToLotMatches({ lotLabel: 'Lot 263 · Pine Hill', address: '', po: null, jobNumber: null }, 'oak')).toBe(false)
    expect(leftText(null)).toBe('Budget not set')
    expect(leftText(lotBudgetOf(100, 150))).toBe('Over by $0.50')
  })
})

describe('Bill leftover from PO', () => {
  it('the note is required; quantities are read per picked line', () => {
    expect(checkLeftoverPick({ line_ids: ['l1'], internal_note: '' })).toMatchObject({ ok: false, status: 400 })
    expect(checkLeftoverPick({ line_ids: [], internal_note: 'covers lot 190' })).toMatchObject({ ok: false, status: 400 })
    expect(checkLeftoverPick({ line_ids: ['l1', 'l1'], qty: { l1: '1', zz: 3 }, internal_note: ' covers lot 190 ' })).toEqual({ ok: true, value: { lineIds: ['l1'], qty: { l1: 1 }, note: 'covers lot 190' } })
    expect(parseLeftoverNote('x'.repeat(501)).ok).toBe(false)
  })

  function lotWorld() {
    return createFakeDb(
      {
        production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-1' }],
        properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge', lot: '1' }],
        customers: [{ id: 'c1', org_id: O, lot_po_required: false }],
        job_invoices: [],
        job_invoice_items: [],
        invoice_payments: [],
        lot_work_lines: [
          { id: 'l1', org_id: O, job_id: 'j1', item_id: 'i1', description: 'Sod pallet', unit: 'pallet', qty: 7, unit_price_cents: 20_000, list_price_cents: 20_000, taxable: false, line_date: '2026-12-01', price_reason: null, added_by: null, invoice_id: null, removed_at: null, created_at: '1' },
          { id: 'l2', org_id: O, job_id: 'j1', item_id: 'i2', description: 'Mowing', unit: 'each', qty: 1, unit_price_cents: 5_000, list_price_cents: 5_000, taxable: false, line_date: '2026-12-02', price_reason: null, added_by: null, invoice_id: null, removed_at: null, created_at: '2' },
        ],
      },
      { idFactory: (() => { let n = 0; return () => `new-${++n}` })() }
    )
  }

  /** Like the database's org trigger: a new invoice row takes its job's company. */
  const withOrgTrigger = (client: { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }) => ({
    ...client,
    from: (t: string) => {
      const real = client.from(t)
      return t === 'job_invoices' ? new Proxy(real, { get: (r, k) => (k === 'insert' ? (v: Row) => r.insert({ org_id: O, ...v }) : r[k as string]) }) : real
    },
  })

  it('bills only the picked line at the builder’s quantity; the lot keeps what the field recorded; the note is staff-only', async () => {
    const db = lotWorld()
    const r = await invoiceLotWork(withOrgTrigger(db.client as never) as never, O, 'u1', 'j1', { lineIds: ['l1'], qty: { l1: 1 }, note: 'covers extra mowing on lot 190, approved by super' })
    expect(r.ok).toBe(true)
    const items = db.tables.job_invoice_items as Row[]
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ description: 'Sod pallet', qty: 1, lot_work_line_id: 'l1' })
    const lines = db.tables.lot_work_lines as Row[]
    expect(lines.find((l) => l.id === 'l1')).toMatchObject({ qty: 7 })
    expect(lines.find((l) => l.id === 'l2')!.invoice_id).toBeNull() // not picked: still to bill
    const inv = (db.tables.job_invoices as Row[])[0]
    expect(inv.internal_note).toBe('covers extra mowing on lot 190, approved by super')
    expect(inv.public_note ?? null).toBeNull()
    expect(String(items[0].description)).not.toContain('lot 190')
    expect(JSON.stringify(recorded.at(-1))).toContain('billed 1 of 7')
  })

  it('a line already billed, or a bad quantity, refuses and makes nothing', async () => {
    const db = lotWorld()
    ;(db.tables.lot_work_lines as Row[])[0].invoice_id = 'someone-else'
    expect(await invoiceLotWork(db.client as never, O, 'u1', 'j1', { lineIds: ['l1'], qty: {}, note: 'covers lot 190' })).toMatchObject({ ok: false, status: 409 })
    expect(await invoiceLotWork(db.client as never, O, 'u1', 'j1', { lineIds: ['l2'], qty: { l2: 1.5 }, note: 'covers lot 190' })).toMatchObject({ ok: false, status: 400 })
    expect(db.tables.job_invoices).toHaveLength(0)
  })
})

describe('the internal note never reaches the customer', () => {
  it('the invoice email does not carry it', () => {
    const doc = {
      invoice: { invoice_number: 'INV-9', issued_at: null, due_at: null, subtotal_cents: 100, total_cents: 100, public_note: 'Thanks', internal_note: 'SECRET covers lot 190', notes: null },
      company: { legalName: 'Acme', address: '', phone: '', email: '' },
      billTo: { name: 'Pat', address: '' },
      items: [],
      taxRows: [],
      appliedCents: 0,
      balanceCents: 100,
      isPaid: false,
    } as never
    const m = renderInvoiceEmail(doc)
    expect(m.html + m.text + m.subject).not.toContain('SECRET')
  })

  it('no customer surface reads internal_note (print / PDF page, portal, email, the shared document loader)', () => {
    const root = join(__dirname, '..', '..')
    for (const f of ['app/invoices/[invoiceId]/print/page.tsx', 'app/portal/invoices/[id]/page.tsx', 'lib/invoice-email.ts', 'lib/invoice-document.ts', 'lib/portal/data.ts']) {
      expect([f, readFileSync(join(root, f), 'utf8').includes('internal_note')]).toEqual([f, false])
    }
  })
})

describe('review round (M1–M5, Low)', () => {
  it('M1: a builder that requires a PO: a target lot with none is refused and shown blocked; the PO written is normalized', async () => {
    const db = world()
    ;(db.tables.customers as Row[])[0].lot_po_required = true
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j264' })).toEqual({ ok: false, status: 409, error: TARGET_NEEDS_PO })
    const v = await loadBillToLotOptions(db.client as never, O, 'inv1')
    expect(v).toMatchObject({ available: true, poRequired: true })
    ;(db.tables.production_jobs as Row[]).find((j) => j.id === 'j263')!.customer_po = '  PO   263  '
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' })).toEqual({ ok: true, changed: true })
    expect((db.tables.job_invoices as Row[])[0].customer_po).toBe('PO 263')
  })

  it('M2: a job PO edit moves its own plain drafts and drafts billed on it, never its drafts billed on another lot or issued ones', async () => {
    const db = world()
    const inv = db.tables.job_invoices as Row[]
    inv.push(
      { id: 'ownPlain', org_id: O, job_id: 'j190', status: 'draft', customer_po: 'PO-190', billed_to_job_id: null },
      { id: 'ownSent', org_id: O, job_id: 'j190', status: 'sent', customer_po: 'PO-190', billed_to_job_id: null },
      { id: 'billedHere', org_id: O, job_id: 'j264', status: 'draft', customer_po: 'PO-190', billed_to_job_id: 'j190' },
      { id: 'typed', org_id: O, job_id: 'j264', status: 'draft', customer_po: 'TYPED', billed_to_job_id: 'j190' }
    )
    await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j263' }) // inv1: lot 190's work on 263's PO
    await followJobPoOnDrafts(db.client as never, O, ['j190'], 'PO-190', 'PO-190B')
    const po = (id: string) => inv.find((i) => i.id === id)!.customer_po
    expect([po('ownPlain'), po('ownSent'), po('billedHere'), po('typed'), po('inv1')]).toEqual(['PO-190B', 'PO-190', 'PO-190B', 'TYPED', 'PO-263'])
  })

  it('M2: before the migration the follow is the old single update', async () => {
    const db = world()
    ;(db.tables.job_invoices as Row[]).push({ id: 'ownPlain', org_id: O, job_id: 'j190', status: 'draft', customer_po: null })
    const c = db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }
    const missing = { data: null, error: { code: '42703', message: 'column job_invoices.billed_to_job_id does not exist' } }
    // Any update chain that filters on billed_to_job_id fails like Postgres before the migration; others run for real.
    const wrap = (q: Record<string, unknown>, bad: boolean): unknown =>
      new Proxy(q, {
        get: (x, k) => {
          if (k === 'then') return bad ? (res: (v: unknown) => void) => res(missing) : (x.then as (...a: unknown[]) => unknown).bind(x)
          const f = x[k as string]
          if (typeof f !== 'function') return f
          return (...a: unknown[]) => wrap((f as (...b: unknown[]) => Record<string, unknown>).apply(x, a), bad || a[0] === 'billed_to_job_id')
        },
      })
    const wrapped = { ...c, from: (t: string) => { const real = c.from(t); return t === 'job_invoices' ? new Proxy(real, { get: (r, k) => (k === 'update' ? (v: Row) => wrap(r.update(v) as never, false) : r[k as string]) }) : real } }
    await followJobPoOnDrafts(wrapped as never, O, ['j190'], null, 'NEW')
    expect((db.tables.job_invoices as Row[]).find((i) => i.id === 'ownPlain')!.customer_po).toBe('NEW')
  })

  it('M3: the lot PO history lines are money-access only', () => {
    const { toHistoryEntries } = jest.requireActual('@/lib/job-changes') as typeof import('@/lib/job-changes')
    const rows = [{ id: 'h1', source: 'billing' as const, changed_at: '2026-12-19T15:00:00Z', changed_by: null, note: null, changes: [
      { field: 'billed_on_lot_po', label: 'INV-1 billed on', old: 'this lot’s PO', new: 'Lot 263’s PO' },
      { field: 'covers_lot_work', label: 'INV-1 covers work on', old: null, new: 'Lot 190' },
      { field: 'leftover_billed', label: 'Leftover', old: null, new: 'covers lot 190' },
    ] }]
    expect(toHistoryEntries(rows, new Map(), false, 'UTC')).toEqual([])
    const shown = toHistoryEntries(rows, new Map(), true, 'UTC')[0].lines
    expect(shown).toHaveLength(3)
    expect(shown.join(' ')).not.toContain('$')
  })

  it('M4: the billed quantity may be lower than recorded, never higher', async () => {
    const db = createFakeDb({
      production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-1' }],
      properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge', lot: '1' }],
      customers: [{ id: 'c1', org_id: O }],
      job_invoices: [], job_invoice_items: [], invoice_payments: [],
      lot_work_lines: [{ id: 'l1', org_id: O, job_id: 'j1', item_id: 'i1', description: 'Sod pallet', unit: 'pallet', qty: 7, unit_price_cents: 100, list_price_cents: 100, taxable: false, line_date: '2026-12-01', price_reason: null, added_by: null, invoice_id: null, removed_at: null, created_at: '1' }],
    })
    const r = await invoiceLotWork(db.client as never, O, 'u1', 'j1', { lineIds: ['l1'], qty: { l1: 8 }, note: 'covers lot 190' })
    expect(r).toMatchObject({ ok: false, status: 400 })
    expect((r as { error: string }).error).toMatch(/at most 7/)
    expect(db.tables.job_invoices).toHaveLength(0)
  })

  it('M5: a copy keeps the lot PO and its budget link together, or goes back to its own PO and says why', async () => {
    const db = world()
    const inv = db.tables.job_invoices as Row[]
    inv.push({ id: 'copy', org_id: O, job_id: 'j190', status: 'draft', customer_po: 'PO-190', billed_to_job_id: null })
    expect(await carryBilledToLot(db.client as never, O, { job_id: 'j190', billed_to_job_id: 'j263' }, 'copy')).toEqual({ notice: null })
    expect(inv.find((i) => i.id === 'copy')).toMatchObject({ billed_to_job_id: 'j263', customer_po: 'PO-263' })

    inv.push({ id: 'copy2', org_id: O, job_id: 'j190', status: 'draft', customer_po: 'PO-263', billed_to_job_id: null })
    ;(db.tables.production_jobs as Row[]).find((j) => j.id === 'j263')!.cancelled_at = '2026-12-18T00:00:00Z'
    const r = await carryBilledToLot(db.client as never, O, { job_id: 'j190', billed_to_job_id: 'j263' }, 'copy2')
    expect(r.notice).toMatch(/own PO.*cancelled/)
    expect(inv.find((i) => i.id === 'copy2')).toMatchObject({ billed_to_job_id: null, customer_po: 'PO-190' })
    // nothing to carry: nothing written
    expect(await carryBilledToLot(db.client as never, O, { job_id: 'j190', billed_to_job_id: null }, 'copy2')).toEqual({ notice: null })
  })

  it('Low: the invoice’s own lot is never offered or accepted; work-category limits filter the list', async () => {
    const db = world({ standalone: true }) // a visit invoice at lot 190's property
    const v = await loadBillToLotOptions(db.client as never, O, 'inv1')
    if (!v.available) throw new Error('expected available')
    expect(v.options.map((o) => o.jobId)).not.toContain('j190')
    expect(await billInvoiceToLot(db.client as never, O, 'u1', { invoiceId: 'inv1', targetJobId: 'j190' })).toMatchObject({ ok: false, status: 409 })
    ;(db.tables.customers as Row[])[0].category = 'lawn'
    ;(db.tables.production_jobs as Row[]).find((j) => j.id === 'j264')!.category = 'hardscape'
    const limited = await loadBillToLotOptions(db.client as never, O, 'inv1', { limited: true, allowed: new Set(['lawn']) })
    if (!limited.available) throw new Error('expected available')
    expect(limited.options.map((o) => o.jobId)).toEqual(['j263'])
  })
})
