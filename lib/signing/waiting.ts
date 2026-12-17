import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { listSigningRequests } from '@/lib/signing/requests/list'
import { signingMatches } from '@/lib/signing-tiles'
import { orgDb } from '@/lib/supabase/org-db'

export type WaitingForSignature = { id: string; customer: string; form: string; sentOn: string; href: string }

/** How many rows Today shows before "See all". */
export const WAITING_SHOWN = 8

/**
 * Today's "Waiting for a signature" queue: forms sent and not yet signed (the same "waiting" rule as the Forms ticker,
 * `signingMatches`), read through the ONE request loader behind /signing. Same who as that list: never a person barred from sales
 * documents (field roles), and only with `contracts:view` (the company's forms) or `contracts:send` (just the ones they sent).
 * Anyone else, or any failed read, gets nothing (fails closed). Dates are on the company's calendar.
 */
export async function loadWaitingForSignature(
  admin: SupabaseClient,
  profile: { id: string; org_id: string; role: string; custom_role_id?: string | null },
  now = Date.now()
): Promise<{ items: WaitingForSignature[]; total: number }> {
  const none = { items: [] as WaitingForSignature[], total: 0 }
  try {
    if (await resolveSalesDocAccessBarred(admin, profile.id, profile)) return none
    const perms = await resolveEffectivePermissionNames(admin, profile.id, profile)
    const seeAll = effectiveHasPermission(perms, 'contracts:view')
    if (!seeAll && !effectiveHasPermission(perms, 'contracts:send')) return none
    const listed = await listSigningRequests(admin, { orgId: profile.org_id, userId: profile.id, seeAll })
    if (!listed.ok) return none
    const waiting = listed.requests.filter((r) => signingMatches(r, 'waiting', null, now))
    if (waiting.length === 0) return none
    const shown = waiting.slice(0, WAITING_SHOWN)
    const ids = Array.from(new Set(shown.map((r) => r.customer_id).filter((v): v is string => !!v)))
    const [zone, customers] = await Promise.all([
      loadOrgTimeZone(admin, profile.org_id),
      ids.length ? orgDb(admin, profile.org_id).from('customers').select('id, name').in('id', ids) : Promise.resolve({ data: [] as Array<{ id: string; name: string | null }> }),
    ])
    const name = new Map(((customers.data ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name ?? '']))
    const items = shown.map((r) => ({
      id: r.id,
      customer: (r.customer_id && name.get(r.customer_id)) || String(r.signers[0]?.name ?? '') || 'Customer',
      form: r.title,
      sentOn: new Date(r.created_at).toLocaleDateString('en-US', { timeZone: zone, month: 'short', day: 'numeric' }),
      href: `/signing?open=${r.id}`,
    }))
    return { items, total: waiting.length }
  } catch {
    return none
  }
}
