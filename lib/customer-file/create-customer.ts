/**
 * THE way a customer is made with no lead, no deal and no plan ("Save builder" on the New customer sheet; POST /api/customers).
 * It is only `upsertCustomer` (the one matching rule: real email, last-10 phone, exact name + address; org-scoped; the oldest row
 * wins a race) plus `setCustomerCategory` (the one writer of the category), so it needs no second creator. `createCustomerWithPlan`
 * and the AI connector's create_customer call the same two. No property row is made here: a builder's lots are its properties
 * (Add lots), and an office address is only the customer's address text, exactly as when the lead page makes the customer.
 *
 * A name alone is a real identity for a builder (no phone, no email, no address yet): a second save of the same name in the same
 * category reuses the customer, so a double tap or a retry never makes two.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { setCustomerCategory } from '@/lib/categories-db'
import { upsertCustomer } from '@/lib/customers'

type Who = { name: string; phone?: string | null; email?: string | null; address_text?: string | null }

/** Reuse by exact (case-blind) name inside one category, only when the person gave no phone / email / address to match on. */
async function sameNameInCategory(admin: SupabaseClient, orgId: string, name: string, category: string): Promise<string | null> {
  const exact = name.trim().replace(/[\\%_]/g, (c) => `\\${c}`)
  const { data, error } = await admin.from('customers').select('id').eq('org_id', orgId).eq('category', category).ilike('name', exact).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1)
  if (error) return null
  return ((data ?? [])[0]?.id as string | undefined) ?? null
}

export async function upsertCustomerWithCategory(
  admin: SupabaseClient,
  orgId: string,
  who: Who,
  category: unknown,
  opts: { matchSameNameInCategory?: boolean } = {}
): Promise<{ customerId: string; created: boolean; category: Awaited<ReturnType<typeof setCustomerCategory>> | null }> {
  const hasIdentity = !!(who.phone?.trim() || who.email?.trim() || who.address_text?.trim())
  const slug = typeof category === 'string' ? category.trim() : ''
  const sameName = opts.matchSameNameInCategory && slug && !hasIdentity ? await sameNameInCategory(admin, orgId, who.name, slug) : null
  const made = sameName ? { customer_id: sameName, created: false } : await upsertCustomer(admin, orgId, who)
  // A work category picked on the form (blank = not set). Never overwrites what a matched customer already has.
  const written = category ? await setCustomerCategory(admin, orgId, made.customer_id, category, { onlyIfBlank: true }) : null
  return { customerId: made.customer_id, created: made.created, category: written }
}

export type CreateCustomerResult =
  | { ok: true; customerId: string; matchedExisting: boolean }
  | { ok: false; status: number; error: string; customerId?: string }

/** Validates the typed details, then saves through the one writer. The caller has already decided who may add a customer. */
export async function createCustomerOnly(admin: SupabaseClient, orgId: string, body: unknown): Promise<CreateCustomerResult> {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  const name = text(b.name, 120)
  if (!name) return { ok: false, status: 400, error: 'Enter the customer’s name' }
  const email = text(b.email, 254)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, status: 400, error: 'Check the email address' }
  const category = text(b.category, 60)
  const r = await upsertCustomerWithCategory(admin, orgId, { name, phone: text(b.phone, 40), email, address_text: text(b.address_text, 300) }, category, { matchSameNameInCategory: true })
  // A category that did not stick (not on the company's list, or the column is not there yet) would leave a builder that is not
  // one: say so and keep the id, so a retry reuses this row.
  if (category && r.category && !r.category.ok) return { ok: false, status: r.category.status, error: r.category.error, customerId: r.customerId }
  return { ok: true, customerId: r.customerId, matchedExisting: !r.created }
}
