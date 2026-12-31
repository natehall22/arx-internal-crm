/** What Team Coaching's kept answers were read from, in a few tiny reads: a result, sale, visit, quote or goal saved since makes it another version. Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/** Each table's newest time and how many rows it has (a deleted row moves no time). `opportunities` and `proposals` have no trigger on updated_at, so their own dates are asked too. */
const WATCHED: readonly (readonly [table: string, column: string])[] = [
  ['inspection_status_updates', 'created_at'], ['opportunities', 'inspection_outcome_at'], ['opportunities', 'updated_at'], ['close_appointments', 'updated_at'],
  ['order_form_contracts', 'updated_at'], ['quote_approvals', 'approved_at'], ['scheduled_appointments', 'updated_at'],
  ['proposals', 'updated_at'], ['proposals', 'sent_at'], ['proposals', 'accepted_at'], ['user_incentive_goals', 'updated_at'],
]

/** Never throws: when it cannot be told, the answer is one that matches nothing, so the records are read again. */
export async function newestChange(admin: SupabaseClient, orgId: string): Promise<string> {
  const db = orgDb(admin, orgId)
  try {
    const seen = await Promise.all(WATCHED.map(async ([table, column]) => {
      const { data, count, error } = await db.from(table).select(column, { count: 'exact' }).order(column, { ascending: false, nullsFirst: false }).limit(1)
      if (error) throw error
      return `${count}@${((data ?? [])[0] as unknown as Record<string, string | null> | undefined)?.[column] ?? ''}`
    }))
    const { data, error } = await admin.from('orgs').select('updated_at').eq('id', orgId).maybeSingle()
    if (error) throw error
    return [...seen, (data as { updated_at?: string } | null)?.updated_at ?? ''].join('|')
  } catch (e) {
    console.error('[coaching] newest change', e instanceof Error ? e.message : e)
    return `unknown ${Date.now()} ${Math.random()}`
  }
}
