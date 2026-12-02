import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Deleting a person is only for someone who never did anything (a login invited by mistake). Anyone with history —
 * pay lines, time, leads, notes, contracts, audit rows, anything that names them — is turned off (deactivated), never
 * deleted: a delete cascades through payroll and nulls the owner on their leads.
 *
 * ONE door: SQL `delete_user_if_no_history` (migration 202612010180, applied BEFORE this code) scans every place that
 * names them and deletes the user + their login-time leftovers in one transaction. There is no app-side fallback:
 * while the function is missing we refuse and delete nothing ('not_ready').
 */
export const HAS_HISTORY_MESSAGE = 'This person has history — deactivate them instead'
export const SETUP_ONLY_MESSAGE =
  'Remove them from territories, crews and as a manager first, or deactivate them'
export const NOT_READY_MESSAGE = "User delete isn't ready yet — deactivate them instead"

export type DeleteUserResult =
  | { ok: true }
  | {
      ok: false
      code: 'not_found' | 'self' | 'super_admin' | 'has_history' | 'check_failed' | 'not_ready'
      /** has_history only: 'setup_only' = just territory / crew / manager assignments. */
      reason?: 'history' | 'setup_only'
      blocking?: string[]
    }

type Admin = SupabaseClient

function functionMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(String(error.message ?? ''))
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
  if (error) {
    if (functionMissing(error)) return { ok: false, code: 'not_ready' }
    console.error('delete_user_if_no_history failed', error)
    return { ok: false, code: 'check_failed' }
  }
  const r = (data ?? {}) as { ok?: boolean; code?: string; reason?: string; blocking?: string[] }
  if (r.ok) return { ok: true }
  if (r.code === 'not_found' || r.code === 'self' || r.code === 'super_admin') return { ok: false, code: r.code }
  if (r.code === 'has_history') {
    return { ok: false, code: 'has_history', reason: r.reason === 'setup_only' ? 'setup_only' : 'history', blocking: r.blocking }
  }
  return { ok: false, code: 'check_failed' }
}
