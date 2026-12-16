/** @jest-environment node */
/**
 * PATCH /api/customers/[id]/default-po { lotPoRequired }: the builder's "Requires a PO to invoice" (lot jobs). Same gate as the
 * customer's other invoice settings; a boolean only; 409 before migration 202612160010; another company's customer is not found.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let db = createFakeDb({})
let missingColumn = false
jest.mock('@/lib/service-billing-access', () => ({
  billingRouteAuth: jest.fn(async () => {
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const admin = missingColumn
      ? { from: (t: string) => (t === 'customers' ? { update: () => { const b: Record<string, unknown> = {}; b.eq = () => b; b.select = () => b; b.maybeSingle = async () => ({ data: null, error: { code: '42703', message: 'column "lot_po_required" of relation "customers" does not exist' } }); return b } } : client.from(t)) }
      : client
    return { admin, userId: 'u1', orgId: 'org-a', scope: { limited: false, allowed: new Set() } }
  }),
}))
jest.mock('@/lib/category-scope', () => ({ customerInScope: jest.fn(async () => true) }))

import { PATCH } from '@/app/api/customers/[id]/default-po/route'

const patch = (id: string, body: unknown) => PATCH(new Request('http://x.test', { method: 'PATCH', body: JSON.stringify(body) }), { params: { id } })

beforeEach(() => {
  missingColumn = false
  db = createFakeDb({ customers: [{ id: 'c1', org_id: 'org-a', default_po: 'BLANKET-1', lot_po_required: null }, { id: 'cb', org_id: 'org-b', lot_po_required: null }] })
})

it('saves true / false and never touches the default PO', async () => {
  const res = await patch('c1', { lotPoRequired: true })
  expect(res.status).toBe(200)
  expect(db.tables.customers[0]).toMatchObject({ lot_po_required: true, default_po: 'BLANKET-1' })
  expect((await patch('c1', { lotPoRequired: false })).status).toBe(200)
  expect(db.tables.customers[0].lot_po_required).toBe(false)
})
it('only a boolean is accepted', async () => {
  for (const v of ['yes', 1, null]) expect((await patch('c1', { lotPoRequired: v })).status).toBe(400)
  expect(db.tables.customers[0].lot_po_required).toBeNull()
})
it('before the migration: 409 with a plain sentence', async () => {
  missingColumn = true
  const res = await patch('c1', { lotPoRequired: true })
  expect(res.status).toBe(409)
  expect((await res.json()).error).toContain('database update')
})
it("another company's customer: 404, untouched", async () => {
  expect((await patch('cb', { lotPoRequired: true })).status).toBe(404)
  expect(db.tables.customers[1].lot_po_required).toBeNull()
})
