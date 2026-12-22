/**
 * Equipment and inventory — the pure rules (client-safe, no database). Server reads / writes: lib/equipment-db.ts and
 * lib/inventory-db.ts. Owner decisions (Nathan, 2026-12-22):
 *  - Who manages: owner / admin / operations (and super admins). A field role never manages, whatever its role slug, because
 *    the field-role deny runs before any grant (a custom role NAMED Setter / Field Tech on an operations login is still a field role).
 *  - Everyone else sees only the equipment assigned to them (field roles included). Inventory is managers only.
 *  - No money anywhere in these modules (no cost fields), so nothing here needs `reports:financials`.
 *  - Service: `service_due_on` is the next service day. "Every N days" moves it to the service day + N when service is marked done;
 *    a one-off date is cleared when done (the person sets a new one if they want).
 *  - Inventory counts are typed by people only (no automatic use); a count change needs the count the person saw (no lost update).
 */
import { addDaysYmd, isYmd } from '@/lib/service-plans'
import { isUuid } from '@/lib/uuid'

export const EQUIPMENT_NAME_MAX = 120
export const EQUIPMENT_KIND_MAX = 60
export const EQUIPMENT_SERIAL_MAX = 120
export const STOCK_NOTES_MAX = 1000
export const SERVICE_EVERY_MAX_DAYS = 3650
export const INVENTORY_UNIT_MAX = 20
export const COUNT_NOTE_MAX = 200
/** numeric(12, 2): the biggest count the column holds, kept well inside it. */
export const COUNT_MAX = 1_000_000_000

export { canManageStock, type StockProfile } from '@/lib/equipment-access'

export type Fail = { ok: false; status: number; error: string }
const bad = (error: string): Fail => ({ ok: false, status: 400, error })

/** Trimmed text or null; undefined = not sent. 'bad' = too long or not text. */
function optText(v: unknown, max: number): string | null | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'string') return 'bad'
  const t = v.trim()
  if (!t) return null
  return t.length > max ? 'bad' : t
}

/** A count / level: a finite number 0..COUNT_MAX with at most 2 decimals (rounded). null / '' = none; undefined = not sent. */
export function parseCount(v: unknown, opts: { positive?: boolean } = {}): number | null | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN
  if (!Number.isFinite(n) || n < 0 || n > COUNT_MAX) return 'bad'
  if (opts.positive && n <= 0) return 'bad'
  return Math.round(n * 100) / 100
}

/* ---- equipment ---------------------------------------------------------------------------------------------------------- */

export type EquipmentInput = {
  name?: string
  kind?: string | null
  serial?: string | null
  notes?: string | null
  serviceEveryDays?: number | null
  serviceDueOn?: string | null
  serviceAssigneeId?: string | null
}

/** Create (`requireName`) or edit fields. Only the keys sent are returned. */
export function parseEquipmentInput(raw: unknown, opts: { requireName: boolean }): { ok: true; value: EquipmentInput } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: EquipmentInput = {}
  const name = optText(b.name, EQUIPMENT_NAME_MAX)
  if (name === 'bad') return bad(`Keep the name under ${EQUIPMENT_NAME_MAX} characters`)
  if (name === null || (name === undefined && opts.requireName)) return bad('Give it a name')
  if (name !== undefined) out.name = name
  for (const [key, max, label] of [['kind', EQUIPMENT_KIND_MAX, 'type'], ['serial', EQUIPMENT_SERIAL_MAX, 'serial number'], ['notes', STOCK_NOTES_MAX, 'notes']] as const) {
    const t = optText(b[key], max)
    if (t === 'bad') return bad(`Keep the ${label} under ${max} characters`)
    if (t !== undefined) out[key] = t
  }
  if (b.serviceEveryDays !== undefined) {
    const v = b.serviceEveryDays
    if (v === null || v === '') out.serviceEveryDays = null
    else {
      const n = typeof v === 'number' ? v : Number(v)
      if (!Number.isInteger(n) || n < 1 || n > SERVICE_EVERY_MAX_DAYS) return bad('Service every: a whole number of days, 1 to 3650')
      out.serviceEveryDays = n
    }
  }
  if (b.serviceDueOn !== undefined) {
    if (b.serviceDueOn === null || b.serviceDueOn === '') out.serviceDueOn = null
    else if (!isYmd(b.serviceDueOn)) return bad('Pick a service day')
    else out.serviceDueOn = b.serviceDueOn
  }
  if (b.serviceAssigneeId !== undefined) {
    if (b.serviceAssigneeId === null || b.serviceAssigneeId === '') out.serviceAssigneeId = null
    else if (!isUuid(b.serviceAssigneeId)) return bad('Pick who gets the service task')
    else out.serviceAssigneeId = b.serviceAssigneeId
  }
  return { ok: true, value: out }
}

/** The next service day after service was done on `servicedOn`: + every N days, or none for a one-off date. */
export function nextServiceDue(servicedOn: string, everyDays: number | null | undefined): string | null {
  return everyDays && everyDays > 0 ? addDaysYmd(servicedOn, everyDays) : null
}

/** When a schedule is set with "every N days" and no date, the first service is N days from today. */
export function firstServiceDue(today: string, everyDays: number | null | undefined, dueOn: string | null | undefined): string | null {
  if (dueOn) return dueOn
  return everyDays && everyDays > 0 ? addDaysYmd(today, everyDays) : null
}

/** Service is due (today or overdue) on the company's day. */
export const serviceIsDue = (dueOn: string | null | undefined, today: string): boolean => !!dueOn && dueOn <= today

/** The words on a service-due Task. Only the equipment's own name: no customer, address or note. */
export const serviceTaskBody = (name: string): string => `Service due: ${name}`.slice(0, 500)

/* ---- inventory ---------------------------------------------------------------------------------------------------------- */

export type InventoryInput = {
  name?: string
  unit?: string
  lowAt?: number | null
  reorderQty?: number | null
  defaultVendorId?: string | null
  notes?: string | null
  /** Create only: the starting count. A later change goes through the count writer (with history). */
  onHand?: number
}

export function parseInventoryInput(raw: unknown, opts: { create: boolean }): { ok: true; value: InventoryInput } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: InventoryInput = {}
  const name = optText(b.name, EQUIPMENT_NAME_MAX)
  if (name === 'bad') return bad(`Keep the name under ${EQUIPMENT_NAME_MAX} characters`)
  if (name === null || (name === undefined && opts.create)) return bad('Give it a name')
  if (name !== undefined) out.name = name
  const unit = optText(b.unit, INVENTORY_UNIT_MAX)
  if (unit === 'bad') return bad(`Keep the unit under ${INVENTORY_UNIT_MAX} characters`)
  if (unit === null) return bad('Say what you count it in (each, bag, box)')
  if (unit !== undefined) out.unit = unit
  else if (opts.create) out.unit = 'each'
  const low = parseCount(b.lowAt)
  if (low === 'bad') return bad('Low-stock level: a number, 0 or more')
  if (low !== undefined) out.lowAt = low
  const reorder = parseCount(b.reorderQty, { positive: true })
  if (reorder === 'bad') return bad('Order amount: a number above 0')
  if (reorder !== undefined) out.reorderQty = reorder
  if (b.defaultVendorId !== undefined) {
    if (b.defaultVendorId === null || b.defaultVendorId === '') out.defaultVendorId = null
    else if (!isUuid(b.defaultVendorId)) return bad('Pick a vendor from your list')
    else out.defaultVendorId = b.defaultVendorId
  }
  const notes = optText(b.notes, STOCK_NOTES_MAX)
  if (notes === 'bad') return bad(`Keep the notes under ${STOCK_NOTES_MAX} characters`)
  if (notes !== undefined) out.notes = notes
  if (opts.create) {
    const start = parseCount(b.onHand)
    if (start === 'bad') return bad('Count: a number, 0 or more')
    out.onHand = start ?? 0
  }
  return { ok: true, value: out }
}

/** Low stock = a level is set and the count is at or under it. */
export const isLowStock = (item: { onHand: number; lowAt: number | null }): boolean => item.lowAt !== null && item.onHand <= item.lowAt

/** How much a restock order asks for by default: the item's order amount, else back up to twice the low level (at least 1). */
export function defaultOrderQty(item: { onHand: number; lowAt: number | null; reorderQty: number | null }): number {
  if (item.reorderQty && item.reorderQty > 0) return item.reorderQty
  const want = Math.ceil((item.lowAt ?? 0) * 2 - item.onHand)
  return Math.max(1, want)
}

/** Same number? Counts arrive as numbers or numeric strings ("12.50"); compare as cents, never as text. */
export const sameCount = (a: unknown, b: unknown): boolean => {
  const x = Number(a)
  const y = Number(b)
  return Number.isFinite(x) && Number.isFinite(y) && Math.round(x * 100) === Math.round(y * 100)
}
