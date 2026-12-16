/** @jest-environment node */
/**
 * A builder's lot on the real invoice writers: a copy never bills the same lot work twice, lot-derived draft lines are read-only,
 * and the copy needs the builder's PO # (review round, feat/development-agreements).
 */
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
jest.mock('@/lib/sales-tax-server', () => ({ computeCustomerSalesTax: async () => ({ taxableCents: 0, taxCents: 0, taxLines: [] }) }))
jest.mock('@/lib/integrations', () => ({ enqueuePaymentRecorded: async () => undefined, enqueueRecordEvent: async () => undefined }))

import { LOT_ITEM_READ_ONLY, deleteInvoiceItem, duplicateInvoiceAsDraft, updateInvoiceItem } from '@/lib/invoices'
import { LOT_PO_MESSAGE } from '@/lib/lot-jobs'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const relations = { job_invoice_items: { job_invoices: { table: 'job_invoices', fk: 'invoice_id' } } }

function seed(over: { status?: string; po?: string | null; lines?: Array<Record<string, unknown>> } = {}) {
  return createFakeDb(
    {
      production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: over.po === undefined ? 'PO-1' : over.po }],
      properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge' }],
      customers: [{ id: 'c1', org_id: O, lot_po_required: true }], // the builder requires a PO to invoice
      job_invoices: [{ id: 'inv1', org_id: O, job_id: 'j1', status: over.status ?? 'draft', invoice_number: 'INV-1', total_cents: 2000, notes: null, public_note: null, internal_note: null }],
      job_invoice_items: [
        { id: 'it1', invoice_id: 'inv1', description: 'Sod', qty: 2, unit_price_cents: 1000, line_total_cents: 2000, sort_order: 0, taxable: false, lot_work_line_id: 'l1' },
        { id: 'it2', invoice_id: 'inv1', description: 'Plain', qty: 1, unit_price_cents: 500, line_total_cents: 500, sort_order: 1, taxable: false, lot_work_line_id: null },
      ],
      invoice_payments: [],
      lot_work_lines: over.lines ?? [
        { id: 'l1', org_id: O, job_id: 'j1', invoice_id: 'inv1', removed_at: null },
        { id: 'l2', org_id: O, job_id: 'j1', invoice_id: 'inv1', removed_at: null },
      ],
    },
    { relations, idFactory: (() => { let n = 0; return () => `new-${++n}` })() }
  )
}

describe('lot-derived draft lines are read-only', () => {
  it('edit and delete of a line that bills lot work are refused with a clear message; an ordinary line still works', async () => {
    const db = seed()
    const c = db.client as never
    await expect(updateInvoiceItem(c, 'inv1', 'it1', { qty: 3 })).rejects.toThrow(LOT_ITEM_READ_ONLY)
    await expect(deleteInvoiceItem(c, 'inv1', 'it1')).rejects.toThrow(LOT_ITEM_READ_ONLY)
    expect(db.tables.job_invoice_items).toHaveLength(2)
    expect(db.tables.job_invoice_items[0].qty).toBe(2)
    await deleteInvoiceItem(c, 'inv1', 'it2')
    expect(db.tables.job_invoice_items).toHaveLength(1)
  })
})

describe('copying an invoice that holds lot work', () => {
  it('refuses while the original is live (it would bill the same work twice) and changes nothing', async () => {
    const db = seed({ status: 'sent' })
    await expect(duplicateInvoiceAsDraft(db.client as never, 'inv1', 'u1')).rejects.toThrow(/Void INV-1 first/)
    expect(db.tables.job_invoices).toHaveLength(1)
    expect(db.tables.lot_work_lines.map((l) => l.invoice_id)).toEqual(['inv1', 'inv1'])
  })

  it('a void original: the copy takes back only the lines nobody billed since (conditional claim) and only their items', async () => {
    // the void freed both lines; someone else billed l1 on another invoice in the meantime
    const db = seed({ status: 'void', lines: [{ id: 'l1', org_id: O, job_id: 'j1', invoice_id: 'inv-other', removed_at: null }, { id: 'l2', org_id: O, job_id: 'j1', invoice_id: null, removed_at: null }] })
    db.tables.job_invoice_items[1].lot_work_line_id = 'l2'
    const copy = await duplicateInvoiceAsDraft(db.client as never, 'inv1', 'u1')
    const newId = (copy as { id: string }).id
    expect(newId).not.toBe('inv1')
    expect(db.tables.lot_work_lines.find((l) => l.id === 'l1')!.invoice_id).toBe('inv-other') // untouched
    expect(db.tables.lot_work_lines.find((l) => l.id === 'l2')!.invoice_id).toBe(newId)
    const copied = db.tables.job_invoice_items.filter((i) => i.invoice_id === newId)
    expect(copied.map((i) => i.description)).toEqual(['Plain'])
  })

  it('needs the builder\'s PO # like any other invoice of a lot', async () => {
    const db = seed({ status: 'void', po: null })
    await expect(duplicateInvoiceAsDraft(db.client as never, 'inv1', 'u1')).rejects.toThrow(LOT_PO_MESSAGE)
    expect(db.tables.job_invoices).toHaveLength(1)
  })

  it('a builder that does not require a PO (the default) is never refused for a missing one', async () => {
    const db = seed({ status: 'void', po: null })
    db.tables.customers[0].lot_po_required = false
    await expect(duplicateInvoiceAsDraft(db.client as never, 'inv1', 'u1')).resolves.toMatchObject({ id: expect.any(String) })
  })
})
