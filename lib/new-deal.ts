import type { SupabaseClient } from '@supabase/supabase-js'

import { createLeadRecord } from '@/lib/leads-create'
import { getOrgBrandResult } from '@/lib/org-brand'
import { loadOrgProfileStrict, newDealProjectType } from '@/lib/org-profile'

/**
 * The ONE place a new opportunity row is inserted with its `project_type` (the five creators call it: leads/[id]/opportunity,
 * inspections/status, canvass/lead ×2, customers/[id]/add-on-opportunity, and the door soft wash sale lib/soft-wash-db.ts — Known Redundancy 15/29).
 *
 * Type: roofing company → 'roofing'; any other profile → 'other' (needs migration 202611300060 on the enum). If the profile
 * cannot be read, the original company stays 'roofing' and everyone else gets 'other' (never silently "roofing" for another
 * company when that can be told). If the database does not know 'other' yet (deploy-order slip, Postgres 22P02), the insert is
 * retried once as 'roofing' and logged, so deal creation never fails on the type.
 */
export async function dealProjectTypeFor(client: SupabaseClient, orgId: string): Promise<'roofing' | 'other'> {
  const { profile, ok } = await loadOrgProfileStrict(client, orgId)
  if (ok) return newDealProjectType(profile)
  const brand = await getOrgBrandResult(client, orgId).catch(() => null)
  return brand?.ok && !brand.brand.original ? 'other' : 'roofing'
}

export async function insertOpportunityRow(
  client: SupabaseClient,
  orgId: string,
  row: Record<string, unknown>,
  columns?: string
) {
  const preferred = await dealProjectTypeFor(client, orgId)
  const run = (projectType: string) => {
    const q = client.from('opportunities').insert({ ...row, project_type: projectType })
    return columns ? q.select(columns).single() : q.select().single()
  }
  let res = await run(preferred)
  if (res.error && preferred !== 'roofing' && (res.error as { code?: string }).code === '22P02') {
    console.error("[new-deal] project_type 'other' is not in the database enum yet (apply migration 202611300060); retrying as 'roofing'")
    res = await run('roofing')
  }
  return res
}

export type DealCustomer = { id: string; name?: string | null; email?: string | null; phone?: string | null; address_text?: string | null; category?: string | null }

/**
 * The customer's existing lead (the lead's own customer link, or a lead on any of their deals), if any. `failed` = a read failed:
 * callers treat that as "has a lead" so a duplicate is never made on a blip.
 */
export async function findCustomerLead(client: SupabaseClient, orgId: string, customerId: string): Promise<{ leadId: string | null; failed: boolean }> {
  const [byLead, byDeal] = await Promise.all([
    client.from('leads').select('id').eq('org_id', orgId).eq('customer_id', customerId).order('created_at', { ascending: false }).limit(1),
    client.from('opportunities').select('lead_id').eq('org_id', orgId).eq('customer_id', customerId).not('lead_id', 'is', null).order('created_at', { ascending: false }).limit(1),
  ])
  if (byLead.error || byDeal.error) return { leadId: null, failed: true }
  const ids = [byLead.data?.[0]?.id, byDeal.data?.[0]?.lead_id].filter((x): x is string => typeof x === 'string')
  if (ids.length <= 1) return { leadId: ids[0] ?? null, failed: false }
  if (ids[0] === ids[1]) return { leadId: ids[0], failed: false }
  // Two candidates: the newest lead wins, always the same one for the same data.
  const { data, error } = await client.from('leads').select('id').eq('org_id', orgId).in('id', ids).order('created_at', { ascending: false }).limit(1)
  if (error) return { leadId: null, failed: true }
  return { leadId: (data?.[0]?.id as string | undefined) ?? ids[0], failed: false }
}

async function customerHasLead(client: SupabaseClient, orgId: string, customerId: string): Promise<boolean> {
  const r = await findCustomerLead(client, orgId, customerId)
  return r.failed || r.leadId !== null
}

/**
 * THE writer of a deal's own lead (a customer's FIRST deal, or a deal booking its inspection): the one lead writer
 * (`createLeadRecord`), no lat/lng, channel null, no closer, born past 'new'. Callers have already checked the customer has no lead.
 * Note: scheduling an inspection on a lead geocodes it (ensureLeadHasMapPinOrThrow in /api/canvass/lead), which is why a customer
 * with a lead must never get a second one.
 */
export function createDealLead(client: SupabaseClient, orgId: string, ownerUserId: string, customer: Partial<DealCustomer> | null, address: unknown, notes?: unknown) {
  return createLeadRecord(client, orgId, ownerUserId, {
    homeowner_name: customer?.name,
    phone: customer?.phone,
    email: customer?.email,
    address_text: address || customer?.address_text,
    source: 'other',
    channel: null,
    status: 'contacted',
    notes: typeof notes === 'string' ? notes : null,
    category: customer?.category || undefined,
  })
}

/**
 * A deal made from a CUSTOMER with no lead behind it (the Customer File's "new deal / add-on") gets a lead ONLY when the customer
 * has no lead at all (their first deal): Leads, search, the pipeline rule (`lead_in_pipeline`) and the reports all key on
 * `opportunities.lead_id`, so that first deal was invisible there. A customer who already has a lead keeps the add-on deal with
 * `lead_id` null (it shows in the Pipeline Deals view); it is never linked to the old lead, because lost / contract routes write the
 * deal status onto its lead.
 * The lead is written by the ONE lead writer (`createLeadRecord`): no lat/lng (a lead with coordinates is a canvass pin), channel
 * null, no closer, category from the customer, born past 'new' (the untouched-lead reminder never fires for it). `leads.customer_id`
 * is NOT written (canvass reads it as "existing customer"; the deal holds `customer_id`). If the deal insert fails or throws, the
 * lead made for it is removed again.
 */
export async function insertCustomerDealWithLead(
  client: SupabaseClient,
  orgId: string,
  ownerUserId: string,
  customer: DealCustomer,
  row: Record<string, unknown>,
  columns?: string
) {
  if (await customerHasLead(client, orgId, customer.id)) return insertOpportunityRow(client, orgId, { ...row, lead_id: null }, columns)
  const created = await createDealLead(client, orgId, ownerUserId, customer, row.address_text, row.notes)
  if (!created.ok) return { data: null, error: { message: `Could not create the deal's lead: ${created.error}` } }
  const removeLead = () => client.from('leads').delete().eq('id', created.id).eq('org_id', orgId)
  try {
    const res = await insertOpportunityRow(client, orgId, { ...row, lead_id: created.id }, columns)
    if (res.error || !res.data) await removeLead()
    return res
  } catch (e) {
    await removeLead()
    throw e
  }
}
