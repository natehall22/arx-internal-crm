import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The newest day each quote's link went out. `proposals.sent_at` is written once, on the first send, so a later send shows only
 * here. Read only; a failed read is an empty map (the line then says what the quote itself recorded).
 */
export async function lastLinkSends(admin: SupabaseClient, orgId: string, proposalIds: string[]): Promise<Map<string, string>> {
  const last = new Map<string, string>()
  if (proposalIds.length === 0) return last
  const { data, error } = await admin.from('quote_links').select('proposal_id, sent_at').eq('org_id', orgId).in('proposal_id', proposalIds)
  if (error) console.error('[last-sent] quote links read failed', error)
  for (const l of (data ?? []) as Array<{ proposal_id: string; sent_at: string | null }>) {
    if (l.sent_at && l.sent_at > (last.get(l.proposal_id) ?? '')) last.set(l.proposal_id, l.sent_at)
  }
  return last
}
