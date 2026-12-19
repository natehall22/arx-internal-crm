/**
 * Price lists, server side (rules are pure in lib/price-list.ts). Every read is company-scoped through orgDb.
 * Works before migration 202611220030: a missing column simply reads as "none" (no pointers, no options).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { developmentKey } from '@/lib/properties'
import { listDevelopments } from '@/lib/developments-db'
import {
  cleanKitComponents,
  cleanPositiveNumber,
  cleanQuantityBreaks,
  cleanSmallOrder,
  readPriceOptions,
  readQuantityBreaks,
  resolveLinePrice,
  resolvePriceList,
  freezeSmallOrderRules,
  overridesOf,
  readSmallOrderOverride,
  type FrozenSmallOrderRules,
  smallOrderCharges,
  smallOrderQuoteLine,
  stampPriceOptions,
  type PriceListRef,
} from '@/lib/price-list'

export type PriceList = PriceListRef & { name: string; is_default: boolean; retired_at?: string | null }

/**
 * The company's price lists, default first. A company with none gets []. A retired list (migration 202612010140) is left
 * out unless `includeRetired`; before the migration no list is retired.
 */
export async function loadPriceLists(admin: SupabaseClient, orgId: string, opts: { includeRetired?: boolean } = {}): Promise<PriceList[]> {
  const db = orgDb(admin, orgId)
  let res = await db.from('pricebooks').select('id, name, is_default, retired_at').order('is_default', { ascending: false }).order('name')
  if (res.error && isMissingColumn(res.error, 'retired_at')) {
    res = await db.from('pricebooks').select('id, name, is_default').order('is_default', { ascending: false }).order('name')
  }
  const rows = ((res.data ?? []) as Array<{ id: string; name: string | null; is_default: boolean | null; retired_at?: string | null }>).map((r) => ({
    id: r.id,
    name: r.name || 'Price list',
    is_default: r.is_default === true,
    retired_at: r.retired_at ?? null,
  }))
  return opts.includeRetired ? rows : rows.filter((l) => !l.retired_at)
}

/** A customer's own list pointer (null when none, or before the migration). */
export async function loadCustomerPriceListId(admin: SupabaseClient, orgId: string, customerId: string | null | undefined): Promise<string | null> {
  if (!customerId) return null
  const { data, error } = await orgDb(admin, orgId).from('customers').select('pricebook_id').eq('id', customerId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'pricebook_id')) return null
    throw new Error(`price list: read customer: ${error.message}`)
  }
  return ((data as { pricebook_id?: string | null } | null)?.pricebook_id) ?? null
}

// ---------------------------------------------------------------------------------------------------------------------
// Development price lists (migration 202612190010, NOT applied until the owner approves): a builder prices by community,
// so ONE row per (company, builder, development) names the list the builder's lots there use. It beats the builder's own
// list everywhere a lot is priced (lot work, quotes on a deal for the lot, the AI draft_quote, lot-work invoices). Before
// the migration every read answers "none" (the customer's list applies, exactly as before) and says so once in the log.
// ---------------------------------------------------------------------------------------------------------------------

let devListTableMissingLogged = false
/** Test hook: the "logged once" note is per process. */
export function resetDevelopmentListLogForTests() {
  devListTableMissingLogged = false
}

function noteDevListTableMissing() {
  if (devListTableMissingLogged) return
  devListTableMissingLogged = true
  console.warn('[price-list] development_price_lists is not there yet (migration 202612190010): lots use the customer\'s price list')
}

/** The list set for a builder's development (null when none, or before the migration). Any other read error throws (a quote never silently prices from the wrong list). */
export async function loadDevelopmentPriceListId(admin: SupabaseClient, orgId: string, input: { customerId: string | null | undefined; community: string | null | undefined }): Promise<string | null> {
  const key = developmentKey(input.community)
  if (!input.customerId || !key) return null
  const { data, error } = await orgDb(admin, orgId).from('development_price_lists').select('pricebook_id').eq('customer_id', input.customerId).eq('community_key', key).maybeSingle()
  if (error) {
    if (isMissingTable(error)) {
      noteDevListTableMissing()
      return null
    }
    throw new Error(`price list: read development list: ${error.message}`)
  }
  return ((data as { pricebook_id?: string | null } | null)?.pricebook_id) ?? null
}

/**
 * The development list for a lot (a property with a development name). Only when the lot belongs to the customer being
 * priced: a deal for one customer at another customer's lot never borrows that builder's list. null = none.
 */
export async function loadLotPriceListId(admin: SupabaseClient, orgId: string, input: { propertyId: string | null | undefined; customerId?: string | null }): Promise<string | null> {
  if (!input.propertyId) return null
  const { data, error } = await orgDb(admin, orgId).from('properties').select('customer_id, community').eq('id', input.propertyId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'community')) return null
    throw new Error(`price list: read lot: ${error.message}`)
  }
  const p = data as { customer_id?: string | null; community?: string | null } | null
  if (!p || !p.customer_id || !developmentKey(p.community)) return null
  if (input.customerId && input.customerId !== p.customer_id) return null
  return loadDevelopmentPriceListId(admin, orgId, { customerId: p.customer_id, community: p.community })
}

/** Every development list of the company (or one builder), keyed `customerId|developmentKey` (the agreement key's shape). Before the migration: `ready: false`, none. */
export async function loadDevelopmentPriceLists(admin: SupabaseClient, orgId: string, customerId?: string): Promise<{ ready: boolean; byKey: Map<string, string> }> {
  let q = orgDb(admin, orgId).from('development_price_lists').select('customer_id, community_key, pricebook_id')
  if (customerId) q = q.eq('customer_id', customerId)
  const { data, error } = await q.limit(5000)
  if (error) {
    if (isMissingTable(error)) {
      noteDevListTableMissing()
      return { ready: false, byKey: new Map() }
    }
    throw new Error(`price list: read development lists: ${error.message}`)
  }
  const byKey = new Map<string, string>()
  for (const r of (data ?? []) as Array<{ customer_id: string; community_key: string; pricebook_id: string }>) byKey.set(`${r.customer_id}|${r.community_key}`, r.pricebook_id)
  return { ready: true, byKey }
}

export const DEVELOPMENT_LIST_NOT_READY = 'Development price lists need a database update first (migration 202612190010). Nothing was saved.'

/**
 * THE one writer of a development's price list (the board's picker calls it; any future AI tool must call it too). Sets the list
 * a builder's lots in one development price from, or clears it (null = the builder's own list). The caller checks WHO (owners and
 * admins, `canSetDevelopmentPriceList`); this checks WHAT: the builder has active lots in that development, and the list is
 * one of THIS company's own and not retired (unless it is the one already set). Two taps write the same row (unique key + upsert).
 */
export async function setDevelopmentPriceList(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  input: { customerId: string; development: string; pricebookId: string | null }
): Promise<{ ok: true; pricebookId: string | null } | { ok: false; status: number; error: string }> {
  const key = developmentKey(input.development)
  if (!input.customerId || !key) return { ok: false, status: 400, error: 'Pick a builder and a development' }
  if (key.length > 120) return { ok: false, status: 400, error: 'That development name is too long (up to 120 characters)' }
  const dev = (await listDevelopments(admin, orgId, input.customerId)).find((d) => d.key === key)
  if (!dev) return { ok: false, status: 404, error: 'This builder has no lots in that development' }
  const db = orgDb(admin, orgId)
  const cur = await db.from('development_price_lists').select('pricebook_id').eq('customer_id', input.customerId).eq('community_key', key).maybeSingle()
  if (cur.error) return isMissingTable(cur.error) ? { ok: false, status: 409, error: DEVELOPMENT_LIST_NOT_READY } : { ok: false, status: 500, error: 'Could not read the development’s price list' }
  const current = ((cur.data as { pricebook_id?: string | null } | null)?.pricebook_id) ?? null
  if (input.pricebookId === null) {
    if (!current) return { ok: true, pricebookId: null }
    const { error } = await db.from('development_price_lists').delete().eq('customer_id', input.customerId).eq('community_key', key)
    if (error) return { ok: false, status: 500, error: 'Could not save' }
    return { ok: true, pricebookId: null }
  }
  // Stored names are capped at 120 by the table; a longer stored spelling (should not exist) is refused in words, never a 500.
  if (dev.name.length > 120) return { ok: false, status: 400, error: 'That development name is too long (up to 120 characters)' }
  const listId = await ownListIdOrNull(admin, orgId, input.pricebookId, { keep: current })
  if (!listId) return { ok: false, status: 400, error: 'That price list does not exist or is retired' }
  if (listId === current) return { ok: true, pricebookId: listId }
  const { error } = await db
    .from('development_price_lists')
    .upsert({ customer_id: input.customerId, community: dev.name, community_key: key, pricebook_id: listId, set_by: userId, updated_at: new Date().toISOString() }, { onConflict: 'org_id,customer_id,community_key' })
  if (error) return isMissingTable(error) ? { ok: false, status: 409, error: DEVELOPMENT_LIST_NOT_READY } : { ok: false, status: 500, error: 'Could not save' }
  return { ok: true, pricebookId: listId }
}

/**
 * The list a quote uses: the quote's own, else the lot's development list (`propertyId`: the deal's / job's lot), else the
 * customer's, else the default. A RETIRED list a quote, development or customer already points at is still honoured (and kept
 * in the picker so it shows); retiring only stops it being offered to anything new.
 */
export async function resolveQuotePriceList(
  admin: SupabaseClient,
  orgId: string,
  input: { quoteListId?: string | null; customerId?: string | null; propertyId?: string | null }
) {
  const [all, customerListId, developmentListId] = await Promise.all([
    loadPriceLists(admin, orgId, { includeRetired: true }),
    loadCustomerPriceListId(admin, orgId, input.customerId),
    loadLotPriceListId(admin, orgId, { propertyId: input.propertyId, customerId: input.customerId }),
  ])
  const active = all.filter((l) => !l.retired_at)
  const kept = (l: PriceList) => !l.retired_at || l.id === input.quoteListId || l.id === customerListId || l.id === developmentListId
  const resolved = resolvePriceList({ quoteListId: input.quoteListId, developmentListId, customerListId, lists: all.filter(kept) })
  const keptRetired = all.find((l) => l.retired_at && l.id === resolved.id)
  /** `listCount` counts retired lists too: a company that ever kept two lists still filters items by list. */
  return { lists: keptRetired ? [...active, keptRetired] : active, listCount: all.length, ...resolved }
}

/**
 * A list id from a request is kept only when it is one of THIS company's lists. A retired list is refused (nothing new goes
 * on it) unless `allowRetired`, or it is the one the record already has (`keep`).
 */
export async function ownListIdOrNull(
  admin: SupabaseClient,
  orgId: string,
  id: unknown,
  opts: { allowRetired?: boolean; keep?: string | null } = {}
): Promise<string | null> {
  if (typeof id !== 'string' || !id) return null
  const lists = await loadPriceLists(admin, orgId, { includeRetired: true })
  const found = lists.find((l) => l.id === id)
  if (!found) return null
  if (found.retired_at && !opts.allowRetired && opts.keep !== id) return null
  return found.id
}

/** The price book could not be read while pricing a quote save: the save is refused, nothing is stored. */
export class PriceBookReadError extends Error {
  constructor(message: string) {
    super(message)
    Object.setPrototypeOf(this, PriceBookReadError.prototype)
  }
}
export const PRICE_BOOK_READ_MESSAGE = 'Could not read your price book, so nothing was saved. Try again.'

type PricingItemRow = { id: string; name?: string | null; unit_price?: number | string | null; price_options?: unknown; quantity_breaks?: unknown; small_order?: unknown; is_taxable?: boolean | null }

/** The price-book rows a quote's lines point at (this company's only). Columns the migration has not added yet simply read as missing. */
async function loadPricingItems(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, PricingItemRow>> {
  const byId = new Map<string, PricingItemRow>()
  if (!ids.length) return byId
  const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('*').in('id', ids)
  if (error) throw new PriceBookReadError(`price list: read items: ${error.message}`)
  for (const r of (data ?? []) as PricingItemRow[]) byId.set(r.id, r)
  return byId
}

const roundMoney = (n: number) => Math.round(n * 100) / 100

/**
 * Quote lines about to be saved, priced by the price book — THE server step of the one price rule (lib/price-list.ts):
 *  1. the stored size option name / price come from the price book, never from the browser;
 *  2. a line that FOLLOWS the list (`price_list_follow`: the rep did not type another price) of an item with quantity breaks gets
 *     the price book's own price for its quantity (a stale screen cannot save an old tier); a typed price is kept, as it always was;
 *  3. any automatic small-order line the browser sent is dropped and rebuilt from the price book (one per item whose total quantity
 *     is below its limit).
 * `adjusted` = the server changed a price or added / removed an automatic line, so the caller must recompute the quote's money.
 * A quote whose items have none of these rules comes back byte-for-byte as before (adjusted = false).
 */
export async function priceQuoteLines<T extends Record<string, unknown>>(admin: SupabaseClient, orgId: string, lines: readonly T[], opts: { /** Edits to small-order charges typed on this save, by price-book item id: `{ price, reason }` sets this quote's own amount, `null` goes back to the price book's; an item left out keeps what the stored quote already had. */ smallOrderEdits?: Record<string, unknown> | null; /** The rules already frozen on the stored quote (a re-save keeps its edits). */ storedRules?: FrozenSmallOrderRules; /** Stamp each price-book line with the price book's own unit price (`list_price`) — only when the price lock is on. */ withList?: boolean } = {}): Promise<{ lines: Array<T & Record<string, unknown>>; adjusted: boolean; /** The small-order rules frozen onto the quote (see freezeSmallOrderRules). */ smallOrderRules: FrozenSmallOrderRules }> {
  const ids = Array.from(new Set(lines.filter((l) => typeof l.pricebook_item_id === 'string' && l.pricebook_item_id).map((l) => l.pricebook_item_id as string)))
  // A price book that cannot be read FAILS the save (the caller answers 503): keeping the browser's prices would silently drop or keep a
  // small-order charge the price book may say otherwise about.
  const items = await loadPricingItems(admin, orgId, ids)
  // A browser never names the price book's price or an automatic-line marker: both are the server's to write (the price lock judges against them).
  const clean = lines.map((l) => {
    const { list_price: _list, ...rest } = l as Record<string, unknown>
    if (rest.auto_kind && rest.auto_kind !== 'small_order') delete rest.auto_kind
    return rest as T
  })
  const stamped = stampPriceOptions(clean, items) as Array<T & Record<string, unknown>>
  let adjusted = false

  const repriced: Array<T & Record<string, unknown>> = []
  for (const l of stamped) {
    if (l.auto_kind === 'small_order') continue // an automatic line from the browser is never kept; the server rebuilds them below (and says so only when they differ)
    const { price_list_follow: follow, ...rest } = l as Record<string, unknown>
    const item = typeof rest.pricebook_item_id === 'string' ? items.get(rest.pricebook_item_id) : undefined
    const priced =
      follow === true && item && readQuantityBreaks(item.quantity_breaks).length > 0 && readPriceOptions(item.price_options).length === 0
        ? resolveLinePrice({ item: { unit_price: item.unit_price ?? 0, quantity_breaks: item.quantity_breaks }, qty: Number(rest.quantity) })
        : null
    if (priced && priced.ok && Number(rest.unit_price) !== priced.line.unitPrice) {
      adjusted = true
      repriced.push({ ...rest, unit_price: priced.line.unitPrice, line_total: roundMoney(priced.line.unitPrice * Number(rest.quantity)) } as unknown as T & Record<string, unknown>)
    } else {
      repriced.push(rest as T & Record<string, unknown>)
    }
  }

  if (opts.withList) {
    for (let i = 0; i < repriced.length; i++) {
      const r = repriced[i] as Record<string, unknown>
      const item = typeof r.pricebook_item_id === 'string' ? items.get(r.pricebook_item_id) : undefined
      if (!item) continue
      // A percent item's price book value is its percentage; the line follows it or counts as typed. A line whose size option / quantity cannot
      // be resolved gets NO list price, so the lock counts it as typed.
      if (r.unit === 'percent') {
        repriced[i] = { ...repriced[i], list_price: Number(item.unit_price) || 0 }
        continue
      }
      const lp = resolveLinePrice({ item: { unit_price: item.unit_price ?? 0, price_options: item.price_options, quantity_breaks: item.quantity_breaks }, optionKey: typeof r.price_option_key === 'string' ? r.price_option_key : null, qty: Number(r.quantity) })
      if (lp.ok) repriced[i] = { ...repriced[i], list_price: lp.line.listPrice }
    }
  }
  const overrides = { ...overridesOf(opts.storedRules ?? {}) }
  if (opts.smallOrderEdits && typeof opts.smallOrderEdits === 'object') {
    for (const [itemId, raw] of Object.entries(opts.smallOrderEdits)) {
      if (!items.has(itemId)) continue // an edit for an item that is not on this save is refused
      const ov = raw === null ? null : readSmallOrderOverride(raw)
      if (ov) overrides[itemId] = ov
      else delete overrides[itemId]
    }
  }
  const charges = smallOrderCharges(repriced, items, overrides)
  // An edit exists only for a charge this save actually owes (and so shows): one for a charge that is not owed (an unticked option, enough quantity) is dropped.
  const owed = new Set(charges.map((c) => c.itemId))
  for (const id of Object.keys(overrides)) if (!owed.has(id)) delete overrides[id]
  // The charge counts as the server's doing only when it differs from what the browser sent (a plain re-save of a quote that already has it changes nothing).
  const sig = (name: unknown, price: unknown, taxable: unknown) => `${String(name)}|${Math.round((Number(price) || 0) * 100)}|${taxable ?? ''}`
  const sent = stamped.filter((l) => l.auto_kind === 'small_order').map((l) => sig(l.name, l.unit_price, l.taxable)).sort()
  const want = charges.map((c) => sig(c.label, c.price, c.taxable)).sort()
  if (sent.length !== want.length || sent.some((x, i) => x !== want[i])) adjusted = true
  return { lines: [...repriced, ...(charges.map((c) => smallOrderQuoteLine(c, { withList: opts.withList })) as unknown as Array<T & Record<string, unknown>>)], adjusted, smallOrderRules: freezeSmallOrderRules(repriced, items, overrides) }
}

/**
 * Stored lines for the send gate: any price-book line with no `list_price` (a quote saved before the lock, or one whose settle failed) gets
 * the price book's CURRENT price; one that cannot be resolved stays without (the lock counts it as typed). A read failure throws.
 */
export async function fillMissingListPrices<T extends Record<string, unknown>>(admin: SupabaseClient, orgId: string, lines: readonly T[]): Promise<T[]> {
  const need = lines.filter((l) => (l.list_price == null || !Number.isFinite(Number(l.list_price))) && typeof l.pricebook_item_id === 'string' && l.pricebook_item_id && !l.service_plan_template_id && !l.auto_kind)
  if (need.length === 0) return lines.map((l) => l)
  const items = await loadPricingItems(admin, orgId, Array.from(new Set(need.map((l) => l.pricebook_item_id as string))))
  return lines.map((l) => {
    if (!need.includes(l)) return l
    const item = items.get(String(l.pricebook_item_id))
    if (!item) return l
    if (l.unit === 'percent') return { ...l, list_price: Number(item.unit_price) || 0 }
    const lp = resolveLinePrice({ item: { unit_price: item.unit_price ?? 0, price_options: item.price_options, quantity_breaks: item.quantity_breaks }, optionKey: typeof l.price_option_key === 'string' ? l.price_option_key : null, qty: Number(l.quantity) })
    return lp.ok ? { ...l, list_price: lp.line.listPrice } : l
  })
}

const PRICING_RULE_COLUMNS = ['quantity_breaks', 'small_order', 'coverage_sqft', 'labor_hours_per_unit', 'components'] as const

/** Has migration 202612030010 been applied (the item pricing-rule columns)? Reads no rows. Any error reads as "not ready". */
export async function pricingRulesColumnsReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  // Column probe scoped to the caller's own company (limit 0: reads no rows).
  const { error } = await admin.from('pricebook_items').select(PRICING_RULE_COLUMNS.join(', ')).eq('org_id', orgId).limit(0)
  if (error && PRICING_RULE_COLUMNS.some((c) => isMissingColumn(error, c))) return false
  // Any other trouble (a dropped connection, a permissions blip) must not break the price book page or a save of a plain item: treat the rules as not ready.
  if (error) {
    console.error('[price-list] pricing rule column check failed', error.message)
    return false
  }
  return true
}

/** The error to show when a save names a rule column the database does not have yet. */
export const PRICING_RULES_NOT_READY = 'Quantity breaks, small order charges and coverage need a database update first (migration 202612030010). Nothing was saved.'

/**
 * The pricing rules an item editor sent (`data.pricing_rules`), checked and made into the columns to write. Only the keys the editor
 * sent are returned, so a plain edit never touches a column (and never depends on the migration). Cost-side keys (labor hours, kit)
 * are dropped unless the person has reports:financials. A kit may only hold this company's items, never itself, never another kit.
 */
export async function cleanPricingRules(
  admin: SupabaseClient,
  orgId: string,
  input: unknown,
  opts: { canSeeCosts: boolean; itemId?: string | null; hasOptions: boolean; /** 'percent' items (a % of the quote) have no quantity to break, cover or count. */ unit?: string | null; /** The price list the item is on (POST); left out on an edit, it is read from the saved item. */ pricebookId?: string | null }
): Promise<{ ok: true; patch: Record<string, unknown> } | { ok: false; error: string }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: true, patch: {} }
  const r = input as Record<string, unknown>
  const patch: Record<string, unknown> = {}
  const percentRefusal = 'Quantity breaks, small order charges and coverage do not apply to a percentage item.'
  if (opts.unit === 'percent') {
    const asks = (r.quantity_breaks != null && !(Array.isArray(r.quantity_breaks) && r.quantity_breaks.length === 0)) || (r.small_order != null && typeof r.small_order === 'object' && (r.small_order as Record<string, unknown>).belowQty !== '' && (r.small_order as Record<string, unknown>).belowQty != null) || (r.coverage_sqft != null && String(r.coverage_sqft).trim() !== '')
    if (asks) return { ok: false, error: percentRefusal }
  }
  if ('quantity_breaks' in r) {
    const v = cleanQuantityBreaks(r.quantity_breaks, opts.hasOptions)
    if (!v.ok) return v
    patch.quantity_breaks = v.value
  }
  if ('small_order' in r) {
    const v = cleanSmallOrder(r.small_order)
    if (!v.ok) return v
    patch.small_order = v.value
  }
  if ('coverage_sqft' in r) {
    const v = cleanPositiveNumber(r.coverage_sqft, 'Sq ft per unit', 1_000_000)
    if (!v.ok) return v
    patch.coverage_sqft = v.value
  }
  if (opts.canSeeCosts && 'labor_hours_per_unit' in r) {
    const v = cleanPositiveNumber(r.labor_hours_per_unit, 'Crew hours per unit', 10_000, { allowZero: true })
    if (!v.ok) return v
    patch.labor_hours_per_unit = v.value
  }
  if (opts.canSeeCosts && 'components' in r) {
    const v = cleanKitComponents(r.components)
    if (!v.ok) return v
    if (v.value) {
      const ids = v.value.map((c) => c.itemId)
      if (opts.itemId && ids.includes(opts.itemId)) return { ok: false, error: 'A kit cannot contain itself' }
      const db = orgDb(admin, orgId)
      const { data, error } = await db.from('pricebook_items').select('id, components, pricebook_id').in('id', ids)
      // A missing column is the only thing "needs a database update" can honestly say; any other read problem is a plain retry.
      if (error && isMissingColumn(error, 'components')) return { ok: false, error: PRICING_RULES_NOT_READY }
      if (error) return { ok: false, error: 'Could not check the kit items. Try again.' }
      const found = (data ?? []) as Array<{ id: string; components?: unknown; pricebook_id?: string | null }>
      if (found.length !== ids.length) return { ok: false, error: 'A kit item is not on your price book' }
      if (found.some((f) => Array.isArray(f.components) && f.components.length > 0)) return { ok: false, error: 'A kit cannot contain another kit' }
      // Parts come from the kit's own price list (an item on another list is priced by that list, not this one).
      let listId = opts.pricebookId
      if (listId === undefined && opts.itemId) {
        const { data: self } = await db.from('pricebook_items').select('pricebook_id').eq('id', opts.itemId).maybeSingle()
        listId = (self as { pricebook_id?: string | null } | null)?.pricebook_id ?? null
      }
      if (listId !== undefined && found.some((f) => (f.pricebook_id ?? null) !== (listId ?? null))) return { ok: false, error: 'Every kit item must be on the same price list as the kit' }
      // The other direction: an item that is already part of a kit cannot become a kit itself.
      if (opts.itemId) {
        const { data: usedIn, error: usedErr } = await db.from('pricebook_items').select('id').contains('components', [{ itemId: opts.itemId }]).limit(1)
        if (usedErr) return { ok: false, error: 'Could not check the kit items. Try again.' }
        if ((usedIn ?? []).length > 0) return { ok: false, error: 'This item is already part of another kit, so it cannot be a kit itself' }
      }
    }
    patch.components = v.value
  }
  return { ok: true, patch }
}
