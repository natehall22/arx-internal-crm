/**
 * Price lists, server side (rules are pure in lib/price-list.ts). Every read is company-scoped through orgDb.
 * Works before migration 202611220030: a missing column simply reads as "none" (no pointers, no options).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn } from '@/lib/supabase/errors'
import {
  cleanKitComponents,
  cleanPositiveNumber,
  cleanQuantityBreaks,
  cleanSmallOrder,
  readPriceOptions,
  readQuantityBreaks,
  resolveLinePrice,
  resolvePriceList,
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

/**
 * The list a quote uses: the quote's own, else the customer's, else the default. A RETIRED list a quote or customer already
 * points at is still honoured (and kept in the picker so it shows); retiring only stops it being offered to anything new.
 */
export async function resolveQuotePriceList(
  admin: SupabaseClient,
  orgId: string,
  input: { quoteListId?: string | null; customerId?: string | null }
) {
  const [all, customerListId] = await Promise.all([loadPriceLists(admin, orgId, { includeRetired: true }), loadCustomerPriceListId(admin, orgId, input.customerId)])
  const active = all.filter((l) => !l.retired_at)
  const resolved = resolvePriceList({ quoteListId: input.quoteListId, customerListId, lists: all.filter((l) => !l.retired_at || l.id === input.quoteListId || l.id === customerListId) })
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

type PricingItemRow = { id: string; name?: string | null; unit_price?: number | string | null; price_options?: unknown; quantity_breaks?: unknown; small_order?: unknown; is_taxable?: boolean | null }

/** The price-book rows a quote's lines point at (this company's only). Columns the migration has not added yet simply read as missing. */
async function loadPricingItems(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, PricingItemRow>> {
  const byId = new Map<string, PricingItemRow>()
  if (!ids.length) return byId
  const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('*').in('id', ids)
  if (error) throw new Error(`price list: read items: ${error.message}`)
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
export async function priceQuoteLines<T extends Record<string, unknown>>(admin: SupabaseClient, orgId: string, lines: readonly T[]): Promise<{ lines: Array<T & Record<string, unknown>>; adjusted: boolean }> {
  const ids = Array.from(new Set(lines.filter((l) => typeof l.pricebook_item_id === 'string' && l.pricebook_item_id).map((l) => l.pricebook_item_id as string)))
  const items = await loadPricingItems(admin, orgId, ids)
  const stamped = stampPriceOptions(lines, items) as Array<T & Record<string, unknown>>
  let adjusted = false

  const repriced: Array<T & Record<string, unknown>> = []
  for (const l of stamped) {
    if (l.auto_kind === 'small_order') {
      adjusted = true // an automatic line from the browser is never kept; the server rebuilds them below
      continue
    }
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

  const charges = smallOrderCharges(repriced, items)
  if (charges.length) adjusted = true
  return { lines: [...repriced, ...(charges.map(smallOrderQuoteLine) as unknown as Array<T & Record<string, unknown>>)], adjusted }
}

const PRICING_RULE_COLUMNS = ['quantity_breaks', 'small_order', 'coverage_sqft', 'labor_hours_per_unit', 'components'] as const

/** Has migration 202612030010 been applied (the item pricing-rule columns)? Reads no rows. Any error but "column missing" is thrown. */
export async function pricingRulesColumnsReady(admin: SupabaseClient): Promise<boolean> {
  // org-scope-ok: column probe only — limit(0) reads no rows of any company
  const { error } = await admin.from('pricebook_items').select(PRICING_RULE_COLUMNS.join(', ')).limit(0)
  if (error && PRICING_RULE_COLUMNS.some((c) => isMissingColumn(error, c))) return false
  if (error) throw new Error(`price list: check pricing rule columns: ${error.message}`)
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
  opts: { canSeeCosts: boolean; itemId?: string | null; hasOptions: boolean }
): Promise<{ ok: true; patch: Record<string, unknown> } | { ok: false; error: string }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: true, patch: {} }
  const r = input as Record<string, unknown>
  const patch: Record<string, unknown> = {}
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
      const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('id, components').in('id', ids)
      if (error) return { ok: false, error: PRICING_RULES_NOT_READY }
      const found = (data ?? []) as Array<{ id: string; components?: unknown }>
      if (found.length !== ids.length) return { ok: false, error: 'A kit item is not on your price book' }
      if (found.some((f) => Array.isArray(f.components) && f.components.length > 0)) return { ok: false, error: 'A kit cannot contain another kit' }
    }
    patch.components = v.value
  }
  return { ok: true, patch }
}
