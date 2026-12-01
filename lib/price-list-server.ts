/**
 * Price lists, server side (rules are pure in lib/price-list.ts). Every read is company-scoped through orgDb.
 * Works before migration 202611220030: a missing column simply reads as "none" (no pointers, no options).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn } from '@/lib/supabase/errors'
import { resolvePriceList, stampPriceOptions, type PriceListRef } from '@/lib/price-list'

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

/** Quote lines about to be saved: the stored option name/price come from the price book, never from the browser. */
export async function stampLineOptions<T extends Record<string, unknown>>(admin: SupabaseClient, orgId: string, lines: readonly T[]) {
  const ids = Array.from(new Set(lines.filter((l) => typeof l.price_option_key === 'string' && typeof l.pricebook_item_id === 'string').map((l) => l.pricebook_item_id as string)))
  const byId = new Map<string, { name?: string | null; price_options?: unknown }>()
  if (ids.length) {
    const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('id, name, price_options').in('id', ids)
    if (error && !isMissingColumn(error, 'price_options')) throw new Error(`price list: read options: ${error.message}`)
    for (const r of (data ?? []) as Array<{ id: string; name?: string | null; price_options?: unknown }>) byId.set(r.id, r)
  }
  return stampPriceOptions(lines, byId)
}
