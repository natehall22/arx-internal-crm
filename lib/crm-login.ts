/**
 * People with no CRM login (Nathan, 2026-12-22): a crew member who never signs in (the crew lead clocks the crew) but has an email
 * for pay previews. Made by the ONE user writer (`createTeamMember` with `no_login`), never a second user table.
 *
 * What blocks sign-in: the auth user has a random password nobody sees AND an auth ban (`NO_LOGIN_BAN`, the same ban a deactivated
 * person gets). The marker lives in two places written together: auth `app_metadata.crm_login = false` (always there) and
 * `users.crm_login = false` (migration 202612220110, for screens; tolerated missing). A reactivation (PUT active:true) lifts the ban
 * only when neither marker says "no login"; only an owner (`isOwnerProfile`) turns a login on (`enableCrmLogin`, Users screen PATCH
 * `enable_login`) — Nathan: "until an owner turns on a login later".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

/** The same "banned for ~100 years" a deactivated person gets (app/api/admin/users PUT). */
export const NO_LOGIN_BAN = '876000h'

/**
 * True when this person must NOT be able to sign in. Reads the column (tolerated missing) and the auth marker. Fails CLOSED: an
 * unreadable answer is 'unknown', and callers keep sign-in off for 'unknown'.
 */
export async function crmLoginState(admin: SupabaseClient, orgId: string, userId: string): Promise<'on' | 'off' | 'unknown'> {
  try {
    return await readCrmLoginState(admin, orgId, userId)
  } catch {
    return 'unknown'
  }
}

async function readCrmLoginState(admin: SupabaseClient, orgId: string, userId: string): Promise<'on' | 'off' | 'unknown'> {
  const { data: row, error } = await orgDb(admin, orgId).from('users').select('crm_login').eq('id', userId).maybeSingle()
  if (error && !isMissingColumn(error, 'crm_login')) return 'unknown'
  const col = error ? null : (row as { crm_login?: boolean | null } | null)?.crm_login
  if (col === false) return 'off'
  if (col === true) return 'on'
  // Before migration 202612220110 (or a person made before it): the auth marker written with the person. One retry on a failed read.
  for (let i = 0; i < 2; i++) {
    try {
      const { data, error: authErr } = await admin.auth.admin.getUserById(userId)
      if (!authErr && data?.user) return (data.user.app_metadata as Record<string, unknown> | undefined)?.crm_login === false ? 'off' : 'on'
    } catch {
      /* retried below */
    }
  }
  return 'unknown'
}

/** Saves `users.crm_login`; a database without the column is fine (the auth marker carries it). Never throws. */
export async function writeCrmLoginColumn(admin: SupabaseClient, orgId: string, userId: string, value: boolean): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('users').update({ crm_login: value }).eq('id', userId)
  if (error && !isMissingColumn(error, 'crm_login')) console.error('crm_login column not saved', error.message)
}

/**
 * Owner turns a login on: lift the ban (only for an ACTIVE person) and clear both markers. The person then sets a password from the
 * reset email the caller sends. Returns false when the auth update failed (nothing else is changed then).
 */
export async function enableCrmLogin(admin: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: 'none', app_metadata: { crm_login: true } })
  if (error) {
    console.error('enable login: auth update failed', error.message)
    return false
  }
  await writeCrmLoginColumn(admin, orgId, userId, true)
  return true
}
