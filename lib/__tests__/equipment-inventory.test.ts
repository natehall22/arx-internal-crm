/** @jest-environment node */
/**
 * Equipment and inventory (owner decisions 2026-12-22): who manages (owner / admin / operations, never a field role), field roles
 * see only their own equipment, service due → ONE Task per piece and due day (idempotent), counts keep history (old → new, who),
 * low stock → a draft PO through the existing PO writer, and everything degrades before the migrations are applied.
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
const savePoDraft = jest.fn()
const loadPoTarget = jest.fn()
jest.mock('@/lib/purchase-orders-db', () => ({ savePoDraft: (...a: unknown[]) => savePoDraft(...a), loadPoTarget: (...a: unknown[]) => loadPoTarget(...a) }))
let poCanEdit = true
jest.mock('@/lib/purchase-orders-access', () => ({ resolvePoAccess: async () => ({ canView: true, canEdit: poCanEdit, canSeeMoney: false, canBill: false, canSeePricebookCost: false }) }))
let jobHidden = false
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => jobHidden }))

import type { SupabaseClient } from '@supabase/supabase-js'

import { canManageStock, defaultOrderQty, isLowStock, nextServiceDue, parseEquipmentInput, parseInventoryInput } from '@/lib/equipment'
import {
  assignEquipment,
  createEquipment,
  ensureEquipmentServiceTasks,
  listEquipment,
  markEquipmentServiced,
  resolveStockActor,
  serviceTaskId,
  type StockActor,
} from '@/lib/equipment-db'
import { draftRestockOrder, listCountHistory, listInventory, setInventoryCount } from '@/lib/inventory-db'
import { buildNeedsYouStrip } from '@/lib/needs-you-strip'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = '11111111-1111-4111-8111-111111111111'
const ORG_B = '22222222-2222-4222-8222-222222222222'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OWNER, OPS, TECH, OUTSIDER, MOWER, TRAILER, LINE, FILTER, VENDOR, JOB, ROLE_TECH, SALES] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(id)
// Tue Dec 22 2026, 10:00 AM in New York.
const NOW = new Date('2026-12-22T15:00:00Z')
const TODAY = '2026-12-22'

let seq = 500
function make(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }, { id: ORG_B, timezone: 'America/New_York', settings: {} }],
      users: [
        { id: OWNER, org_id: ORG, active: true, full_name: 'Owner', role: 'owner', created_at: '2026-01-01' },
        { id: OPS, org_id: ORG, active: true, full_name: 'Office', role: 'operations', created_at: '2026-02-01' },
        { id: TECH, org_id: ORG, active: true, full_name: 'Tech', role: 'field_tech', created_at: '2026-03-01' },
        { id: SALES, org_id: ORG, active: true, full_name: 'Sales', role: 'sales_rep', created_at: '2026-03-01' },
        { id: OUTSIDER, org_id: ORG_B, active: true, full_name: 'Other company', role: 'owner', created_at: '2026-01-01' },
      ],
      custom_roles: [{ id: ROLE_TECH, org_id: ORG, name: 'field technician', display_name: 'Field Technician' }],
      equipment: [
        { id: MOWER, org_id: ORG, name: 'Mower #2', kind: 'Mower', serial: null, notes: null, holder_user_id: TECH, service_every_days: 90, service_due_on: '2026-12-20', last_serviced_on: null, service_assignee_user_id: OPS, service_task_due_on: null, service_task_id: null, active: true },
        { id: TRAILER, org_id: ORG, name: 'Trailer', kind: null, serial: null, notes: null, holder_user_id: null, service_every_days: null, service_due_on: '2027-03-01', last_serviced_on: null, service_assignee_user_id: OPS, service_task_due_on: null, service_task_id: null, active: true },
      ],
      inventory_items: [
        { id: LINE, org_id: ORG, name: 'Trimmer line', unit: 'spool', on_hand: '2.00', low_at: '3.00', reorder_qty: null, default_vendor_id: VENDOR, notes: null, active: true },
        { id: FILTER, org_id: ORG, name: 'Air filter', unit: 'each', on_hand: '10.00', low_at: '4.00', reorder_qty: '12.00', default_vendor_id: VENDOR, notes: null, active: true },
      ],
      inventory_count_changes: [],
      vendors: [{ id: VENDOR, org_id: ORG, name: 'Supply Co', vendor_type: 'supplier', active: true, deleted_at: null }],
      reminders: [], notifications: [], ai_audit_log: [], customers: [], production_jobs: [], referral_partners: [], properties: [], leads: [],
      ...extra,
    },
    { idFactory: () => id(seq++) }
  )
}

const actor = (userId: string, manage: boolean): StockActor => ({ id: userId, orgId: ORG, manage })
const owner = actor(OWNER, true)
const ops = actor(OPS, true)

beforeEach(() => {
  savePoDraft.mockReset()
  loadPoTarget.mockReset()
  poCanEdit = true
  jobHidden = false
})

describe('who manages', () => {
  test('owner, admin, operations and super admins manage; field roles, sales and inactive people do not', () => {
    expect(canManageStock({ role: 'owner' }, false)).toBe(true)
    expect(canManageStock({ role: 'admin' }, false)).toBe(true)
    expect(canManageStock({ role: 'operations' }, false)).toBe(true)
    expect(canManageStock({ role: 'sales_rep', is_super_admin: true }, false)).toBe(true)
    expect(canManageStock({ role: 'sales_rep' }, false)).toBe(false)
    expect(canManageStock({ role: 'field_tech' }, false)).toBe(false)
    expect(canManageStock({ role: 'operations', active: false }, false)).toBe(false)
    // The field-role deny runs before any grant.
    expect(canManageStock({ role: 'operations' }, true)).toBe(false)
    expect(canManageStock({ role: 'owner', is_super_admin: true }, true)).toBe(false)
  })

  test('a custom role NAMED Field Technician on an operations login is a field role; a failed role read fails closed', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    expect((await resolveStockActor(admin, { id: OPS, org_id: ORG, role: 'operations' })).manage).toBe(true)
    expect((await resolveStockActor(admin, { id: OPS, org_id: ORG, role: 'operations', custom_role_id: ROLE_TECH })).manage).toBe(false)
    expect((await resolveStockActor(admin, { id: TECH, org_id: ORG, role: 'field_tech' })).manage).toBe(false)
    const failing = { from: (t: string) => (t === 'custom_roles' ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'boom' } }) }) }) }) } : admin.from(t)) } as unknown as SupabaseClient
    expect((await resolveStockActor(failing, { id: OPS, org_id: ORG, role: 'operations', custom_role_id: ROLE_TECH })).manage).toBe(false)
  })
})

describe('equipment', () => {
  test('a field tech sees only what is assigned to them, without the office service person; a manager sees everything', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    const mine = await listEquipment(admin, actor(TECH, false), NOW)
    if (!mine.ready) throw new Error('not ready')
    expect(mine.rows.map((r) => r.id)).toEqual([MOWER])
    expect(mine.rows[0].serviceAssigneeId).toBeNull()
    expect(mine.rows[0].serviceAssigneeName).toBeNull()
    expect(mine.rows[0].serviceDue).toBe(true)
    const sales = await listEquipment(admin, actor(SALES, false), NOW)
    expect(sales.ready && sales.rows).toEqual([])
    const all = await listEquipment(admin, ops, NOW)
    expect(all.ready && all.rows.map((r) => r.id).sort()).toEqual([MOWER, TRAILER].sort())
  })

  test('non-managers cannot write; holders must be active people of this company; every write leaves an audit row', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    expect(await createEquipment(admin, actor(TECH, false), { name: 'Ladder' }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(await assignEquipment(admin, actor(TECH, false), TRAILER, TECH, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(await assignEquipment(admin, ops, TRAILER, OUTSIDER, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(await assignEquipment(admin, ops, TRAILER, TECH, NOW)).toEqual({ ok: true })
    expect(db.tables.equipment.find((e) => e.id === TRAILER)?.holder_user_id).toBe(TECH)
    expect(await assignEquipment(admin, ops, TRAILER, null, NOW)).toEqual({ ok: true })
    expect(db.tables.equipment.find((e) => e.id === TRAILER)?.holder_user_id).toBeNull()
    const made = await createEquipment(admin, owner, { name: 'Ladder', serviceEveryDays: 30 }, NOW)
    expect(made.ok).toBe(true)
    const ladder = db.tables.equipment.find((e) => e.name === 'Ladder')!
    expect(ladder.org_id).toBe(ORG)
    expect(ladder.service_due_on).toBe('2027-01-21')
    expect(ladder.service_assignee_user_id).toBe(OWNER)
    expect(db.tables.ai_audit_log.map((a) => a.tool)).toEqual(['equipment.assign', 'equipment.assign', 'equipment.create'])
    // Another company's piece is not found.
    expect(await assignEquipment(admin, { id: OUTSIDER, orgId: ORG_B, manage: true }, TRAILER, null, NOW)).toMatchObject({ ok: false, status: 404 })
  })

  test('marking serviced moves an every-N-days piece on and clears a one-off date; a second tap on the same due day is refused', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    expect(nextServiceDue(TODAY, 90)).toBe('2027-03-22')
    expect(await markEquipmentServiced(admin, ops, MOWER, undefined, NOW)).toEqual({ ok: true, nextDue: '2027-03-22' })
    expect(db.tables.equipment.find((e) => e.id === MOWER)).toMatchObject({ last_serviced_on: TODAY, service_due_on: '2027-03-22' })
    expect(await markEquipmentServiced(admin, ops, TRAILER, '2026-12-21', NOW)).toEqual({ ok: true, nextDue: null })
    expect(await markEquipmentServiced(admin, ops, MOWER, '2027-01-01', NOW)).toMatchObject({ ok: false, status: 400 })
  })

  test('input checks', () => {
    expect(parseEquipmentInput({}, { requireName: true })).toMatchObject({ ok: false })
    expect(parseEquipmentInput({ name: 'X', serviceEveryDays: 0 }, { requireName: true })).toMatchObject({ ok: false })
    expect(parseEquipmentInput({ name: 'X', serviceDueOn: '12/22/2026' }, { requireName: true })).toMatchObject({ ok: false })
    expect(parseEquipmentInput({ name: ' X ', serviceEveryDays: '30', kind: '' }, { requireName: true })).toEqual({ ok: true, value: { name: 'X', kind: null, serviceEveryDays: 30 } })
  })
})

describe('service due → one Task', () => {
  test('makes ONE Task for the service person (due today when the day passed); re-runs never make a second', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    expect(await ensureEquipmentServiceTasks(admin, ORG, NOW)).toEqual({ made: 1, skipped: 0 })
    expect(db.tables.reminders).toHaveLength(1)
    expect(db.tables.reminders[0]).toMatchObject({ id: serviceTaskId(ORG, MOWER, '2026-12-20'), assignee_user_id: OPS, due_on: TODAY, body: 'Service due: Mower #2', org_id: ORG })
    expect(db.tables.equipment.find((e) => e.id === MOWER)).toMatchObject({ service_task_due_on: '2026-12-20', service_task_id: serviceTaskId(ORG, MOWER, '2026-12-20') })
    // Same day again, and the next morning: nothing new.
    expect(await ensureEquipmentServiceTasks(admin, ORG, NOW)).toEqual({ made: 0, skipped: 0 })
    expect(await ensureEquipmentServiceTasks(admin, ORG, new Date('2026-12-23T15:00:00Z'))).toEqual({ made: 0, skipped: 0 })
    expect(db.tables.reminders).toHaveLength(1)
  })

  test('a lost claim (run died after the Task was made) still never makes a second Task for the same due day', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    await ensureEquipmentServiceTasks(admin, ORG, NOW)
    // The claim column is wiped (as if the run died before writing it): the derived Task id refuses the duplicate.
    db.tables.equipment.find((e) => e.id === MOWER)!.service_task_due_on = null
    expect(await ensureEquipmentServiceTasks(admin, ORG, NOW)).toEqual({ made: 0, skipped: 1 })
    expect(db.tables.reminders).toHaveLength(1)
    expect(db.tables.equipment.find((e) => e.id === MOWER)?.service_task_due_on).toBe('2026-12-20')
  })

  test('a NEW due day (after service) gets its own Task; an inactive service person falls back to the owner', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    await ensureEquipmentServiceTasks(admin, ORG, NOW)
    const mower = db.tables.equipment.find((e) => e.id === MOWER)!
    mower.service_due_on = '2026-12-22'
    db.tables.users.find((u) => u.id === OPS)!.active = false
    expect(await ensureEquipmentServiceTasks(admin, ORG, NOW)).toEqual({ made: 1, skipped: 0 })
    expect(db.tables.reminders.map((r) => [r.assignee_user_id, r.due_on])).toEqual([[OPS, TODAY], [OWNER, TODAY]])
  })

  test('before the migration: nothing happens, no error', async () => {
    const db = make()
    const missing = { from: (t: string) => (t === 'equipment' ? { select: () => ({ eq: () => ({ eq: () => ({ lte: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'relation "equipment" does not exist' } }) }) }) }) }) } : (db.client as unknown as SupabaseClient).from(t)) } as unknown as SupabaseClient
    expect(await ensureEquipmentServiceTasks(missing, ORG, NOW)).toEqual({ made: 0, skipped: 0 })
  })
})

describe('inventory counts', () => {
  test('a count change saves old → new with who; a stale count is refused with no history; the same count writes nothing', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    expect(await setInventoryCount(admin, ops, LINE, { count: 6, expected: 2, note: ' shelf ' }, NOW)).toEqual({ ok: true, changed: true, onHand: 6 })
    expect(db.tables.inventory_count_changes).toEqual([expect.objectContaining({ org_id: ORG, item_id: LINE, changed_by: OPS, old_count: 2, new_count: 6, note: 'shelf' })])
    // Someone counted it a moment ago: the 2 this person saw is stale.
    expect(await setInventoryCount(admin, owner, LINE, { count: 1, expected: 2 }, NOW)).toMatchObject({ ok: false, status: 409 })
    expect(await setInventoryCount(admin, owner, LINE, { count: 6, expected: 6 }, NOW)).toEqual({ ok: true, changed: false, onHand: 6 })
    expect(db.tables.inventory_count_changes).toHaveLength(1)
    expect(await setInventoryCount(admin, actor(TECH, false), LINE, { count: 1, expected: 6 }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(await setInventoryCount(admin, ops, LINE, { count: -1, expected: 6 }, NOW)).toMatchObject({ ok: false, status: 400 })
    const hist = await listCountHistory(admin, ops, LINE)
    expect(hist.ok && hist.rows.map((r) => [r.oldCount, r.newCount, r.byName])).toEqual([[2, 6, 'Office']])
    expect(hist.ok && hist.rows[0].when).toMatch(/at/)
    expect(await listCountHistory(admin, actor(TECH, false), LINE)).toMatchObject({ ok: false, status: 404 })
  })

  test('low stock and the default order amount', async () => {
    expect(isLowStock({ onHand: 3, lowAt: 3 })).toBe(true)
    expect(isLowStock({ onHand: 4, lowAt: 3 })).toBe(false)
    expect(isLowStock({ onHand: 0, lowAt: null })).toBe(false)
    expect(defaultOrderQty({ onHand: 2, lowAt: 3, reorderQty: null })).toBe(4)
    expect(defaultOrderQty({ onHand: 2, lowAt: 3, reorderQty: 12 })).toBe(12)
    expect(parseInventoryInput({ name: 'X', lowAt: -1 }, { create: true })).toMatchObject({ ok: false })
    const list = await listInventory(make().client as unknown as SupabaseClient, ops)
    expect('ready' in list && list.ready && list.rows.map((r) => [r.name, r.low, r.orderQty])).toEqual([['Air filter', false, 12], ['Trimmer line', true, 4]])
    expect(await listInventory(make().client as unknown as SupabaseClient, actor(TECH, false))).toMatchObject({ ok: false, status: 404 })
  })
})

describe('low stock → draft purchase order (existing writer)', () => {
  const profile = { id: OPS, org_id: ORG, role: 'operations' }
  const target = { orgId: ORG, jobId: JOB, workOrderId: null, reference: '26-0001', customerName: null, address: null, scheduledDate: null, cancelled: false }

  test('one tap starts ONE create-only draft through savePoDraft with the chosen items', async () => {
    const db = make()
    loadPoTarget.mockResolvedValue(target)
    savePoDraft.mockResolvedValue({ ok: true, id: 'po-1', created: true })
    const r = await draftRestockOrder(db.client as unknown as SupabaseClient, ops, profile, { jobId: JOB, vendorId: VENDOR, items: [{ id: LINE, quantity: 4 }, { id: FILTER, quantity: '12' }] })
    expect(r).toEqual({ ok: true, orderId: 'po-1', jobId: JOB })
    expect(savePoDraft).toHaveBeenCalledTimes(1)
    const [, t, userId, draft, existing, opts] = savePoDraft.mock.calls[0]
    expect([t, userId, existing, opts]).toEqual([target, OPS, null, { createOnly: true }])
    expect(draft.vendorId).toBe(VENDOR)
    expect(draft.lines.map((l: { description: string; quantity: number; unit: string; unitCostCents: number }) => [l.description, l.quantity, l.unit, l.unitCostCents])).toEqual([['Trimmer line', 4, 'spool', 0], ['Air filter', 12, 'each', 0]])
    expect(db.tables.ai_audit_log.map((a) => a.tool)).toEqual(['inventory.draft_po'])
  })

  test('refused: no PO access, a hidden or cancelled job, another company\'s item, a field role; the vendor already has an order', async () => {
    const db = make()
    const admin = db.client as unknown as SupabaseClient
    loadPoTarget.mockResolvedValue(target)
    const go = (a: StockActor = ops) => draftRestockOrder(admin, a, profile, { jobId: JOB, vendorId: VENDOR, items: [{ id: LINE, quantity: 4 }] })
    poCanEdit = false
    expect(await go()).toMatchObject({ ok: false, status: 403 })
    poCanEdit = true
    jobHidden = true
    expect(await go()).toMatchObject({ ok: false, status: 404 })
    jobHidden = false
    loadPoTarget.mockResolvedValueOnce({ ...target, cancelled: true })
    expect(await go()).toMatchObject({ ok: false, status: 409 })
    expect(await go(actor(TECH, false))).toMatchObject({ ok: false, status: 403 })
    expect(await draftRestockOrder(admin, { id: OUTSIDER, orgId: ORG_B, manage: true }, { ...profile, org_id: ORG_B }, { jobId: JOB, vendorId: VENDOR, items: [{ id: LINE, quantity: 4 }] })).toMatchObject({ ok: false, status: 404 })
    expect(savePoDraft).not.toHaveBeenCalled()
    savePoDraft.mockResolvedValue({ ok: false, status: 409, message: 'This vendor already has an order on this job, so nothing was added. Change that order in the app.' })
    expect(await go()).toMatchObject({ ok: false, status: 409 })
    expect(await draftRestockOrder(admin, ops, profile, { jobId: JOB, vendorId: VENDOR, items: [{ id: LINE, quantity: 0 }] })).toMatchObject({ ok: false, status: 400 })
  })
})

describe('Today "Needs you"', () => {
  test('service due and low stock show with their counts and lists; zero or unknown is not drawn', () => {
    expect(buildNeedsYouStrip({ serviceDue: { count: 2, href: '/equipment' }, lowStock: { count: 1, href: '/inventory' } })).toEqual([
      { key: 'service-due', label: 'Equipment services due', count: 2, href: '/equipment', tone: 'warn' },
      { key: 'low-stock', label: 'Item low on stock', count: 1, href: '/inventory', tone: 'warn' },
    ])
    expect(buildNeedsYouStrip({ serviceDue: { count: 0 }, lowStock: null })).toEqual([])
  })
})
