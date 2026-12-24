/**
 * Measure yard — server side: who may measure for what, the company settings, and the ONE writer of `area_measurements`.
 * (Pure rules: lib/area-measure.ts. Migration 202611230040, not applied until an owner does it.)
 *
 * Access: a measurement hangs off a customer, a property, a deal (opportunity) or a lead. A person may READ / WRITE it when
 * they may open that record (the same rules as the Customer File: `resolveCustomerAccess`, `canOpenDeal`), and may WRITE only
 * when they are not a field role (setters, canvassers, inside sales). A reference that is not this company's is "not found".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  AREA_MEASURE_SETTINGS_KEY,
  computeTotals,
  resolveAreaMeasureSettings,
  type AreaMeasureSettings,
  type AreaShape,
  type AreaTotals,
} from '@/lib/area-measure'
import { GUTTER_SETTINGS_KEY, gutterFromRow, resolveGutterSettings, type GutterMeasurement, type GutterRun, type GutterSettings, type GutterTotals } from '@/lib/gutter-measure'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { orgDb } from '@/lib/supabase/org-db'
import { canOpenDeal } from '@/lib/threads/api'
import { loadDeal } from '@/lib/threads/get-thread'
import { isFieldRole, seesCompanyRecords, type ThreadViewer } from '@/lib/threads/visibility'

export type AreaMeasureRefs = {
  customerId?: string | null
  propertyId?: string | null
  opportunityId?: string | null
  leadId?: string | null
}

/** What a measurement is attached to, after every reference was checked against the viewer's company and permissions. */
export type AreaMeasureTarget = {
  customerId: string | null
  propertyId: string | null
  opportunityId: string | null
  leadId: string | null
  /** Where the map opens when the person typed nothing: property, deal, lead, then customer address. */
  address: string | null
  lat: number | null
  lng: number | null
  canWrite: boolean
}

export type TargetResult = { ok: true; target: AreaMeasureTarget } | { ok: false; status: 400 | 403 | 404; error: string }

const NOT_FOUND = { ok: false, status: 404, error: 'Not found' } as const

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64

/** Pure: may this viewer save a measurement at all (not a field role)? */
export function canWriteAreaMeasure(viewer: ThreadViewer): boolean {
  return !isFieldRole(viewer)
}

const toNum = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/**
 * Check every reference and say what the viewer may do with it. Unknown / other-company / not-yours = 404 (existence is
 * not leaked). Nothing given = 400. The deal's own customer and lead fill in what was not passed; a passed id that
 * disagrees with the deal is a 400.
 */
export async function resolveAreaMeasureTarget(admin: SupabaseClient, viewer: ThreadViewer, refs: AreaMeasureRefs): Promise<TargetResult> {
  const ids = [refs.customerId, refs.propertyId, refs.opportunityId, refs.leadId]
  if (ids.some((v) => v !== undefined && v !== null && v !== '' && !isId(v))) return { ok: false, status: 400, error: 'Bad reference' }
  let customerId = refs.customerId || null
  let propertyId = refs.propertyId || null
  let opportunityId = refs.opportunityId || null
  let leadId = refs.leadId || null
  if (!customerId && !propertyId && !opportunityId && !leadId) return { ok: false, status: 400, error: 'Open the measure tool from a customer, deal or lead to save' }
  const db = orgDb(admin, viewer.orgId)
  let address: string | null = null
  let lat: number | null = null
  let lng: number | null = null
  let canRead = true
  let dealLeadId: string | null = null
  let leadCustomerId: string | null = null

  if (opportunityId) {
    const deal = await loadDeal(admin, viewer.orgId, opportunityId, viewer.categoryScope)
    if (!deal || !canOpenDeal(viewer, deal)) return NOT_FOUND
    if (customerId && deal.customer_id && customerId !== deal.customer_id) return { ok: false, status: 400, error: 'That deal belongs to another customer' }
    if (leadId && deal.lead_id && leadId !== deal.lead_id) return { ok: false, status: 400, error: 'That deal belongs to another lead' }
    dealLeadId = deal.lead_id
    customerId = customerId ?? deal.customer_id
    leadId = leadId ?? deal.lead_id
    address = deal.address_text
  }

  if (propertyId) {
    const { data: p } = await db.from('properties').select('id, customer_id, address_text, lat, lng, active').eq('id', propertyId).maybeSingle()
    if (!p) return NOT_FOUND
    if (customerId && p.customer_id !== customerId) return NOT_FOUND
    customerId = customerId ?? (p.customer_id as string)
    // A property's own address and pin beat the deal's (a customer can have many properties).
    address = (p.address_text as string | null) ?? address
    lat = toNum(p.lat)
    lng = toNum(p.lng)
  }

  if (customerId) {
    const access = await resolveCustomerAccess(admin, viewer, customerId)
    if (!access?.read) return NOT_FOUND
    if (!address) {
      const { data: c } = await db.from('customers').select('address_text').eq('id', customerId).maybeSingle()
      address = (c?.address_text as string | null) ?? null
    }
  }

  if (leadId) {
    const { data: lead } = await db.from('leads').select('id, owner_user_id, customer_id, address_text, lat, lng').eq('id', leadId).maybeSingle()
    if (!lead) return NOT_FOUND
    // A lead is readable by the people who see the whole company, its owner, or anyone who may open the deal it belongs to.
    // Access to a customer does NOT open that customer's other leads: a lead named beside a customer must be the viewer's own.
    const companyWide = seesCompanyRecords(viewer)
    const viaDeal = !!opportunityId && dealLeadId === leadId
    if (!companyWide && lead.owner_user_id !== viewer.userId && !viaDeal) canRead = false
    leadCustomerId = (lead.customer_id as string | null) ?? null
    if (!address) address = (lead.address_text as string | null) ?? null
    if (lat === null) lat = toNum(lead.lat)
    if (lng === null) lng = toNum(lead.lng)
  }
  if (!canRead) return NOT_FOUND
  // A lead named beside a customer must be that customer's (a lead the deal itself points at is already consistent).
  // Checked only once the viewer may see the lead, so a lead id they cannot open is not confirmed to exist.
  if (leadId && customerId && !(opportunityId && dealLeadId === leadId) && leadCustomerId !== customerId) {
    return { ok: false, status: 400, error: 'That lead belongs to another customer' }
  }

  return { ok: true, target: { customerId, propertyId, opportunityId, leadId, address, lat, lng, canWrite: canWriteAreaMeasure(viewer) } }
}

// ---- settings ----
export async function loadAreaMeasureSettings(admin: SupabaseClient, orgId: string): Promise<AreaMeasureSettings> {
  const { data } = await admin.from('orgs').select(`stored:settings->${AREA_MEASURE_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  return resolveAreaMeasureSettings((data as { stored?: unknown } | null)?.stored)
}

/** The ONE writer of the company's materials settings (owners only — the route checks): a per-key merge at path ['areaMeasure']. */
export async function saveAreaMeasureSettings(admin: SupabaseClient, orgId: string, patch: Partial<AreaMeasureSettings>): Promise<{ error: string | null }> {
  return mergeOrgSettings(admin, orgId, { ...patch }, { path: [AREA_MEASURE_SETTINGS_KEY] })
}

// ---- measurements ----
export type AreaMeasurementRow = {
  id: string
  customer_id: string | null
  property_id: string | null
  opportunity_id: string | null
  lead_id: string | null
  address_text: string | null
  lat: number | null
  lng: number | null
  shapes: AreaShape[]
  lawn_sqft: number
  bed_sqft: number
  cutout_sqft: number
  line_feet: number
  totals: AreaTotals | Record<string, never>
  settings: Partial<AreaMeasureSettings>
  created_by: string | null
  created_at: string
}

const COLUMNS = 'id, customer_id, property_id, opportunity_id, lead_id, address_text, lat, lng, shapes, lawn_sqft, bed_sqft, cutout_sqft, line_feet, totals, settings, created_by, created_at'

function asRow(r: Record<string, unknown>): AreaMeasurementRow {
  const n = (v: unknown) => toNum(v) ?? 0
  return {
    ...(r as unknown as AreaMeasurementRow),
    lat: toNum(r.lat),
    lng: toNum(r.lng),
    lawn_sqft: n(r.lawn_sqft),
    bed_sqft: n(r.bed_sqft),
    cutout_sqft: n(r.cutout_sqft),
    line_feet: n(r.line_feet),
  }
}

/** Is the "table not there yet" error (migration not applied)? Then screens show nothing and the save says so. */
export function isAreaMeasureNotReady(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  const message = error.message ?? ''
  return error.code === '42P01' || error.code === 'PGRST205' || (/area_measurements/.test(message) && /does not exist|schema cache/.test(message))
}

export const AREA_MEASURE_NOT_READY = 'Measure yard needs a database update first. Nothing was saved.'

/** What a row holds. Yard and gutter shapes never share a row (lib/gutter-measure.ts). */
export type MeasurementKind = 'yard' | 'gutter'

/** The kind filter, applied INSIDE the query: a caller that asks for one row must get the newest of its own kind. */
function ofKind<Q>(query: Q, kind: MeasurementKind): Q {
  const q = query as unknown as { is(c: string, v: null): Q; not(c: string, op: string, v: null): Q }
  return kind === 'yard' ? q.is('totals->gutter', null) : q.not('totals->gutter', 'is', null)
}

/**
 * THE loader: every measurement of a property / customer / deal / lead, newest first (history included). Pass the refs that
 * `resolveAreaMeasureTarget` returned.
 * - A property's list is that property's.
 * - A customer's list is everything hanging off the customer: rows saved against the customer, against any of the
 *   customer's leads or deals (a measurement taken on the lead BEFORE it became a customer still shows after conversion),
 *   and its properties' rows (they carry the customer id too).
 * - A deal or a lead with no customer yet lists its own.
 */
export async function loadAreaMeasurements(
  admin: SupabaseClient,
  orgId: string,
  where: { customerId?: string | null; propertyId?: string | null; opportunityId?: string | null; leadId?: string | null },
  limit = 50,
  kind: MeasurementKind = 'yard'
): Promise<{ ready: boolean; rows: AreaMeasurementRow[] }> {
  const db = orgDb(admin, orgId)
  const cap = Math.min(Math.max(limit, 1), 200)
  const base = () => ofKind(db.from('area_measurements').select(COLUMNS), kind).order('created_at', { ascending: false }).limit(cap)
  // One or more "who it hangs off" queries, merged below.
  const queries: Array<PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>> = []
  if (where.propertyId) queries.push(base().eq('property_id', where.propertyId))
  else if (where.customerId) {
    const [{ data: leads }, { data: deals }] = await Promise.all([
      db.from('leads').select('id').eq('customer_id', where.customerId).limit(500),
      db.from('opportunities').select('id, lead_id').eq('customer_id', where.customerId).limit(500),
    ])
    const dealRows = (deals ?? []) as Array<{ id: string; lead_id: string | null }>
    // A lead's measurement belongs to the customer once the lead became a deal of theirs (leads.customer_id is often blank).
    const leadIds = Array.from(new Set([...((leads ?? []) as Array<{ id: string }>).map((r) => r.id), ...dealRows.map((d) => d.lead_id).filter((v): v is string => Boolean(v))]))
    const dealIds = dealRows.map((r) => r.id)
    queries.push(base().eq('customer_id', where.customerId))
    if (leadIds.length) queries.push(base().in('lead_id', leadIds))
    if (dealIds.length) queries.push(base().in('opportunity_id', dealIds))
  } else if (where.opportunityId) {
    queries.push(base().eq('opportunity_id', where.opportunityId))
    // …and what was measured on the lead before it became this deal.
    const { data: deal } = await db.from('opportunities').select('lead_id').eq('id', where.opportunityId).maybeSingle()
    const dealLead = (deal as { lead_id: string | null } | null)?.lead_id
    if (dealLead) queries.push(base().eq('lead_id', dealLead))
  }
  else if (where.leadId) queries.push(base().eq('lead_id', where.leadId))
  else return { ready: true, rows: [] }
  const results = await Promise.all(queries)
  const byId = new Map<string, AreaMeasurementRow>()
  for (const { data, error } of results) {
    if (error) {
      if (isAreaMeasureNotReady(error)) return { ready: false, rows: [] }
      throw new Error(error.message)
    }
    for (const r of (data ?? []) as Array<Record<string, unknown>>) byId.set(r.id as string, asRow(r))
  }
  const rows = Array.from(byId.values()).sort((x, y) => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : x.id < y.id ? 1 : -1))
  return { ready: true, rows: rows.slice(0, cap) }
}

/**
 * The gutter measurement that belongs to ONE deal: saved on this deal, or on its lead before the deal existed (no deal id).
 * Never a row saved on another deal that shares the lead or the customer. The quote, the deal page and the crew view all read this.
 */
export async function loadDealGutter(admin: SupabaseClient, orgId: string, dealId: string, leadId: string | null): Promise<GutterMeasurement | null> {
  const db = orgDb(admin, orgId)
  const base = () => ofKind(db.from('area_measurements').select(COLUMNS), 'gutter')
  const newest = { ascending: false }
  const results = await Promise.all([
    base().eq('opportunity_id', dealId).order('created_at', newest).limit(1),
    ...(leadId ? [base().eq('lead_id', leadId).is('opportunity_id', null).order('created_at', newest).limit(1)] : []),
  ])
  const found: AreaMeasurementRow[] = []
  for (const { data, error } of results) {
    if (error) {
      if (isAreaMeasureNotReady(error)) return null
      throw new Error(error.message)
    }
    found.push(...((data ?? []) as Array<Record<string, unknown>>).map(asRow))
  }
  found.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  return found[0] ? gutterFromRow(found[0]) : null
}

/**
 * The house numbers a quote needs (wall sq ft for per-sq-ft items, eaves ft for linear-foot items; both "est."), PER PROPERTY.
 * For each property (rows with no property are one group of their own) the NEWEST row decides: if it has a house outline the numbers
 * are that row's; if it does not (the house was removed in a later measurement) that property has none. Properties are never mixed.
 * Rows are newest first (what `loadAreaMeasurements` returns). Rows saved before house outlines count as "no house".
 */
export type LatestHouse = { measurementId: string; measuredAt: string; propertyId: string | null; wallSqft: number; eavesFt: number; perimeterFt: number; stories: number[] }
export function latestHousesByProperty(rows: readonly AreaMeasurementRow[]): { groups: number; houses: LatestHouse[] } {
  const seen = new Set<string | null>()
  const houses: LatestHouse[] = []
  for (const r of rows) {
    if (seen.has(r.property_id)) continue
    seen.add(r.property_id)
    const h = (r.totals as Partial<AreaTotals>).house
    if (h && typeof h.wallSqft === 'number' && h.count > 0) {
      houses.push({ measurementId: r.id, measuredAt: r.created_at, propertyId: r.property_id, wallSqft: h.wallSqft, eavesFt: h.eavesFt, perimeterFt: h.perimeterFt, stories: h.stories })
    }
  }
  return { groups: seen.size, houses }
}

/** The one house for a query: a property's own, or the only property in the list; null when none, or when several properties are listed (use the per-property list). */
export function latestHouseFromRows(rows: readonly AreaMeasurementRow[]): LatestHouse | null {
  const { groups, houses } = latestHousesByProperty(rows)
  return groups === 1 ? houses[0] ?? null : null
}

export type SaveInput = {
  target: AreaMeasureTarget
  shapes: AreaShape[]
  address: string | null
  lat: number | null
  lng: number | null
  createdBy: string
}

type SaveResult = { ok: true; row: AreaMeasurementRow } | { ok: false; status: 500 | 503; error: string }

/** The ONE insert into `area_measurements`: every save is a NEW row (older ones are kept). */
async function insertMeasurement(
  admin: SupabaseClient,
  orgId: string,
  input: Omit<SaveInput, 'shapes'>,
  values: Record<string, unknown>
): Promise<SaveResult> {
  const t = input.target
  const { data, error } = await orgDb(admin, orgId)
    .from('area_measurements')
    .insert({
      customer_id: t.customerId,
      property_id: t.propertyId,
      opportunity_id: t.opportunityId,
      lead_id: t.leadId,
      address_text: input.address ? input.address.slice(0, 500) : null,
      lat: input.lat,
      lng: input.lng,
      created_by: input.createdBy,
      ...values,
    })
    .select(COLUMNS)
    .single()
  if (error || !data) {
    if (isAreaMeasureNotReady(error)) return { ok: false, status: 503, error: AREA_MEASURE_NOT_READY }
    return { ok: false, status: 500, error: 'Could not save the measurement' }
  }
  return { ok: true, row: asRow(data as Record<string, unknown>) }
}

/**
 * Save a yard measurement. Totals are recomputed here from the shapes with the company's own settings — never taken from
 * the request.
 */
export async function saveAreaMeasurement(admin: SupabaseClient, orgId: string, input: SaveInput): Promise<SaveResult> {
  const settings = await loadAreaMeasureSettings(admin, orgId)
  const totals = computeTotals(input.shapes, settings)
  return insertMeasurement(admin, orgId, input, {
    shapes: input.shapes,
    lawn_sqft: totals.lawnSqft,
    bed_sqft: totals.bedSqft,
    cutout_sqft: totals.cutoutSqft,
    line_feet: totals.lineFeet,
    totals,
    settings,
  })
}

/** Save a gutter measurement: runs and totals already measured here by `parseGutterInput`. The yard columns stay 0. */
export async function saveGutterMeasurement(
  admin: SupabaseClient,
  orgId: string,
  input: Omit<SaveInput, 'shapes'> & { runs: GutterRun[]; totals: GutterTotals; settings: GutterSettings }
): Promise<SaveResult> {
  return insertMeasurement(admin, orgId, input, {
    shapes: input.runs,
    totals: { gutter: input.totals },
    settings: { downspoutSpacingFt: input.settings.downspoutSpacingFt },
  })
}

// ---- gutter company settings: the price book item the quote uses and the downspout spacing ----
export async function loadGutterSettings(admin: SupabaseClient, orgId: string): Promise<GutterSettings> {
  const { data } = await admin.from('orgs').select(`stored:settings->${GUTTER_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  return resolveGutterSettings((data as { stored?: unknown } | null)?.stored)
}

/** The ONE writer of the gutter settings (owners only — the route checks): a per-key merge at path ['gutterMeasure']. */
export async function saveGutterSettings(admin: SupabaseClient, orgId: string, patch: Partial<GutterSettings>): Promise<{ error: string | null }> {
  return mergeOrgSettings(admin, orgId, { ...patch }, { path: [GUTTER_SETTINGS_KEY] })
}
