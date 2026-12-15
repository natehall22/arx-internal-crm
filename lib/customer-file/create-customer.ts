/**
 * THE one door for making a customer with no lead, no deal and no plan: the New customer sheet's "Save builder" (POST /api/customers)
 * and the AI connector's create_customer both call `createCustomerOnly`, so the permission check, the visibility check, the match
 * and the write cannot drift apart. The write itself is `upsertCustomer` (the one matching rule: real email, last-10 phone, exact
 * name + address; org-scoped; the oldest row wins a race). No property row is made: a builder's lots are its properties (Add lots).
 *
 * Order (nothing is written before the checks):
 *  1. gate: never a field role; customers:edit; and, for the screen (`viewerMustOpen`), only people who can open a deal-less customer
 *     (`mayAddCustomer`) — the connector keeps its own wider-but-not-wider rule (any non-field role with customers:edit);
 *  2. the category is checked against the company's list and the person's category limit;
 *  3. a READ-ONLY match (`findCustomerMatch`). A match this person may not open writes nothing and gets the same plain refusal as no
 *     permission (a limited person is never told whether a customer exists);
 *  4. a match is reused (only blank contact fields are filled, as everywhere) and its category is NEVER changed; no match = a new row
 *     with the category in the same insert (so a failed second step can never leave a half-made builder).
 * A name alone is a real identity for a builder: the same name in the same category is reused (a double tap or retry never makes two).
 * Audit: customers have no created_by and no change log, so nothing records who made one (Known Redundancy KR-82).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgCategories } from '@/lib/categories-db'
import { resolveCategoryChoice } from '@/lib/categories'
import { categoryAllowed, customerInScope, UNLIMITED_SCOPE } from '@/lib/category-scope'
import { mayAddCustomer } from '@/lib/customer-file/may-start-deal'
import { ownCustomerIds } from '@/lib/contact-scope'
import { findExistingCustomer, upsertCustomer } from '@/lib/customers'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { orgDb } from '@/lib/supabase/org-db'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { isFieldRole, type ThreadViewer } from '@/lib/threads/visibility'

type Profile = Parameters<typeof resolveThreadViewer>[1] & { id: string }
export type CustomerActor = { orgId: string; userId: string; profile: Profile; /** Already resolved by the caller (the route has it). */ viewer?: ThreadViewer }
type Who = { name: string; phone?: string | null; email?: string | null; address_text?: string | null }
export type StoredCustomer = { id: string; name: string | null; email: string | null; phone: string | null; address_text: string | null }

export type CustomerRefusal = 'field_role' | 'no_permission'

/** Pure part of the screen's rule, also sent to the browser (GET /api/me/effective-permissions `canAddCustomer`) so it can say "ask the office" instead of a dead button. */
export function mayAddCustomerByHand(viewer: ThreadViewer, canEditRecords: boolean, role: string | null | undefined): boolean {
  return !isFieldRole(viewer) && mayAddCustomer(viewer, canEditRecords, role)
}

/**
 * null = allowed. The ONE pre-write check for every caller (the route, the connector's preview AND its apply): the person's role and
 * permission, and whether the work category the customer would carry (null = "not set") is inside their category limit.
 */
export async function customerAddRefusal(admin: SupabaseClient, actor: CustomerActor, opts: { viewerMustOpen: boolean }, category: string | null = null): Promise<CustomerRefusal | null> {
  const viewer = actor.viewer ?? (await resolveThreadViewer(admin, actor.profile))
  if (isFieldRole(viewer)) return 'field_role'
  const perms = await resolveEffectivePermissionNames(admin, actor.profile.id, actor.profile as never)
  const canEdit = canEditCustomerRecordsFromPermissionNames(perms)
  if (!canEdit) return 'no_permission'
  if (opts.viewerMustOpen && !mayAddCustomerByHand(viewer, canEdit, actor.profile.role)) return 'no_permission'
  if (!categoryAllowed(viewer.categoryScope ?? UNLIMITED_SCOPE, category)) return 'no_permission'
  return null
}

/** Escape what a name pattern would treat as a wildcard (`%`, `_`, and PostgREST's `*`); the rows are then compared exactly in code. */
const likeSafe = (name: string) => name.trim().replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, '_')

export type CustomerMatch = { state: 'none' } | { state: 'hidden' } | { state: 'found'; customer: StoredCustomer; byName: boolean }

/** Read-only. The existing customer these details map to, if this person may open it; 'hidden' when one exists they may not open. */
export async function findCustomerMatch(admin: SupabaseClient, actor: CustomerActor, who: Who, category: string | null): Promise<CustomerMatch> {
  const viewer = actor.viewer ?? (await resolveThreadViewer(admin, actor.profile))
  let found = (await findExistingCustomer(admin, actor.orgId, { name: who.name, email: who.email ?? null, phone: who.phone ?? null, address_text: who.address_text ?? null })) as StoredCustomer | null
  let byName = false
  if (!found && category && !(who.phone?.trim() || who.email?.trim() || who.address_text?.trim())) {
    const { data } = await orgDb(admin, actor.orgId).from('customers').select('id, name, email, phone, address_text').eq('category', category).ilike('name', likeSafe(who.name)).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(10)
    const want = who.name.trim().toLowerCase()
    found = ((data ?? []) as StoredCustomer[]).find((c) => (c.name ?? '').trim().toLowerCase() === want) ?? null
    byName = !!found
  }
  if (!found) return { state: 'none' }
  // Same rules as the read tools: a setter / canvasser opens only their own customers; a category-limited person only customers inside their categories.
  const own = await ownCustomerIds(admin, actor, [found.id])
  if (own !== null && !own.has(found.id)) return { state: 'hidden' }
  const scope = viewer.categoryScope ?? UNLIMITED_SCOPE
  if (scope.limited && !(await customerInScope(admin, actor.orgId, scope, found.id))) return { state: 'hidden' }
  return { state: 'found', customer: found, byName }
}

export type CreateCustomerResult =
  | { ok: true; customerId: string; name: string | null; matchedExisting: boolean }
  | { ok: false; status: number; error: string; reason: CustomerRefusal | 'hidden' | 'bad_input' }

const FORBIDDEN = { ok: false, status: 403, error: 'Forbidden' } as const

export async function createCustomerOnly(admin: SupabaseClient, actor: CustomerActor, body: unknown, opts: { viewerMustOpen: boolean }): Promise<CreateCustomerResult> {
  const rawCategory = typeof (body as { category?: unknown } | null)?.category === 'string' ? ((body as { category: string }).category.trim() || null) : null
  const refusal = await customerAddRefusal(admin, actor, opts, rawCategory)
  if (refusal) return { ...FORBIDDEN, reason: refusal }
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  const name = text(b.name, 120)
  if (!name) return { ok: false, status: 400, error: 'Enter the customer’s name', reason: 'bad_input' }
  const email = text(b.email, 254)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, status: 400, error: 'Check the email address', reason: 'bad_input' }
  const who: Who = { name, phone: text(b.phone, 40), email, address_text: text(b.address_text ?? b.address, 300) }
  // The category is checked against the company's list BEFORE anything is written (so it can go into the insert).
  let category: string | null = null
  if (typeof b.category === 'string' && b.category.trim()) {
    const choice = resolveCategoryChoice(await loadOrgCategories(admin, actor.orgId), b.category.trim(), null)
    if (!choice.ok) return { ok: false, status: 400, error: choice.error, reason: 'bad_input' }
    category = choice.slug
  }
  const viewer = actor.viewer ?? (await resolveThreadViewer(admin, actor.profile))
  const match = await findCustomerMatch(admin, { ...actor, viewer }, who, category)
  if (match.state === 'hidden') return { ...FORBIDDEN, reason: 'hidden' }
  if (match.state === 'found' && match.byName) return { ok: true, customerId: match.customer.id, name: match.customer.name, matchedExisting: true }
  const made = await upsertCustomer(admin, actor.orgId, { ...who, category })
  if (match.state === 'found') return { ok: true, customerId: made.customer_id, name: match.customer.name, matchedExisting: true }
  // No match seen: a race may still have made one just now; the stored name is read back so the screen names the real customer.
  const { data } = await orgDb(admin, actor.orgId).from('customers').select('name').eq('id', made.customer_id).maybeSingle()
  return { ok: true, customerId: made.customer_id, name: ((data as { name?: string | null } | null)?.name ?? name), matchedExisting: !made.created }
}
