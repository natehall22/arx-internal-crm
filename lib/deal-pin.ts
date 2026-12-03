import type { SupabaseClient } from '@supabase/supabase-js'

export type PinnedDeal =
  | { ok: true; dealId: string; /** the lead already has another deal that is won or lost: its status must not move */ leadHasClosedDeal: boolean }
  | { ok: false; status: 404 | 409; error: string }

/**
 * An inspection booked for ONE deal on a lead (POST /api/canvass/lead with opportunity_id). The deal must be this company's, still open,
 * and belong to the lead (its own lead, or a deal of the customer who owns the lead). The caller pins the appointment, the closer
 * email and the calendar event to THIS deal instead of the lead's newest one.
 */
export async function resolvePinnedDeal(admin: SupabaseClient, orgId: string, leadId: string, dealId: string): Promise<PinnedDeal> {
  const { data: deal } = await admin.from('opportunities').select('id, status, customer_id, lead_id').eq('id', dealId).eq('org_id', orgId).maybeSingle()
  if (!deal) return { ok: false, status: 404, error: 'Deal not found' }
  if (deal.status === 'won' || deal.status === 'lost') return { ok: false, status: 409, error: 'This deal is closed.' }

  let belongs = deal.lead_id === leadId
  if (!belongs && deal.customer_id) {
    const [byLead, byDeal] = await Promise.all([
      admin.from('leads').select('id').eq('org_id', orgId).eq('id', leadId).eq('customer_id', deal.customer_id).limit(1),
      admin.from('opportunities').select('id').eq('org_id', orgId).eq('lead_id', leadId).eq('customer_id', deal.customer_id).limit(1),
    ])
    belongs = (byLead.data?.length ?? 0) > 0 || (byDeal.data?.length ?? 0) > 0
  }
  if (!belongs) return { ok: false, status: 404, error: 'Deal not found' }

  const { data: others } = await admin.from('opportunities').select('id').eq('org_id', orgId).eq('lead_id', leadId).neq('id', dealId).in('status', ['won', 'lost']).limit(1)
  return { ok: true, dealId: deal.id as string, leadHasClosedDeal: (others?.length ?? 0) > 0 }
}
