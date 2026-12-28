/**
 * Properties — database side (server only, service-role client through orgDb). The ONE app writer of `properties`
 * (Customer File → Properties via /api/customers/[id]/properties and /api/properties/[id]); the only other writers are
 * the SQL insert fill (`ensure_property`, migration 202611110010) and the backfill data fix. Who may call: the routes
 * check lib/customer-file/customer-access.ts first.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  PROPERTIES_NOT_READY,
  PROPERTY_COLUMNS,
  PROPERTY_COLUMNS_BASE,
  cleanPropertyInput,
  isPropertiesNotReadyError,
  type Property,
} from '@/lib/properties'
import { canonicalDevelopment, listDevelopmentsForCustomer, type Development } from '@/lib/developments-db'
import { orgDb } from '@/lib/supabase/org-db'

/**
 * The columns to read and write: with development / lot once migration 202611300160 is in, without before it, so shipping the
 * code first breaks nothing for any company. One probe per minute per server process; any answer but "column missing" counts as present.
 */
let lotColumns: { present: boolean; at: number } | null = null
async function propertyColumns(admin: SupabaseClient, orgId: string): Promise<{ cols: string; lots: boolean }> {
  if (!lotColumns || Date.now() - lotColumns.at > 60_000) {
    const { error } = await orgDb(admin, orgId).from('properties').select('community').limit(1)
    lotColumns = { present: !error || !(error.code === '42703' || error.code === 'PGRST204' || /community/.test(String(error.message ?? ''))), at: Date.now() }
  }
  return lotColumns.present ? { cols: PROPERTY_COLUMNS, lots: true } : { cols: PROPERTY_COLUMNS_BASE, lots: false }
}

export type PropertiesLoad = { ready: boolean; properties: Property[] }

function fromRow(row: Record<string, unknown>, showAccessNotes: boolean): Property {
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
  const cf = row.custom_fields
  return {
    id: String(row.id),
    customer_id: String(row.customer_id),
    label: (row.label as string | null) ?? null,
    community: (row.community as string | null) ?? null,
    lot: (row.lot as string | null) ?? null,
    address_line1: (row.address_line1 as string | null) ?? null,
    address_line2: (row.address_line2 as string | null) ?? null,
    city: (row.city as string | null) ?? null,
    state: (row.state as string | null) ?? null,
    zip: (row.zip as string | null) ?? null,
    address_text: String(row.address_text ?? ''),
    lat: num(row.lat),
    lng: num(row.lng),
    notes: (row.notes as string | null) ?? null,
    access_notes: showAccessNotes ? ((row.access_notes as string | null) ?? null) : null,
    active: row.active !== false,
    source: (row.source as Property['source']) ?? 'manual',
    custom_fields: cf && typeof cf === 'object' && !Array.isArray(cf) ? (cf as Record<string, unknown>) : {},
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  }
}

/** A customer's properties (active first, then by name/address). `ready: false` until the migration is applied. */
export async function loadCustomerProperties(
  admin: SupabaseClient,
  orgId: string,
  customerId: string,
  opts: { includeInactive?: boolean; accessNotes: boolean }
): Promise<PropertiesLoad> {
  const { cols } = await propertyColumns(admin, orgId)
  let q = orgDb(admin, orgId).from('properties').select(cols).eq('customer_id', customerId)
  if (!opts.includeInactive) q = q.eq('active', true)
  const { data, error } = await q
  if (error) {
    if (!isPropertiesNotReadyError(error)) console.error('[properties] load failed', error)
    return { ready: false, properties: [] }
  }
  const rows = ((data ?? []) as Record<string, unknown>[]).map((r) => fromRow(r, opts.accessNotes))
  rows.sort((a, b) => Number(b.active) - Number(a.active) || (a.label ?? a.address_text).localeCompare(b.label ?? b.address_text))
  return { ready: true, properties: rows }
}

/** One property of this company (any customer), or null. */
export async function loadProperty(admin: SupabaseClient, orgId: string, propertyId: string, accessNotes: boolean): Promise<Property | null> {
  if (typeof propertyId !== 'string' || !propertyId) return null
  const { cols } = await propertyColumns(admin, orgId)
  const { data, error } = await orgDb(admin, orgId).from('properties').select(cols).eq('id', propertyId).maybeSingle()
  if (error) {
    if (!isPropertiesNotReadyError(error)) console.error('[properties] load one failed', error)
    return null
  }
  return data ? fromRow(data as Record<string, unknown>, accessNotes) : null
}

/** A typed development becomes the company's existing spelling ("oak ridge " → "Oak Ridge"), so there are never two of one. */
export async function applyKnownDevelopment(admin: SupabaseClient, orgId: string, customerId: string, values: Record<string, unknown>, known?: readonly Development[]): Promise<void> {
  if (typeof values.community !== 'string') return
  // Matched against THIS customer's list (a builder's own developments), so another builder's spelling is never adopted.
  values.community = canonicalDevelopment(values.community, known ?? (await listDevelopmentsForCustomer(admin, orgId, customerId)))
}

const LOTS_NOT_READY = 'Developments and lots turn on once the database update for them is applied.'

export type PropertySave = { ok: true; property: Property } | { ok: false; status: number; error: string }

function saveError(error: { code?: string; message?: string }): PropertySave {
  if (error.code === '23505') return { ok: false, status: 409, error: 'This customer already has a property at that address (it may be marked no longer serviced — mark it Serviced again instead).' }
  if (isPropertiesNotReadyError(error)) return { ok: false, status: 503, error: PROPERTIES_NOT_READY }
  if (error.code === '23514') return { ok: false, status: 400, error: 'Check the address and try again' }
  console.error('[properties] save failed', error)
  return { ok: false, status: 500, error: 'Could not save the property' }
}

export async function createProperty(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  customerId: string,
  body: unknown,
  opts: { accessNotes: boolean; knownDevelopments?: readonly Development[] }
): Promise<PropertySave> {
  const clean = cleanPropertyInput(body, 'create')
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  const values = { ...clean.value }
  // Someone who may not see access notes may not write them either.
  if (!opts.accessNotes) delete values.access_notes
  const { cols, lots } = await propertyColumns(admin, orgId)
  if (!lots && ('community' in values || 'lot' in values)) return { ok: false, status: 503, error: LOTS_NOT_READY }
  await applyKnownDevelopment(admin, orgId, customerId, values, opts.knownDevelopments)
  const { data, error } = await orgDb(admin, orgId)
    .from('properties')
    .insert({ ...values, customer_id: customerId, source: 'manual', active: true, created_by: userId, updated_by: userId })
    .select(cols)
    .single()
  if (error) return saveError(error)
  return { ok: true, property: fromRow(data as Record<string, unknown>, opts.accessNotes) }
}

export async function updateProperty(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  existing: Property,
  body: unknown,
  opts: { accessNotes: boolean; knownDevelopments?: readonly Development[] }
): Promise<PropertySave> {
  const clean = cleanPropertyInput(body, 'edit', existing)
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  const values = { ...clean.value }
  if (!opts.accessNotes) delete values.access_notes
  if (Object.keys(values).length === 0) return { ok: false, status: 400, error: 'Nothing to save' }
  const { cols, lots } = await propertyColumns(admin, orgId)
  if (!lots && ('community' in values || 'lot' in values)) return { ok: false, status: 503, error: LOTS_NOT_READY }
  await applyKnownDevelopment(admin, orgId, existing.customer_id, values, opts.knownDevelopments)
  const { data, error } = await orgDb(admin, orgId)
    .from('properties')
    .update({ ...values, updated_by: userId })
    .eq('id', existing.id)
    .eq('customer_id', existing.customer_id)
    .select(cols)
    .maybeSingle()
  if (error) return saveError(error)
  if (!data) return { ok: false, status: 404, error: 'Not found' }
  return { ok: true, property: fromRow(data as Record<string, unknown>, opts.accessNotes) }
}

/**
 * A property brought over from another system (Move from Jobber). Same input rules as the Customer File (`cleanPropertyInput`),
 * `source 'import'` + the old system's id. `existingId` = the customer already has a property at this address (the
 * database's one same-address rule said so): nothing is written and that property is used.
 */
export async function insertImportedProperty(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  customerId: string,
  input: Record<string, unknown>,
  extra: { custom_fields: Record<string, unknown>; import_source: 'jobber'; import_source_id: string }
): Promise<{ ok: true; property: Record<string, unknown> } | { ok: true; existingId: string } | { ok: false; error: string }> {
  const clean = cleanPropertyInput(input, 'create')
  if (!clean.ok) return { ok: false, error: clean.error }
  const db = orgDb(admin, orgId)
  const { data, error } = await db
    .from('properties')
    .insert({ ...clean.value, ...extra, customer_id: customerId, source: 'import', active: true, created_by: userId, updated_by: userId })
    .select('id, label, address_line1, address_line2, city, state, zip, address_text, custom_fields, import_source, import_source_id')
    .single()
  if (!error && data) return { ok: true, property: data as Record<string, unknown> }
  if (error?.code === '23505') {
    // Same address for this customer (or this Jobber id already imported): find the row the unique key points at.
    const { data: bySource } = await db.from('properties').select('id').eq('import_source', extra.import_source).eq('import_source_id', extra.import_source_id).maybeSingle()
    if (bySource) return { ok: true, existingId: String((bySource as { id: string }).id) }
    const { data: keys } = await admin.rpc('property_address_keys', { p: [String(clean.value.address_text ?? '')] })
    const key = Array.isArray(keys) ? (keys[0] as string) : ''
    const { data: same } = await db.from('properties').select('id').eq('customer_id', customerId).eq('address_key', key).maybeSingle()
    if (same) return { ok: true, existingId: String((same as { id: string }).id) }
  }
  return { ok: false, error: error?.message ?? 'Could not save the property' }
}

/**
 * Gate / access notes per property id, for screens only job-board people reach (the Schedule; field roles never do).
 * A failed read = no notes shown (logged), never a failed board.
 */
export async function loadAccessNotes(admin: SupabaseClient, orgId: string, propertyIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = Array.from(new Set(propertyIds.filter((x): x is string => !!x)))
  const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, (i + 1) * 100))
  const reads = await Promise.all(chunks.map((chunk) => orgDb(admin, orgId).from('properties').select('id, access_notes').in('id', chunk)))
  for (const { data, error } of reads) {
    if (error) {
      console.error('[properties] access notes read failed', error)
      continue
    }
    for (const p of (data ?? []) as Array<{ id: string; access_notes: string | null }>) if (p.access_notes?.trim()) out.set(p.id, p.access_notes.trim())
  }
  return out
}
