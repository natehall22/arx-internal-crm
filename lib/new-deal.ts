import type { SupabaseClient } from '@supabase/supabase-js'

import { createLeadRecord } from '@/lib/leads-create'
import { getOrgBrandResult } from '@/lib/org-brand'
import { loadOrgProfileStrict, newDealProjectType } from '@/lib/org-profile'

/**
 * The ONE place a new opportunity row is inserted with its `project_type` (the five creators call it: leads/[id]/opportunity,
 * inspections/status, canvass/lead ×2, customers/[id]/add-on-opportunity — Known Redundancy 15/29).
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

export type DealCustomer = { id: string; name?: string | null; email?: string | null; phone?: string | null; address_text?: string | null }

/**
 * A deal made from a CUSTOMER (the Customer File's "new deal / add-on", no lead behind it) still gets a lead: Leads, search, the
 * pipeline rule (`lead_in_pipeline`) and the reports all key on `opportunities.lead_id`, so a deal with none was invisible there.
 * The lead is written by the ONE lead writer (`createLeadRecord`), is born past 'new' (so the untouched-lead reminder never
 * fires for it), and carries the customer's contact details. `leads.customer_id` is deliberately NOT written (canvass reads it as
 * "existing customer"; the deal itself holds `customer_id`). If the deal insert fails the lead made for it is removed again.
 */
export async function insertCustomerDealWithLead(
  client: SupabaseClient,
  orgId: string,
  ownerUserId: string,
  customer: DealCustomer,
  row: Record<string, unknown>,
  columns?: string
) {
  const created = await createLeadRecord(client, orgId, ownerUserId, {
    homeowner_name: customer.name,
    phone: customer.phone,
    email: customer.email,
    address_text: row.address_text ?? customer.address_text,
    lat: row.lat,
    lng: row.lng,
    source: 'other',
    status: 'contacted',
    notes: typeof row.notes === 'string' ? row.notes : null,
  })
  if (!created.ok) return { data: null, error: { message: `Could not create the deal's lead: ${created.error}` } }
  const res = await insertOpportunityRow(client, orgId, { ...row, lead_id: created.id }, columns)
  if (res.error || !res.data) {
    await client.from('leads').delete().eq('id', created.id).eq('org_id', orgId)
  }
  return res
}
