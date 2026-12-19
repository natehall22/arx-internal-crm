/**
 * Retire / restore / delete a price list (server). The rules are pure in lib/price-list-access.ts. Every read and write is
 * company-scoped through orgDb. Works before migration 202612010140: a missing retired_at column answers "run the update".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn } from '@/lib/supabase/errors'
import { priceListDeleteBlock, priceListRetireBlock, type PriceListUse } from '@/lib/price-list-access'

export type PriceListChange = { ok: true } | { ok: false; status: 400 | 404 | 409 | 500; error: string }

const CHUNK = 200
const PAGE = 1000

type ListRow = { id: string; is_default: boolean | null; retired_at?: string | null }

async function loadList(admin: SupabaseClient, orgId: string, id: string): Promise<ListRow | null> {
  const db = orgDb(admin, orgId)
  let res = await db.from('pricebooks').select('id, is_default, retired_at').eq('id', id).maybeSingle()
  if (res.error && isMissingColumn(res.error, 'retired_at')) res = await db.from('pricebooks').select('id, is_default').eq('id', id).maybeSingle()
  return (res.data as ListRow | null) ?? null
}

/** A count that reads 0 when the table or column is not there (an older database); any other failure throws, so a guard never passes on a bad read. */
async function countWhere(q: PromiseLike<{ count: number | null; error: { code?: string; message?: string } | null }>, column: string): Promise<number> {
  const { count, error } = await q
  if (error) {
    if (isMissingColumn(error, column) || error.code === '42P01' || error.code === 'PGRST205') return 0
    throw new Error(`price list: count uses: ${error.message ?? error.code}`)
  }
  return count ?? 0
}

/** How many things point at this list or at its items. Chunked: a list can hold hundreds of items. */
export async function loadPriceListUse(admin: SupabaseClient, orgId: string, list: ListRow): Promise<PriceListUse> {
  const db = orgDb(admin, orgId)
  const [customers, quotes, developments] = await Promise.all([
    countWhere(db.from('customers').select('id', { count: 'exact', head: true }).eq('pricebook_id', list.id), 'pricebook_id'),
    countWhere(db.from('proposals').select('id', { count: 'exact', head: true }).eq('pricebook_id', list.id), 'pricebook_id'),
    // A development set to this list (migration 202612190010; none before it): deleting would silently move those lots to the builder's own list.
    countWhere(db.from('development_price_lists').select('id', { count: 'exact', head: true }).eq('pricebook_id', list.id), 'pricebook_id'),
  ])
  // Page the item ids (the API returns at most 1000 rows per read, so one read would silently miss items of a big list).
  const ids: string[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('pricebook_items').select('id').eq('pricebook_id', list.id).order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`price list: read items: ${error.message}`)
    const rows = (data ?? []) as Array<{ id: string }>
    for (const r of rows) ids.push(r.id)
    if (rows.length < PAGE) break
  }
  let itemUses = 0
  // The company's trip-charge setting (hourly billing) names an item by id inside orgs.settings.
  const { data: orgRow } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const trip = (orgRow?.settings as { hourlyBilling?: { tripChargeItemId?: string | null } } | null)?.hourlyBilling?.tripChargeItemId
  if (trip && ids.includes(trip)) itemUses += 1
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const [lines, jobs, time, lots] = await Promise.all([
      countWhere(db.from('proposal_line_items').select('id', { count: 'exact', head: true }).in('pricebook_item_id', chunk), 'pricebook_item_id'),
      countWhere(db.from('production_jobs').select('id', { count: 'exact', head: true }).in('hourly_rate_item_id', chunk), 'hourly_rate_item_id'),
      countWhere(db.from('time_entries').select('id', { count: 'exact', head: true }).in('pricebook_item_id', chunk), 'pricebook_item_id'),
      countWhere(db.from('lot_work_lines').select('id', { count: 'exact', head: true }).in('item_id', chunk), 'item_id'),
    ])
    itemUses += lines + jobs + time + lots
  }
  return { isDefault: list.is_default === true, customers, quotes, itemUses, developments }
}

/** Retire (hidden from new quotes and the pickers; nothing existing changes) or restore a list. */
export async function setPriceListRetired(admin: SupabaseClient, orgId: string, id: string, retired: boolean): Promise<PriceListChange> {
  const list = await loadList(admin, orgId, id)
  if (!list) return { ok: false, status: 404, error: 'That price list does not exist' }
  if (retired) {
    const block = priceListRetireBlock({ isDefault: list.is_default === true })
    if (block) return { ok: false, status: 409, error: block }
  }
  // Only flips the state it saw (a double tap or a second tab is a no-op, not an error).
  const q = orgDb(admin, orgId).from('pricebooks').update({ retired_at: retired ? new Date().toISOString() : null }).eq('id', id)
  const { error } = await (retired ? q.is('retired_at', null) : q.not('retired_at', 'is', null))
  if (error) {
    if (isMissingColumn(error, 'retired_at')) return { ok: false, status: 409, error: 'Retiring price lists needs a database update first (migration 202612010140).' }
    return { ok: false, status: 500, error: 'Could not save' }
  }
  return { ok: true }
}

/** Delete a list only when nothing uses it; otherwise say why and point to Retire. */
export async function deletePriceList(admin: SupabaseClient, orgId: string, id: string): Promise<PriceListChange> {
  const list = await loadList(admin, orgId, id)
  if (!list) return { ok: false, status: 404, error: 'That price list does not exist' }
  let use: PriceListUse
  try {
    use = await loadPriceListUse(admin, orgId, list)
  } catch (e) {
    console.error('price list delete check failed', e)
    return { ok: false, status: 500, error: 'Could not check whether this list is in use, so it was not deleted' }
  }
  const block = priceListDeleteBlock(use)
  if (block) return { ok: false, status: 409, error: block }
  const { error } = await orgDb(admin, orgId).from('pricebooks').delete().eq('id', id).eq('is_default', false)
  if (error) return { ok: false, status: 500, error: 'Could not delete' }
  return { ok: true }
}
