import type { SupabaseClient } from '@supabase/supabase-js'

import { tabsFor } from '@/lib/customer-file/access'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { resolveThreadViewer } from '@/lib/threads/viewer'

/**
 * The proposal builder's own doors, shared by `/api/proposals/builder` (GET and every write) and the AI connector's draft_quote,
 * so the two can never disagree.
 *
 * The builder is for people who may quote: THE rule `mayQuote` (field roles refused first, by role slug or custom-role name, then
 * the Sales tab, not pricing-barred / sales-document barred, not setter-like). Same answer as the Customer File's quote links, so a
 * link a person cannot see is also a door they cannot open.
 */
export async function builderRefused(admin: SupabaseClient, userId: string, profile: { org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }): Promise<boolean> {
  const viewer = await resolveThreadViewer(admin, { id: userId, org_id: profile.org_id, role: profile.role, custom_role_id: profile.custom_role_id ?? null, is_super_admin: profile.is_super_admin ?? null })
  return !mayQuote(tabsFor(viewer, { hasJob: false }), viewer)
}

/** Which price-book items the builder offers this role (the item's `visibility`). */
export function builderItemVisible(item: { visibility?: string | null }, role: string): boolean {
  if (!item.visibility || item.visibility === 'all' || item.visibility === 'sales_reps') return true
  if (item.visibility === 'managers' && ['admin', 'regional_manager', 'sales_manager'].includes(role)) return true
  if (item.visibility === 'admin_only' && role === 'admin') return true
  return false
}
