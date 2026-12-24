import { listCap } from '@/lib/list-cap'
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import type { EffectivePermissionsResult } from '@/lib/effective-permissions'
import { maySendForms, signingReadScope } from '@/lib/signing/access'
import { listSigningRequests } from '@/lib/signing/requests/list'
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
  perms?: EffectivePermissionsResult,
  now = Date.now()
): Promise<{ items: WaitingForSignature[]; total: number; mayOpenForms: boolean; maySend: boolean }> {
  const none = { items: [] as WaitingForSignature[], total: 0, mayOpenForms: false, maySend: false }
  try {
    const scope = await signingReadScope(admin, profile, perms)
    if (!scope) return none
    // Waiting is filtered inside the ONE loader, before its page cap, so a busy company's old unsigned forms are not pushed out.
    const listed = await listSigningRequests(admin, { orgId: profile.org_id, userId: profile.id, seeAll: scope === 'all', waitingOnly: true, now })
    if (!listed.ok) return none
    const waiting = listed.requests
    // Nothing waiting: Today shows a slim "Forms" link instead (the page is not in the menu), for exactly these people.
    // "Send" is only promised to people who can: the existing send check (contracts:send + the company's customDocuments switch).
    if (waiting.length === 0) return { ...none, mayOpenForms: true, maySend: await maySendForms(admin, profile.org_id, profile) }
    const shown = waiting.slice(0, listCap(WAITING_SHOWN))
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
    return { items, total: waiting.length, mayOpenForms: true, maySend: false }
  } catch {
    return none
  }
}
