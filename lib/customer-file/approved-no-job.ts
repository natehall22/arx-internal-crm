import type { SupabaseClient } from '@supabase/supabase-js'

import { isAccepted } from '@/lib/contracts/live-quotes'
import { approvedNoJob, type ApprovedNoJob } from '@/lib/customer-file/stage'

type Quote = { id: string; status: string | null; accepted_at?: string | null; total?: number | string | null }

/** Reads the approvals behind a deal's accepted quotes and picks the one to open. Read only. The caller has found no job. */
export async function readApprovedNoJob(admin: SupabaseClient, orgId: string, quotes: Quote[], completedApprovalIds: string[]): Promise<ApprovedNoJob | null> {
  const accepted = quotes.filter((p) => p.status !== 'declined' && isAccepted(p))
  if (accepted.length === 0) return null
  const { data, error } = await admin.from('quote_approvals').select('id, proposal_id, total_cents, snapshot, approved_at').eq('org_id', orgId).in('proposal_id', accepted.map((p) => p.id))
  if (error) console.error('[approved-no-job] approvals read failed', error)
  return approvedNoJob(accepted, (data ?? []) as Parameters<typeof approvedNoJob>[1], completedApprovalIds)
}
