/**
 * Inventory — the ONE server module (service client): readers, writers (create / edit / count / retire), the count history, the
 * restock draft and the Today count. Every write is one function with its permission check and an `ai_audit_log` row
 * (`inventory.*`). Managers only (owner / admin / operations; lib/equipment.ts `canManageStock`). No money: items carry no cost.
 *
 * Counts: typed by people only. A change is CONDITIONAL on the count the person saw (two people counting at once: the second is
 * told it changed), then one history row (who, when, old → new) is written.
 *
 * Restock: low stock → a DRAFT purchase order through the existing PO writer (`savePoDraft`, the same function the AI connector's
 * `draft_purchase_order` uses; create-only, never replaces an order, never sent). A PO in this CRM always belongs to a job or a
 * visit (supplier_orders_belongs_check), so the person picks the job the stock is ordered on.
 *
 * Before migration 202612220080: readers `{ ready: false }`, writers 503, the Today count null.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { defaultOrderQty, isLowStock, parseCount, parseInventoryInput, sameCount, COUNT_NOTE_MAX, type Fail, type InventoryInput } from '@/lib/equipment'
import { STOCK_NOT_READY, type StockActor } from '@/lib/equipment-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isMissingTable } from '@/lib/supabase/errors'
import { formatDateTimeInTimezone } from '@/lib/timezone'
import { orgDb } from '@/lib/supabase/org-db'
import { isUuid } from '@/lib/uuid'

const NOT_FOUND: Fail = { ok: false, status: 404, error: 'Not found' }
const MANAGERS_ONLY: Fail = { ok: false, status: 403, error: 'Only owners and the office can change this.' }

export type InventoryRow = {
  id: string
  name: string
  unit: string
  onHand: number
  lowAt: number | null
  reorderQty: number | null
  defaultVendorId: string | null
  defaultVendorName: string | null
  notes: string | null
  low: boolean
  orderQty: number
}

const COLUMNS = 'id, name, unit, on_hand, low_at, reorder_qty, default_vendor_id, notes, active'
type Raw = { id: string; name: string; unit: string; on_hand: number | string; low_at: number | string | null; reorder_qty: number | string | null; default_vendor_id: string | null; notes: string | null; active: boolean }

const num = (v: number | string | null): number | null => (v === null || v === undefined ? null : Number(v))

function toRow(r: Raw, vendors: Map<string, string | null>): InventoryRow {
  const base = { onHand: Number(r.on_hand), lowAt: num(r.low_at), reorderQty: num(r.reorder_qty) }
  return {
    id: r.id,
    name: r.name,
    unit: r.unit,
    ...base,
    defaultVendorId: r.default_vendor_id,
    defaultVendorName: r.default_vendor_id ? vendors.get(r.default_vendor_id) ?? null : null,
    notes: r.notes,
    low: isLowStock(base),
    orderQty: defaultOrderQty(base),
  }
}

/** The company's active vendors that sell things (suppliers, or both). */
export async function listStockVendors(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; name: string }>> {
  const { data } = await orgDb(admin, orgId).from('vendors').select('id, name, vendor_type, active, deleted_at').order('name', { ascending: true }).limit(500)
  return ((data ?? []) as Array<{ id: string; name: string | null; vendor_type?: string | null; active: boolean | null; deleted_at: string | null }>)
    .filter((v) => !v.deleted_at && v.active !== false && v.vendor_type !== 'sub')
    .map((v) => ({ id: v.id, name: v.name || 'Vendor' }))
}

async function vendorNames(admin: SupabaseClient, orgId: string, ids: Array<string | null>): Promise<Map<string, string | null>> {
  const uniq = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (uniq.length === 0) return new Map()
  const { data } = await orgDb(admin, orgId).from('vendors').select('id, name').in('id', uniq)
  return new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((v) => [v.id, v.name]))
}

export async function listInventory(admin: SupabaseClient, actor: StockActor): Promise<{ ready: true; rows: InventoryRow[] } | { ready: false } | Fail> {
  if (!actor.manage) return NOT_FOUND
  const { data, error } = await orgDb(admin, actor.orgId).from('inventory_items').select(COLUMNS).eq('active', true).order('name', { ascending: true }).limit(1000)
  if (error) {
    if (isMissingTable(error)) return { ready: false }
    throw new Error(`inventory list: ${error.message}`)
  }
  const raws = (data ?? []) as Raw[]
  const vendors = await vendorNames(admin, actor.orgId, raws.map((r) => r.default_vendor_id))
  return { ready: true, rows: raws.map((r) => toRow(r, vendors)) }
}

/** Low-stock items (Today's "Needs you"). null = could not be read (or not applied yet). Two columns can't be compared in the API: counted here. */
export async function countLowStock(admin: SupabaseClient, orgId: string): Promise<number | null> {
  const { data, error } = await orgDb(admin, orgId).from('inventory_items').select('on_hand, low_at').eq('active', true).not('low_at', 'is', null).limit(5000)
  if (error) return null
  return ((data ?? []) as Array<{ on_hand: number | string; low_at: number | string | null }>).filter((r) => isLowStock({ onHand: Number(r.on_hand), lowAt: num(r.low_at) })).length
}

async function audit(admin: SupabaseClient, actor: StockActor, tool: string, ids: string[], detail: string) {
  const { writeAudit } = await import('@/lib/ai-connector/audit')
  await writeAudit(admin, { orgId: actor.orgId, userId: actor.id, clientId: null, tool, recordIds: ids, result: 'ok', detail }).catch((e) =>
    console.error('[inventory] audit row not written', { tool, error: e instanceof Error ? e.message : e })
  )
}

async function vendorOk(admin: SupabaseClient, orgId: string, id: string | null | undefined): Promise<boolean> {
  if (!id) return true
  const { data } = await orgDb(admin, orgId).from('vendors').select('id, active, deleted_at').eq('id', id).maybeSingle()
  const v = data as { active: boolean | null; deleted_at: string | null } | null
  return !!v && !v.deleted_at && v.active !== false
}

function columnsFor(v: InventoryInput): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (v.name !== undefined) out.name = v.name
  if (v.unit !== undefined) out.unit = v.unit
  if (v.lowAt !== undefined) out.low_at = v.lowAt
  if (v.reorderQty !== undefined) out.reorder_qty = v.reorderQty
  if (v.defaultVendorId !== undefined) out.default_vendor_id = v.defaultVendorId
  if (v.notes !== undefined) out.notes = v.notes
  return out
}

async function loadOne(admin: SupabaseClient, orgId: string, id: string): Promise<{ row: Raw | null } | Fail> {
  if (!isUuid(id)) return NOT_FOUND
  const { data, error } = await orgDb(admin, orgId).from('inventory_items').select(COLUMNS).eq('id', id).maybeSingle()
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not read that item' }
  return { row: (data as Raw | null) ?? null }
}

export async function createInventoryItem(admin: SupabaseClient, actor: StockActor, raw: unknown): Promise<{ ok: true; id: string } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const parsed = parseInventoryInput(raw, { create: true })
  if (!parsed.ok) return parsed
  const v = parsed.value
  if (!(await vendorOk(admin, actor.orgId, v.defaultVendorId))) return { ok: false, status: 400, error: 'Pick a vendor from your list' }
  const { data, error } = await orgDb(admin, actor.orgId).from('inventory_items').insert({ ...columnsFor(v), on_hand: v.onHand ?? 0, created_by: actor.id }).select('id').single()
  if (error || !data) {
    if (isMissingTable(error)) return STOCK_NOT_READY
    console.error('[inventory] create failed', error?.message)
    return { ok: false, status: 500, error: 'Could not save the item' }
  }
  const id = (data as { id: string }).id
  // The starting count is the first history line (nothing → N), so every number on the screen has a who and when.
  const { error: histErr } = await orgDb(admin, actor.orgId).from('inventory_count_changes').insert({ item_id: id, changed_by: actor.id, old_count: 0, new_count: v.onHand ?? 0, note: 'Starting count' })
  if (histErr) console.error('[inventory] starting count history not written', histErr.message)
  await audit(admin, actor, 'inventory.create', [id], 'Item added')
  return { ok: true, id }
}

export async function updateInventoryItem(admin: SupabaseClient, actor: StockActor, id: string, raw: unknown, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  // The count is never changed here: it goes through setInventoryCount (with history).
  const parsed = parseInventoryInput(raw, { create: false })
  if (!parsed.ok) return parsed
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  if (!(await vendorOk(admin, actor.orgId, parsed.value.defaultVendorId))) return { ok: false, status: 400, error: 'Pick a vendor from your list' }
  const cols = columnsFor(parsed.value)
  if (Object.keys(cols).length === 0) return { ok: false, status: 400, error: 'Nothing to change' }
  const { error } = await orgDb(admin, actor.orgId).from('inventory_items').update({ ...cols, updated_at: now.toISOString() }).eq('id', id)
  if (error) return { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'inventory.update', [id], `Changed: ${Object.keys(cols).join(', ')}`)
  return { ok: true }
}

/**
 * The ONE count writer. `expected` = the count the person saw; the update only lands if it is still that (else 409), then the
 * history row (who, when, old → new). Same number = nothing written. A history row that fails after the count saved is logged
 * and the count stands (the count is what people act on; the audit row still records the change).
 */
export async function setInventoryCount(
  admin: SupabaseClient,
  actor: StockActor,
  id: string,
  input: { count: unknown; expected: unknown; note?: unknown },
  now = new Date()
): Promise<{ ok: true; changed: boolean; onHand: number } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const next = parseCount(input.count)
  if (next === 'bad' || next === null || next === undefined) return { ok: false, status: 400, error: 'Count: a number, 0 or more' }
  const expected = parseCount(input.expected)
  if (expected === 'bad' || expected === null || expected === undefined) return { ok: false, status: 400, error: 'Reload and count again' }
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, COUNT_NOTE_MAX) : null
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const current = Number(one.row.on_hand)
  if (!sameCount(current, expected)) return { ok: false, status: 409, error: `Someone changed this to ${current} a moment ago. Look again.` }
  if (sameCount(current, next)) return { ok: true, changed: false, onHand: current }
  const db = orgDb(admin, actor.orgId)
  const { data, error } = await db.from('inventory_items').update({ on_hand: next, updated_at: now.toISOString() }).eq('id', id).eq('on_hand', one.row.on_hand).select('id')
  if (error) return { ok: false, status: 500, error: 'Could not save the count' }
  if (!data || (data as unknown[]).length === 0) return { ok: false, status: 409, error: 'Someone changed this a moment ago. Look again.' }
  const { error: histErr } = await db.from('inventory_count_changes').insert({ item_id: id, changed_by: actor.id, old_count: current, new_count: next, note, created_at: now.toISOString() })
  if (histErr) console.error('[inventory] count history not written', { id, error: histErr.message })
  await audit(admin, actor, 'inventory.count', [id], `Count ${current} -> ${next}`)
  return { ok: true, changed: true, onHand: next }
}

export type CountChange = { id: string; oldCount: number; newCount: number; note: string | null; at: string; when: string; byName: string | null }

/** The item's count history, newest first (managers only). `when` is written in the company's time zone. */
export async function listCountHistory(admin: SupabaseClient, actor: StockActor, id: string): Promise<{ ok: true; rows: CountChange[] } | Fail> {
  if (!actor.manage) return NOT_FOUND
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row) return NOT_FOUND
  const db = orgDb(admin, actor.orgId)
  const { data, error } = await db.from('inventory_count_changes').select('id, old_count, new_count, note, created_at, changed_by').eq('item_id', id).order('created_at', { ascending: false }).limit(100)
  if (error) return { ok: false, status: 500, error: 'Could not read the history' }
  const raws = (data ?? []) as Array<{ id: string; old_count: number | string; new_count: number | string; note: string | null; created_at: string; changed_by: string | null }>
  const ids = Array.from(new Set(raws.map((r) => r.changed_by).filter((x): x is string => !!x)))
  const names = new Map<string, string | null>()
  if (ids.length) {
    const { data: users } = await db.from('users').select('id, full_name').in('id', ids)
    for (const u of (users ?? []) as Array<{ id: string; full_name: string | null }>) names.set(u.id, u.full_name)
  }
  const zone = await loadOrgTimeZone(admin, actor.orgId)
  return { ok: true, rows: raws.map((r) => ({ id: r.id, oldCount: Number(r.old_count), newCount: Number(r.new_count), note: r.note, at: r.created_at, when: r.created_at ? formatDateTimeInTimezone(r.created_at, zone) : '', byName: r.changed_by ? names.get(r.changed_by) ?? null : null })) }
}

export async function retireInventoryItem(admin: SupabaseClient, actor: StockActor, id: string, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const { error } = await orgDb(admin, actor.orgId).from('inventory_items').update({ active: false, updated_at: now.toISOString() }).eq('id', id)
  if (error) return { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'inventory.retire', [id], 'Retired')
  return { ok: true }
}

/* ---- restock: low stock → a draft PO (the existing writer) --------------------------------------------------------------- */

type RestockProfile = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: string[] | null }

/** Open jobs a restock can be ordered on: not cancelled / completed / collected, inside the person's work categories. */
export async function listRestockJobs(admin: SupabaseClient, profile: RestockProfile): Promise<Array<{ id: string; label: string }>> {
  const { data } = await orgDb(admin, profile.org_id)
    .from('production_jobs')
    .select('id, job_number, address_text, customer_id, category, status')
    .not('status', 'in', '(cancelled,complete,collected)')
    .order('created_at', { ascending: false })
    .limit(100)
  const { categoryScopeOf, filterJobsToScope } = await import('@/lib/category-scope')
  const rows = await filterJobsToScope(admin, profile.org_id, categoryScopeOf(profile as never), (data ?? []) as Array<{ id: string; job_number: string | null; address_text: string | null; customer_id: string | null; category?: string | null }>).catch(() => [])
  return rows.map((j) => ({ id: j.id, label: [j.job_number, j.address_text].filter(Boolean).join(' — ') || 'Job' }))
}

export type RestockInput = { jobId: unknown; vendorId: unknown; items: unknown }

/**
 * Starts ONE draft PO to one vendor on one job with the chosen low-stock items. Gate: manages stock AND may edit purchase orders
 * (`resolvePoAccess`), the job is this company's, inside the person's categories and not cancelled. Never sent; never replaces an
 * order the vendor already has on that job (create-only, like the AI connector's draft).
 */
export async function draftRestockOrder(admin: SupabaseClient, actor: StockActor, profile: RestockProfile, input: RestockInput): Promise<{ ok: true; orderId: string; jobId: string } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const { resolvePoAccess } = await import('@/lib/purchase-orders-access')
  const access = await resolvePoAccess(admin, actor.id, profile as never)
  if (!access.canEdit) return { ok: false, status: 403, error: 'You can’t make purchase orders. Ask the office.' }
  if (!isUuid(input.jobId)) return { ok: false, status: 400, error: 'Pick the job this order is for' }
  if (!isUuid(input.vendorId)) return { ok: false, status: 400, error: 'Pick who this order is for' }
  const wanted = Array.isArray(input.items) ? input.items : []
  if (wanted.length === 0) return { ok: false, status: 400, error: 'Pick at least one item' }
  const { PO_MAX_LINES, parsePoDraft } = await import('@/lib/purchase-orders')
  if (wanted.length > PO_MAX_LINES) return { ok: false, status: 400, error: `At most ${PO_MAX_LINES} items on one order` }
  const lines: Array<{ id: string; qty: number }> = []
  for (const w of wanted) {
    const o = w && typeof w === 'object' ? (w as Record<string, unknown>) : {}
    const qty = parseCount(o.quantity, { positive: true })
    if (!isUuid(o.id) || qty === 'bad' || qty === null || qty === undefined) return { ok: false, status: 400, error: 'Each item needs an amount above 0' }
    if (lines.some((l) => l.id === o.id)) return { ok: false, status: 400, error: 'An item is listed twice' }
    lines.push({ id: o.id, qty })
  }
  const { data: items, error } = await orgDb(admin, actor.orgId).from('inventory_items').select('id, name, unit, active').in('id', lines.map((l) => l.id))
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not read the items' }
  const byId = new Map(((items ?? []) as Array<{ id: string; name: string; unit: string; active: boolean }>).filter((i) => i.active).map((i) => [i.id, i]))
  if (lines.some((l) => !byId.has(l.id))) return NOT_FOUND
  const { jobHiddenFrom } = await import('@/lib/category-scope')
  const { loadPoTarget, savePoDraft } = await import('@/lib/purchase-orders-db')
  const target = await loadPoTarget(admin, actor.orgId, { jobId: input.jobId })
  if (!target || (await jobHiddenFrom(admin, profile as never, input.jobId))) return { ok: false, status: 404, error: 'Job not found' }
  if (target.cancelled) return { ok: false, status: 409, error: 'This job is cancelled, so orders cannot be made.' }
  const parsed = parsePoDraft({
    vendorId: input.vendorId,
    lines: lines.map((l) => {
      const it = byId.get(l.id)!
      return { description: it.name, quantity: l.qty, unit: it.unit, unitCost: 0, costType: 'material' }
    }),
    date: null,
    dateKind: 'delivery',
    note: 'Restock',
  })
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const saved = await savePoDraft(admin, target, actor.id, parsed.value, null, { createOnly: true })
  if (!saved.ok) return { ok: false, status: saved.status, error: saved.message }
  await audit(admin, actor, 'inventory.draft_po', [saved.id, input.jobId, ...lines.map((l) => l.id)].slice(0, 50), `Draft order with ${lines.length} item(s)`)
  return { ok: true, orderId: saved.id, jobId: input.jobId }
}
