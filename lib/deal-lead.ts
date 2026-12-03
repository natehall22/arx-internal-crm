import type { SupabaseClient } from '@supabase/supabase-js'

import { createLeadRecord } from '@/lib/leads-create'

export type DealForLead = { id: string; lead_id: string | null; customer_id: string | null; address_text: string | null; category?: string | null }

/**
 * The lead a deal books its inspection through. A deal made from a customer when the customer already had a lead keeps `lead_id` null
 * (lib/new-deal.ts); the scheduler and the visit form are lead-keyed, so such a deal gets ITS OWN lead here, written by the one lead writer
 * and linked with a conditional update (two taps / two tabs end with one lead). `created` says this call made it, so a failed booking can
 * take it back. Never links the customer's older lead (its status follows the other deal).
 */
export async function ensureDealLead(
  admin: SupabaseClient,
  orgId: string,
  ownerUserId: string,
  deal: DealForLead,
  customer: { name?: string | null; phone?: string | null; email?: string | null; address_text?: string | null; category?: string | null } | null,
): Promise<{ ok: true; leadId: string; created: boolean } | { ok: false; error: string }> {
  if (deal.lead_id) return { ok: true, leadId: deal.lead_id, created: false }
  const made = await createLeadRecord(admin, orgId, ownerUserId, {
    homeowner_name: customer?.name,
    phone: customer?.phone,
    email: customer?.email,
    address_text: deal.address_text || customer?.address_text,
    source: 'other',
    channel: null,
    status: 'contacted',
    category: customer?.category || undefined,
  })
  if (!made.ok) return { ok: false, error: made.error }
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
  return { ok: false, error: 'Could not link a lead to this deal.' }
}

/** Undo `ensureDealLead` when the booking that needed it failed: only a lead this request made, and only while nothing else hangs on it. */
export async function releaseDealLead(admin: SupabaseClient, orgId: string, dealId: string, leadId: string): Promise<void> {
  const { data: appts } = await admin.from('scheduled_appointments').select('id').eq('org_id', orgId).eq('lead_id', leadId).limit(1)
  if ((appts?.length ?? 0) > 0) return
  await admin.from('opportunities').update({ lead_id: null }).eq('id', dealId).eq('org_id', orgId).eq('lead_id', leadId)
  await admin.from('leads').delete().eq('id', leadId).eq('org_id', orgId)
}
