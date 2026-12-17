/**
 * Fast start (2026-12-17, Nathan): begin a quote in one sheet. Pick an existing customer (a builder, and one of its lots) OR type a
 * new customer's name + address; the result is a deal, and the proposal builder opens on it with the customer's price list applied
 * (the builder already resolves `customers.pricebook_id` for a deal). Company switch: `quoteMargin.quickPricing` (lib/quote-margin.ts).
 *
 * No second creation path: a new customer goes through `createCustomerOnly` (the ONE customer door, with `findCustomerMatch`, so a
 * typed name that matches an existing customer reuses it), the deal through `insertCustomerDealWithLead` (the ONE customer-deal
 * creator, lib/new-deal.ts), and the quote itself is saved by the builder's normal save (createProposal). Nothing here writes a
 * proposal.
 *
 * Double tap / retry: the sheet sends a `startKey` (one per open sheet). A deal this person made for this customer (and lot) in the
 * last 10 minutes whose notes carry the same key is REUSED, so a second tap or a retried request opens the same deal. The browser also
 * arms its own guard before the first await.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, customerInScope } from '@/lib/category-scope'
import { tabsFor } from '@/lib/customer-file/access'
import { createCustomerOnly } from '@/lib/customer-file/create-customer'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { insertCustomerDealWithLead } from '@/lib/new-deal'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { loadProperty } from '@/lib/properties-db'
import { readQuoteMarginSettings } from '@/lib/quote-margin'
import { orgDb } from '@/lib/supabase/org-db'
import type { ThreadViewer } from '@/lib/threads/visibility'

export type FastStartInput =
  | { kind: 'existing'; customerId: string; propertyId: string | null; startKey: string }
  | { kind: 'new'; name: string; address: string; phone: string | null; email: string | null; startKey: string }

export type FastStartResult =
  | { ok: true; opportunityId: string; customerId: string; reused: boolean; matchedExisting: boolean }
  | { ok: false; status: number; error: string }

export const FAST_START_REUSE_MS = 10 * 60 * 1000
const KEY_RE = /^[A-Za-z0-9-]{8,64}$/

/** Pure: the sheet's request, or why not. */
export function readFastStartInput(body: unknown): FastStartInput | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const key = typeof b.startKey === 'string' && KEY_RE.test(b.startKey) ? b.startKey : null
  if (!key) return { error: 'Open the sheet again and retry' }
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  if (b.kind === 'existing') {
    const customerId = text(b.customerId, 64)
    if (!customerId) return { error: 'Pick a customer' }
    return { kind: 'existing', customerId, propertyId: text(b.propertyId, 64), startKey: key }
  }
  if (b.kind === 'new') {
    const name = text(b.name, 120)
    const address = text(b.address, 300)
    if (!name) return { error: 'Enter the customer’s name' }
    if (!address) return { error: 'Enter the address (it sets the travel fee)' }
    return { kind: 'new', name, address, phone: text(b.phone, 40), email: text(b.email, 254), startKey: key }
  }
  return { error: 'Pick a customer or type a new one' }
}

export const fastStartNote = (key: string) => `Quote started with Fast start [${key}]`

type Actor = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }

/** Fast start's own gate: the builder's quote gate + the company switch. Shared by the route and the page (one rule). */
export async function fastStartRefusal(admin: SupabaseClient, profile: Actor, viewer: ThreadViewer): Promise<{ status: number; error: string } | null> {
  if (!mayQuote(tabsFor(viewer, { hasJob: false }), viewer)) return { status: 403, error: 'Forbidden' }
  const { data: org, error } = await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
  if (error) return { status: 503, error: 'Could not check your settings. Try again.' }
  if (!readQuoteMarginSettings((org as { settings?: unknown } | null)?.settings).quickPricing) return { status: 404, error: 'Not found' }
  return null
}

export async function fastStartQuote(admin: SupabaseClient, ctx: { profile: Actor; viewer: ThreadViewer }, input: FastStartInput): Promise<FastStartResult> {
  const orgId = ctx.profile.org_id
  const db = orgDb(admin, orgId)
  const refused = await fastStartRefusal(admin, ctx.profile, ctx.viewer)
  if (refused) return { ok: false, ...refused }

  let customerId: string
  let matchedExisting = true
  let propertyId: string | null = null
  let address: string | null = null
  let lat: number | null = null
  let lng: number | null = null

  if (input.kind === 'existing') {
    // The same rule as "New deal" on a Customer File (add-on-opportunity): may edit customer records, customer inside their limit.
    const perms = await resolveEffectivePermissionNames(admin, ctx.profile.id, ctx.profile)
    if (!canEditCustomerRecordsFromPermissionNames(perms)) return { ok: false, status: 403, error: 'Forbidden' }
    if (!(await customerInScope(admin, orgId, categoryScopeOf(ctx.profile as never), input.customerId))) return { ok: false, status: 404, error: 'Customer not found' }
    customerId = input.customerId
    if (input.propertyId) {
      const p = await loadProperty(admin, orgId, input.propertyId, false)
      if (!p || p.customer_id !== customerId || !p.active) return { ok: false, status: 400, error: 'Pick one of this customer’s lots' }
      propertyId = p.id
      address = p.address_text || null
      lat = p.lat
      lng = p.lng
    }
  } else {
    const made = await createCustomerOnly(admin, { orgId, userId: ctx.profile.id, profile: ctx.profile as never, viewer: ctx.viewer }, { name: input.name, address_text: input.address, phone: input.phone, email: input.email }, { viewerMustOpen: true })
    if (!made.ok) return { ok: false, status: made.status, error: made.error }
    customerId = made.customerId
    matchedExisting = made.matchedExisting
    address = input.address
  }

  const { data: c, error: cErr } = await db.from('customers').select('id, name, email, phone, address_text, category').eq('id', customerId).maybeSingle()
  if (cErr) return { ok: false, status: 503, error: 'Could not load the customer. Try again.' }
  if (!c) return { ok: false, status: 404, error: 'Customer not found' }
  const customer = c as { id: string; name: string | null; email: string | null; phone: string | null; address_text: string | null; category: string | null }
  if (!address) address = customer.address_text

  // A second tap / retry from the same sheet: reuse the deal it already made.
  const note = fastStartNote(input.startKey)
  const { data: recent, error: recentErr } = await db
    .from('opportunities')
    .select('id, notes, property_id')
    .eq('customer_id', customerId)
    .eq('owner_user_id', ctx.profile.id)
    .gte('created_at', new Date(Date.now() - FAST_START_REUSE_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(10)
  if (recentErr) return { ok: false, status: 503, error: 'Could not check for a quote you just started. Try again.' }
  const same = ((recent ?? []) as Array<{ id: string; notes: string | null; property_id: string | null }>).find((o) => (o.notes ?? '').includes(note) && (o.property_id ?? null) === propertyId)
  if (same) return { ok: true, opportunityId: same.id, customerId, reused: true, matchedExisting }

  const { data: opp, error: insErr } = await insertCustomerDealWithLead(admin, orgId, ctx.profile.id, customer, {
    org_id: orgId,
    customer_id: customerId,
    owner_user_id: ctx.profile.id,
    status: 'open',
    address_text: address,
    lat,
    lng,
    ...(propertyId ? { property_id: propertyId } : {}),
    notes: note,
  }, 'id')
  const opportunityId = (opp as { id?: string } | null)?.id
  if (insErr || !opportunityId) return { ok: false, status: 500, error: 'Could not start the quote. Try again.' }
  // Audit row, like the other deal creators.
  await db.from('activities').insert({ org_id: orgId, customer_id: customerId, opportunity_id: opportunityId, user_id: ctx.profile.id, type: 'status_change', body: 'Quote started with Fast start.' })
  return { ok: true, opportunityId, customerId, reused: false, matchedExisting }
}
