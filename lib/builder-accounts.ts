/**
 * The company's builder accounts, for reports (server only). A builder account is a customer in the new-build category
 * (lib/builder-customer.ts) or one with two or more lots in developments: a company can build for builders before anyone sets
 * the category or turns on property tools. One lot is not enough (a homeowner who typed a subdivision is no builder).
 * It decides which customers "Profit by builder" lists, never a screen's layout (that stays `isBuilderCustomer`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { NEW_BUILD_CATEGORY, lotCountOf } from '@/lib/builder-customer'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

export const BUILDER_MIN_LOTS = 2

/** Ids of the company's builder accounts. A column an unapplied migration adds = none; any other failed read throws. */
export async function loadBuilderAccountIds(admin: SupabaseClient, orgId: string): Promise<Set<string>> {
  const db = orgDb(admin, orgId)
  const none = (column: string) => (e: unknown) => {
    if (isMissingColumn(e as { code?: string; message?: string }, column)) return []
    throw e
  }
  const [tagged, lots] = await Promise.all([
    fetchSupabaseAllPages<{ id: string }>((from, to) => db.from('customers').select('id').eq('category', NEW_BUILD_CATEGORY).order('id').range(from, to)).catch(none('category')),
    fetchSupabaseAllPages<{ customer_id: string | null; community: string | null; active: boolean | null }>((from, to) =>
      db.from('properties').select('customer_id, community, active').not('community', 'is', null).order('id').range(from, to)).catch(none('community')),
  ])
  const ids = new Set(tagged.map((c) => c.id))
  const byCustomer = new Map<string, typeof lots>()
  for (const p of lots) if (p.customer_id) byCustomer.set(p.customer_id, [...(byCustomer.get(p.customer_id) ?? []), p])
  byCustomer.forEach((list, id) => { if (lotCountOf(list) >= BUILDER_MIN_LOTS) ids.add(id) })
  return ids
}
