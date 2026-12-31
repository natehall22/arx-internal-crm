/** The quotes Team Coaching counts, for one person's card and the table alike. Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

export type CoachQuote = { id: string; opportunity_id: string | null; status: string | null; sent_at: string | null; accepted_at: string | null; created_by: string | null }

/**
 * Quotes of someone at a company that does not sell by quote: only those really recorded as sent (there, most drafts are never marked sent
 * and an approved one is, so counting both would read as almost every quote approved). Approved = marked so, or its deal was sold; a deal
 * sold with no quote marked approved counts for its newest quote.
 */
export function sentQuotes<Q extends { opportunity_id: string | null; status: string | null; sent_at: string | null; accepted_at: string | null }>(quotes: readonly Q[], soldDeals: ReadonlySet<string>): Q[] {
  const yes = (q: Q) => !!q.accepted_at || q.status === 'accepted'
  const sent = quotes.filter((q) => q.sent_at)
  const said = new Set(sent.filter(yes).map((q) => q.opportunity_id))
  const newest = new Map<string, Q>()
  for (const q of sent) if (q.opportunity_id && soldDeals.has(q.opportunity_id) && !said.has(q.opportunity_id) && q.sent_at! > (newest.get(q.opportunity_id)?.sent_at ?? '')) newest.set(q.opportunity_id, q)
  return sent.map((q) => (q.opportunity_id && newest.get(q.opportunity_id) === q ? { ...q, status: 'accepted' } : q))
}

/** Every quote of the company, and whose it is: whoever has the deal (the person its sale would be credited to), else whoever wrote it. */
export async function quoteReader(admin: SupabaseClient, orgId: string): Promise<{ quotes: CoachQuote[]; ownerOf: (q: CoachQuote) => string | null }> {
  const db = orgDb(admin, orgId)
  const [quotes, deals] = await Promise.all([
    fetchSupabaseAllPages<CoachQuote>((a, b) => db.from('proposals').select('id, opportunity_id, status, sent_at, accepted_at, created_by').order('id').range(a, b)),
    fetchSupabaseAllPages<{ id: string; owner_user_id: string | null }>((a, b) => db.from('opportunities').select('id, owner_user_id').order('id').range(a, b)),
  ])
  const owner = new Map(deals.map((o) => [o.id, o.owner_user_id]))
  return { quotes, ownerOf: (q) => (q.opportunity_id ? owner.get(q.opportunity_id) : null) ?? q.created_by }
}
