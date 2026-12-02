import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunction } from '@/lib/org-settings'
import { orgDb } from '@/lib/supabase/org-db'

/**
 * THE writer of one key of `users.ui_prefs` (jobPageV2, fileSections, …). One SQL function, `set_user_ui_pref` (migration
 * 202612010180), changes only that key in one UPDATE, so saves of different keys never overwrite each other. Until it is applied,
 * ONLY a missing function falls back to read -> merge -> write; any other error is returned.
 */
export async function setUserPref(admin: SupabaseClient, who: { userId: string; orgId: string }, key: string, value: unknown): Promise<{ ok: boolean; found: boolean }> {
  const { data, error } = await admin.rpc('set_user_ui_pref', { p_user: who.userId, p_org: who.orgId, p_key: key, p_value: value })
  if (!error) return { ok: true, found: data === true }
  if (!isMissingFunction(error)) return { ok: false, found: false }
  const db = orgDb(admin, who.orgId)
  const { data: row } = await db.from('users').select('id, ui_prefs').eq('id', who.userId).maybeSingle()
  if (!row) return { ok: true, found: false }
  const prefs = { ...(((row as { ui_prefs?: Record<string, unknown> | null }).ui_prefs) ?? {}), [key]: value }
  const { error: writeError } = await db.from('users').update({ ui_prefs: prefs }).eq('id', who.userId)
  return { ok: !writeError, found: true }
}
