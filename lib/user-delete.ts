import type { SupabaseClient } from '@supabase/supabase-js'
import { USER_HISTORY_COLUMNS } from '@/lib/user-history-columns'
import { isMissingTable } from '@/lib/supabase/errors'

/**
 * Deleting a person is only for someone who never did anything (a login invited by mistake). Anyone with history —
 * pay lines, time, leads, notes, contracts, audit rows, anything that names them — is turned off (deactivated), never
 * deleted: a delete cascades through payroll and nulls the owner on their leads.
 *
 * ONE door: SQL `delete_user_if_no_history` (migration 202612010180) locks the person, re-checks every table that
 * names them and deletes the user + their login-time leftovers in one transaction. If the function is not applied yet
 * we run the same check from `USER_HISTORY_COLUMNS` and delete with one statement (the grants go with the person
 * through ON DELETE CASCADE in the same statement, so a failure can never leave a login with no grants).
 */
export const HAS_HISTORY_MESSAGE = 'This person has history — deactivate them instead'

export type DeleteUserResult =
  | { ok: true }
  | { ok: false; code: 'not_found' | 'self' | 'super_admin' | 'has_history' | 'check_failed'; blocking?: string[] }

type Admin = SupabaseClient

function functionMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(String(error.message ?? ''))
}

/** Tables/columns (from USER_HISTORY_COLUMNS) that still hold a row naming this person. Throws on a read error we cannot explain. */
export async function findUserHistory(admin: Admin, userId: string): Promise<string[]> {
  const blocking: string[] = []
  const cols = USER_HISTORY_COLUMNS
  for (let i = 0; i < cols.length; i += 25) {
    const chunk = cols.slice(i, i + 25)
    const results = await Promise.all(
      chunk.map(async ([table, column]) => {
        // org-scope-ok: the id is the person's own, already checked to belong to the caller's company
        let q = admin.from(table).select('*', { count: 'exact', head: true }).eq(column, userId)
        if (table === 'users' && column === 'manager_user_id') q = q.neq('id', userId)
        const { count, error } = await q
        if (error) {
          // The table or column does not exist in this database: nothing recorded there.
          if (isMissingTable(error) || error.code === '42703' || error.code === 'PGRST204') return null
          throw new Error(`${table}.${column}: ${error.message}`)
        }
        return (count ?? 0) > 0 ? `${table}.${column}` : null
      })
    )
    for (const r of results) if (r) blocking.push(r)
  }
  return blocking
}

export async function deleteUserIfNoHistory(
  admin: Admin,
  args: { userId: string; orgId: string; actorId: string }
): Promise<DeleteUserResult> {
  const { data, error } = await admin.rpc('delete_user_if_no_history', {
    p_user_id: args.userId,
    p_org_id: args.orgId,
    p_actor_id: args.actorId,
  })
  if (!error) {
    const r = (data ?? {}) as { ok?: boolean; code?: string; blocking?: string[] }
    if (r.ok) return { ok: true }
    if (r.code === 'not_found' || r.code === 'self' || r.code === 'super_admin' || r.code === 'has_history') {
      return { ok: false, code: r.code, blocking: r.blocking }
    }
    return { ok: false, code: 'check_failed' }
  }
  if (!functionMissing(error)) {
    console.error('delete_user_if_no_history failed', error)
    return { ok: false, code: 'check_failed' }
  }

  // ---- Fallback (migration not applied): same rules in the app. ----
  if (args.userId === args.actorId) return { ok: false, code: 'self' }
  const { data: target } = await admin
    .from('users')
    .select('id, org_id, is_super_admin')
    .eq('id', args.userId)
    .eq('org_id', args.orgId)
    .maybeSingle()
  if (!target) return { ok: false, code: 'not_found' }
  if ((target as { is_super_admin?: boolean | null }).is_super_admin === true) return { ok: false, code: 'super_admin' }

  let blocking: string[]
  try {
    blocking = await findUserHistory(admin, args.userId)
  } catch (e) {
    console.error('user history check failed', e)
    return { ok: false, code: 'check_failed' }
  }
  // Their own setup leftovers are not history; everything else is.
  const ignorable = new Set([
    'user_permissions.user_id', 'user_settings.user_id', 'table_views.user_id', 'dashboard_settings.user_id',
    'announcement_dismissals.user_id', 'oauth_states.user_id', 'ai_oauth_codes.user_id', 'ai_oauth_grants.user_id',
    'mobile_device_tokens.user_id', 'user_google_tokens.user_id', 'user_microsoft_tokens.user_id',
    'time_feed_locks.user_id', 'notifications.recipient_user_id', 'team_closer_queue.user_id',
  ])
  blocking = blocking.filter((b) => !ignorable.has(b))
  if (blocking.length) return { ok: false, code: 'has_history', blocking }

  // ONE statement: the grants go with the person through ON DELETE CASCADE, never before it.
  const { error: delErr } = await admin.from('users').delete().eq('id', args.userId).eq('org_id', args.orgId)
  if (delErr) {
    if ((delErr as { code?: string }).code === '23503') return { ok: false, code: 'has_history', blocking: ['(unlisted reference)'] }
    console.error('user delete failed', delErr)
    return { ok: false, code: 'check_failed' }
  }
  return { ok: true }
}
