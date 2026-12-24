/** Measure gutters — the price book side: which items may be the gutter item, and the one the company picked. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { readPriceOptions } from '@/lib/price-list'
import { orgDb } from '@/lib/supabase/org-db'

export type GutterItem = { id: string; name: string; price: number }

const isFootUnit = (u: unknown) => ['lf', 'linear foot', 'linear feet'].includes(String(u ?? '').trim().toLowerCase())

/**
 * Price book items the quote can use for gutters: active, priced by the foot, one price (no size options) and a price above
 * zero. Code never invents a price, so an item without one is not offered and never becomes a $0 line.
 */
export async function loadGutterItems(admin: SupabaseClient, orgId: string): Promise<GutterItem[]> {
  const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('*').eq('active', true).order('name').limit(2000)
  if (error) throw new Error(error.message)
  return ((data ?? []) as Array<Record<string, unknown>>)
    .filter((i) => isFootUnit(i.unit) && readPriceOptions(i.price_options).length === 0 && Number(i.unit_price) > 0)
    .map((i) => ({ id: String(i.id), name: String(i.name ?? ''), price: Number(i.unit_price) }))
}
