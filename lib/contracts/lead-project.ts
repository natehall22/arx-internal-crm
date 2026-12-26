/**
 * The project a deal takes over from its lead when it is signed (server only): one made before any deal was on it. A project that already
 * belongs to a deal is that deal's own, so a second deal on the same lead (a roof, later gutters) gets its own project and job.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/**
 * Tie the lead's loose project to this deal and return it, or null when there is none. The tie is one conditional write: of two deals
 * signed at once only one gets it, the other makes its own. Throws on a read or write error (the caller's retry decides), never "none".
 */
export async function claimLeadProject(admin: SupabaseClient, orgId: string, leadId: string, opportunityId: string): Promise<{ id: string; contract_pdf_path: string | null } | null> {
  const db = orgDb(admin, orgId)
  const { data: loose, error } = await db.from('projects').select('id').eq('lead_id', leadId).is('opportunity_id', null).order('created_at', { ascending: true }).limit(20)
  if (error) throw new Error(`lead project: ${error.message}`)
  for (const p of (loose ?? []) as Array<{ id: string }>) {
    const { data: tied, error: tieError } = await db.from('projects').update({ opportunity_id: opportunityId }).eq('id', p.id).is('opportunity_id', null).select('id, contract_pdf_path')
    if (tieError) throw new Error(`lead project: ${tieError.message}`)
    const mine = (tied as Array<{ id: string; contract_pdf_path: string | null }> | null)?.[0]
    if (mine) return mine
  }
  return null
}
