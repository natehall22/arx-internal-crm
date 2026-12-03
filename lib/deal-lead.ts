import type { SupabaseClient } from '@supabase/supabase-js'

import { createDealLead, findCustomerLead } from '@/lib/new-deal'

export type DealForLead = { id: string; lead_id: string | null; customer_id: string | null; address_text: string | null }
export type DealCustomerRow = { name?: string | null; phone?: string | null; email?: string | null; address_text?: string | null; category?: string | null }

export type EnsureDealLead =
  | { ok: true; leadId: string; created: boolean }
  | { ok: false; code: 'customer_has_lead'; leadId: string | null }
  | { ok: false; code: 'error'; error: string }

/**
 * The lead a deal books its inspection through. Scheduling is lead-keyed AND geocodes the lead (a canvass pin), so a customer who
 * already has a lead must NEVER get a second one (lib/new-deal.ts rule): such a deal answers `customer_has_lead` and the booking is
 * done from that lead. Only a customer with no lead at all gets one, made by the same writer as a first deal (`createDealLead`) and
 * linked with a conditional update (two taps / tabs end with one lead). `created` = this call made it, so a failed booking can take it
 * back.
 */
export async function ensureDealLead(
  admin: SupabaseClient,
  orgId: string,
  ownerUserId: string,
  deal: DealForLead,
  customer: DealCustomerRow | null,
): Promise<EnsureDealLead> {
  if (deal.lead_id) return { ok: true, leadId: deal.lead_id, created: false }
  if (!deal.customer_id) return { ok: false, code: 'error', error: 'This deal has no customer.' }
  const existing = await findCustomerLead(admin, orgId, deal.customer_id)
  if (existing.failed) return { ok: false, code: 'error', error: 'Could not check the customer’s leads.' }
  if (existing.leadId) return { ok: false, code: 'customer_has_lead', leadId: existing.leadId }

  const made = await createDealLead(admin, orgId, ownerUserId, customer, deal.address_text)
  if (!made.ok) return { ok: false, code: 'error', error: made.error }
  const { data: linked, error } = await admin
    .from('opportunities')
    .update({ lead_id: made.id })
    .eq('id', deal.id)
    .eq('org_id', orgId)
    .is('lead_id', null)
    .select('id')
  if (!error && (linked?.length ?? 0) > 0) return { ok: true, leadId: made.id, created: true }
  // Lost the race (or the write failed): drop our lead and use whatever the deal holds now.
  await admin.from('leads').delete().eq('id', made.id).eq('org_id', orgId)
  const { data: now } = await admin.from('opportunities').select('lead_id').eq('id', deal.id).eq('org_id', orgId).maybeSingle()
  if (now?.lead_id) return { ok: true, leadId: now.lead_id as string, created: false }
  return { ok: false, code: 'error', error: 'Could not link a lead to this deal.' }
}

/**
 * Undo `ensureDealLead` when the booking that needed it failed. Only while the deal still holds THIS lead and nothing is booked on it.
 * The lead is deleted first (opportunities.lead_id is ON DELETE SET NULL, so the deal unlinks itself); a failed delete changes nothing.
 */
export async function releaseDealLead(admin: SupabaseClient, orgId: string, dealId: string, leadId: string): Promise<boolean> {
  const { data: deal } = await admin.from('opportunities').select('lead_id').eq('id', dealId).eq('org_id', orgId).maybeSingle()
  if (!deal || deal.lead_id !== leadId) return false
  const { data: appts, error: apptErr } = await admin.from('scheduled_appointments').select('id').eq('org_id', orgId).eq('lead_id', leadId).limit(1)
  if (apptErr || (appts?.length ?? 0) > 0) return false
  const { error } = await admin.from('leads').delete().eq('id', leadId).eq('org_id', orgId)
  if (error) {
    console.error('releaseDealLead: lead delete failed', error.message)
    return false
  }
  await admin.from('opportunities').update({ lead_id: null }).eq('id', dealId).eq('org_id', orgId).eq('lead_id', leadId)
  return true
}
