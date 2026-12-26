/**
 * Contact data for setters / canvassers: names, phones, emails and notes are theirs only for their OWN work.
 * The rule itself lives in SQL (arx_private.lead_mine, migration 202610290070) and also gates their database token (RLS);
 * this module is how the service-role APIs ask the same question, so the app and the database cannot disagree.
 * Canvass pins stay visible to them on the map (address, location, disposition, who knocked) — only the fields below are blanked.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, leadInScope, salesDocHiddenFromCloser } from '@/lib/category-scope'
import { closerCustomerIds } from '@/lib/closer-scope'
import { isCloserScoped } from '@/lib/deal-scope'
import { isInsideSalesRoleLike } from '@/lib/inside-sales-follow-up'
import { isFieldRoleLike } from '@/lib/permissions'
import { orgDb } from '@/lib/supabase/org-db'

/** Lead columns that identify a person. Everything else on a pin (address, lat/lng, disposition, owner, status) stays. */
export const LEAD_CONTACT_FIELDS = ['homeowner_name', 'phone', 'email', 'notes', 'canvass_notes', 'raw_payload', 'external_lead_id', 'customer_id'] as const

export type ScopeProfile = { id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; org_id?: string; category_limit?: unknown }

/** Setter / canvasser (not inside sales, which works the whole queue; not owners). Mirrors public.is_setter_canvasser_self(). */
export function isSetterCanvasserLike(input: { role?: string | null; customRoleName?: string | null; customRoleDisplayName?: string | null; isSuperAdmin?: boolean | null }): boolean {
  if (input.isSuperAdmin) return false
  return isFieldRoleLike(input) && !isInsideSalesRoleLike({ role: input.role ?? '', customRoleName: input.customRoleName ?? null, customRoleDisplayName: input.customRoleDisplayName ?? null })
}

/** True when this person's contact access is limited to their own work. */
export async function isContactScoped(admin: SupabaseClient, profile: ScopeProfile): Promise<boolean> {
  let customRoleName: string | null = null
  let customRoleDisplayName: string | null = null
  if (profile.custom_role_id) {
    const { data } = await admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).maybeSingle()
    customRoleName = data?.name ?? null
    customRoleDisplayName = data?.display_name ?? null
  }
  return isSetterCanvasserLike({ role: profile.role, customRoleName, customRoleDisplayName, isSuperAdmin: profile.is_super_admin })
}

/** Which of these leads are this user's own work (same SQL rule as RLS). */
export async function myLeadIds(admin: SupabaseClient, userId: string, ids: string[]): Promise<Set<string>> {
  const mine = new Set<string>()
  const unique = Array.from(new Set(ids.filter(Boolean)))
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += 1000) chunks.push(unique.slice(i, i + 1000))
  const results = await Promise.all(chunks.map((ids) => admin.rpc('my_lead_ids', { p_user: userId, p_ids: ids })))
  for (const { data, error } of results) {
    if (error) throw new Error(`my_lead_ids: ${error.message}`)
    for (const row of (data ?? []) as Array<string | { my_lead_ids?: string }>) mine.add(typeof row === 'string' ? row : String(row.my_lead_ids))
  }
  return mine
}

/**
 * A closer (rep / sales_rep / closer) reaches a lead by id only when it is their own work: owner, closer, knocked, on its appointment or on
 * its deal (the same SQL rule, arx_private.lead_mine). true = answer "not found". Everyone else: false, no query.
 */
export async function leadHiddenFromCloser(admin: SupabaseClient, profile: Pick<ScopeProfile, 'id' | 'role' | 'is_super_admin'>, leadId: string): Promise<boolean> {
  return isCloserScoped(profile) && !(await myLeadIds(admin, profile.id, [leadId])).has(leadId)
}

/**
 * An appointment by id, for a closer: theirs when they run it, set it or booked it, or its lead or deal is theirs. true = answer
 * "not found". Everyone else (setters booking for a closer, inside sales, managers, office): false, no query.
 */
export async function appointmentHiddenFromCloser(
  admin: SupabaseClient,
  profile: { id: string; org_id: string; role: string; is_super_admin?: boolean | null },
  a: { closer_user_id?: string | null; canvasser_user_id?: string | null; inside_sales_booked_by_user_id?: string | null; lead_id?: string | null; opportunity_id?: string | null }
): Promise<boolean> {
  if (!isCloserScoped(profile)) return false
  if ([a.closer_user_id, a.canvasser_user_id, a.inside_sales_booked_by_user_id].includes(profile.id)) return false
  if (a.lead_id && !(await leadHiddenFromCloser(admin, profile, a.lead_id))) return false
  return !a.opportunity_id || salesDocHiddenFromCloser(admin, profile, { opportunity_id: a.opportunity_id })
}

export async function mayReadLead(admin: SupabaseClient, profile: ScopeProfile, leadId: string): Promise<boolean> {
  // A person limited to some work categories (a full user row carries `category_limit`) opens only leads inside them (leads.category).
  if (profile.org_id && profile.category_limit != null) {
    const scope = categoryScopeOf({ role: profile.role, is_super_admin: profile.is_super_admin, category_limit: profile.category_limit })
    if (scope.limited && !(await leadInScope(admin, profile.org_id, scope, leadId))) return false
  }
  if (await leadHiddenFromCloser(admin, profile, leadId)) return false
  if (!(await isContactScoped(admin, profile))) return true
  return (await myLeadIds(admin, profile.id, [leadId])).has(leadId)
}

export function redactLeadContact<T extends Record<string, unknown>>(lead: T): T {
  const out: Record<string, unknown> = { ...lead }
  for (const f of LEAD_CONTACT_FIELDS) if (f in out) out[f] = null
  return out as T
}

/** Blank contact fields on every lead that is not this user's own (no-op for everyone else). Pins keep address / location / disposition / owner. */
export async function redactLeadsForViewer<T extends { id: string; owner_user_id?: string | null; pin_attributed_user_id?: string | null; closer_user_id?: string | null }>(
  admin: SupabaseClient,
  profile: ScopeProfile,
  leads: T[]
): Promise<T[]> {
  if (leads.length === 0 || !(await isContactScoped(admin, profile))) return leads
  const direct = (l: T) => l.owner_user_id === profile.id || l.pin_attributed_user_id === profile.id || l.closer_user_id === profile.id
  const rest = leads.filter((l) => !direct(l)).map((l) => l.id)
  const mine = rest.length ? await myLeadIds(admin, profile.id, rest) : new Set<string>()
  return leads.map((l) => (direct(l) || mine.has(l.id) ? l : redactLeadContact(l)))
}

/** "Pat Smith" -> "Pat S." : enough to recognise the person, not enough to contact or look them up elsewhere. */
export function maskPersonName(name: string | null | undefined): string {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'Unnamed'
  if (parts.length === 1) return parts[0]
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
}

/**
 * Customers a contact-scoped person (setter / canvasser) may open: those with a lead of their own; a closer: those with a deal or job
 * of theirs. null = this person is not scoped (no limit); otherwise the subset of `customerIds` that are their own work. The one rule
 * for the connector's readers and for the customer create door.
 */
export async function ownCustomerIds(admin: SupabaseClient, who: { profile: ScopeProfile; orgId: string; userId: string }, customerIds: string[]): Promise<Set<string> | null> {
  // Closers: their own customers (a deal or job of theirs; lib/closer-scope.ts, owner decision 2026-12-22).
  if (isCloserScoped(who.profile)) return closerCustomerIds(admin, { scoped: true, userId: who.userId, orgId: who.orgId }, customerIds)
  if (!(await isContactScoped(admin, who.profile))) return null
  const ids = Array.from(new Set(customerIds.filter(Boolean)))
  if (ids.length === 0) return new Set()
  const { data } = await orgDb(admin, who.orgId).from('leads').select('id, customer_id').in('customer_id', ids).limit(2000)
  const leads = (data ?? []) as Array<{ id: string; customer_id: string | null }>
  const mine = await myLeadIds(admin, who.userId, leads.map((l) => l.id))
  return new Set(leads.filter((l) => mine.has(l.id) && l.customer_id).map((l) => l.customer_id as string))
}
