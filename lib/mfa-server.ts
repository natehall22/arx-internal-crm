/**
 * Two-step sign-in (Supabase Auth TOTP MFA) — the server side. Rules: lib/mfa.ts + docs/rules/access-and-permissions.md.
 *
 * - Grace window: `orgs.settings.twoStep` = { graceDays, graceStartedAt }. graceStartedAt is written the first time the company
 *   needs it (the first required person seen without an app), so "7 days" counts from deploy, not from a constant date.
 * - Factor calls (enroll / challenge / verify / unenroll) go to GoTrue's REST API with the person's OWN access token, so they work
 *   the same for the browser cookie and the iPhone app's Bearer token.
 * - Backup codes: Supabase has none, so we keep them: 10 one-time codes, stored ONLY as keyed hashes (HMAC with the service key)
 *   in the auth user's `app_metadata.mfa_backup` (server-writable only; no table, no migration). A code removes the person's
 *   authenticator apps so they can set up a new phone; it never grants a two-step session by itself.
 * - Audit: `permission_audit` rows with permission_name 'two_step_sign_in' (set up = 'grant', removed / reset = 'default').
 */
import { createHmac, randomInt, timingSafeEqual } from 'crypto'
import { AuthError, type SupabaseClient, type User as AuthUser } from '@supabase/supabase-js'

import { hasVerifiedFactor, MFA_BACKUP_CODE_COUNT, readMfaSettings, mfaGraceEndsAt, mfaGraceOpen, tokenAal, type MfaSettings } from '@/lib/mfa'
import { mergeOrgSettings } from '@/lib/org-settings'
import { orgDb } from '@/lib/supabase/org-db'

export const MFA_AUDIT_PERMISSION = 'two_step_sign_in'

/** The company's two-step settings; starts the grace clock (once) when it has not started yet. Never throws. */
export async function loadMfaSettings(admin: SupabaseClient, orgId: string | null | undefined, opts: { startClock?: boolean } = {}): Promise<MfaSettings> {
  if (!orgId) return readMfaSettings(null)
  try {
    const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    if (error) throw error
    const s = readMfaSettings((data as { settings?: unknown } | null)?.settings)
    if (s.graceStartedAt || !opts.startClock) return s
    const startedAt = new Date().toISOString()
    const saved = await mergeOrgSettings(admin, orgId, { graceStartedAt: startedAt }, { path: ['twoStep'] })
    if (saved.error) console.error('[mfa] could not start the grace clock', saved.error)
    return { ...s, graceStartedAt: startedAt }
  } catch (e) {
    // Grace only ever matters for a person with NO authenticator app (they could set one up anyway), so an unreadable
    // setting leaves the window open rather than shutting people out of the CRM.
    console.error('[mfa] could not read two-step settings', e)
    return readMfaSettings(null)
  }
}

/** Is the company's grace window open for a required person who has no app yet? */
export async function mfaGraceState(admin: SupabaseClient, orgId: string | null | undefined): Promise<{ open: boolean; endsAt: string }> {
  const s = await loadMfaSettings(admin, orgId, { startClock: true })
  return { open: mfaGraceOpen(s), endsAt: mfaGraceEndsAt(s) }
}

type AuthLike = Pick<SupabaseClient['auth'], 'getUser' | 'getSession'>
type UserResponse = Awaited<ReturnType<SupabaseClient['auth']['getUser']>>

/**
 * Drop-in for `client.auth.getUser(token)` in the older routes that check the token by hand (Known Redundancy 3b). Same answer,
 * except a person who HAS an authenticator app but whose session has not passed two-step (aal1) gets "no user" (→ their 401).
 * Required people with no app are sent to set one up by every page (resolveAuth); these routes do not read the profile, and an
 * app-less account cannot be protected from a password thief anyway (the thief could set up their own app).
 * A blank token behaves like the plain call: the client's own session.
 */
export async function getUserMfaChecked(client: { auth: AuthLike }, token?: string | null): Promise<UserResponse> {
  const res = token ? await client.auth.getUser(token) : await client.auth.getUser()
  const user = res.data.user
  if (!user || !hasVerifiedFactor(user)) return res
  let t = token || null
  if (!t) {
    const { data } = await client.auth.getSession()
    t = data.session?.access_token ?? null
  }
  if (tokenAal(t) !== 'aal2') {
    return { data: { user: null }, error: new AuthError('Two-step sign-in required', 401, 'mfa_required') } as UserResponse
  }
  return res
}

// ---------------------------------------------------------------------------------------------------------------------------
// GoTrue factor calls with the person's own token.

type GoTrueAnswer<T> = { ok: true; data: T } | { ok: false; status: number; message: string }

async function gotrue<T>(method: 'GET' | 'POST' | 'DELETE', path: string, token: string, body?: unknown): Promise<GoTrueAnswer<T>> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return { ok: false, status: 500, message: 'Server configuration error' }
  try {
    const res = await fetch(`${url}/auth/v1${path}`, {
      method,
      headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    })
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok) return { ok: false, status: res.status, message: String(json?.msg ?? json?.message ?? json?.error_description ?? 'Request failed') }
    return { ok: true, data: json as T }
  } catch (e) {
    return { ok: false, status: 503, message: e instanceof Error ? e.message : 'Network error' }
  }
}

export type GoTrueFactor = { id: string; factor_type: string; status: string; friendly_name?: string | null; created_at?: string }
export type GoTrueSession = { access_token: string; refresh_token: string; expires_in: number; expires_at?: number; token_type?: string; user?: AuthUser }

/** The person's own factors, fresh from Supabase (verified and half-finished). */
export async function listOwnFactors(token: string): Promise<GoTrueFactor[] | null> {
  const r = await gotrue<{ factors?: GoTrueFactor[] }>('GET', '/user', token)
  return r.ok ? (r.data.factors ?? []) : null
}

/** Start setting up an authenticator app. Clears any half-finished set-up first (Supabase refuses a second one). */
export async function enrollTotp(token: string, issuer: string): Promise<GoTrueAnswer<{ factorId: string; secret: string; uri: string }>> {
  const factors = await listOwnFactors(token)
  if (!factors) return { ok: false, status: 401, message: 'Session expired' }
  for (const f of factors.filter((x) => x.status !== 'verified')) await gotrue('DELETE', `/factors/${f.id}`, token)
  const r = await gotrue<{ id: string; totp?: { secret?: string; uri?: string } }>('POST', '/factors', token, {
    factor_type: 'totp',
    friendly_name: `Authenticator ${new Date().toISOString().slice(0, 16)}`,
    issuer,
  })
  if (!r.ok) return r
  return { ok: true, data: { factorId: r.data.id, secret: r.data.totp?.secret ?? '', uri: r.data.totp?.uri ?? '' } }
}

/** Check a 6-digit code (challenge + verify). On success Supabase answers a NEW session at aal2. */
export async function verifyTotp(token: string, factorId: string, code: string): Promise<GoTrueAnswer<GoTrueSession>> {
  const ch = await gotrue<{ id: string }>('POST', `/factors/${encodeURIComponent(factorId)}/challenge`, token, {})
  if (!ch.ok) return ch
  const v = await gotrue<GoTrueSession>('POST', `/factors/${encodeURIComponent(factorId)}/verify`, token, { challenge_id: ch.data.id, code })
  if (!v.ok) return v
  return { ok: true, data: { ...v.data, expires_at: v.data.expires_at ?? Math.floor(Date.now() / 1000) + Number(v.data.expires_in || 3600) } }
}

/** Remove every authenticator app of a person (service client). Returns how many were removed, or null on failure. */
export async function removeAllFactors(admin: SupabaseClient, userId: string): Promise<number | null> {
  try {
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId })
    if (error) throw error
    let n = 0
    for (const f of data?.factors ?? []) {
      const { error: delError } = await admin.auth.admin.mfa.deleteFactor({ userId, id: f.id })
      if (delError) throw delError
      n++
    }
    return n
  } catch (e) {
    console.error('[mfa] could not remove factors', userId, e)
    return null
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Backup codes.

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no I, O, 0, 1

function backupKey(): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!k) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set')
  return k
}

export function hashBackupCode(userId: string, normalizedCode: string): string {
  return createHmac('sha256', backupKey()).update(`mfa-backup:${userId}:${normalizedCode}`).digest('hex').slice(0, 32)
}

export function generateBackupCodes(n: number = MFA_BACKUP_CODE_COUNT): string[] {
  return Array.from({ length: n }, () => {
    let s = ''
    for (let i = 0; i < 10; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    return `${s.slice(0, 5)}-${s.slice(5)}`
  })
}

function storedHashes(user: { app_metadata?: Record<string, unknown> } | null | undefined): string[] {
  const v = user?.app_metadata?.mfa_backup
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** Make a fresh set (old codes stop working). Returns the codes to show ONCE, or null if they could not be saved. */
export async function issueBackupCodes(admin: SupabaseClient, userId: string): Promise<string[] | null> {
  const codes = generateBackupCodes()
  const hashes = codes.map((c) => hashBackupCode(userId, c.replace('-', '')))
  const { error } = await admin.auth.admin.updateUserById(userId, { app_metadata: { mfa_backup: hashes } })
  if (error) {
    console.error('[mfa] could not save backup codes', userId, error.message)
    return null
  }
  return codes
}

export async function backupCodesLeft(admin: SupabaseClient, userId: string): Promise<number> {
  const { data } = await admin.auth.admin.getUserById(userId)
  return storedHashes(data?.user).length
}

/** Use one backup code: true = it matched and is now spent. */
export async function spendBackupCode(admin: SupabaseClient, userId: string, normalizedCode: string): Promise<boolean> {
  const { data, error } = await admin.auth.admin.getUserById(userId)
  if (error || !data?.user) return false
  const hashes = storedHashes(data.user)
  const want = Buffer.from(hashBackupCode(userId, normalizedCode))
  const idx = hashes.findIndex((h) => h.length === want.length && timingSafeEqual(Buffer.from(h), want))
  if (idx < 0) return false
  const rest = hashes.filter((_, i) => i !== idx)
  const { error: saveError } = await admin.auth.admin.updateUserById(userId, { app_metadata: { mfa_backup: rest } })
  return !saveError
}

export async function clearBackupCodes(admin: SupabaseClient, userId: string): Promise<void> {
  await admin.auth.admin.updateUserById(userId, { app_metadata: { mfa_backup: null } })
}

/** One audit row (who did what to whose two-step sign-in). Throws if it cannot be written: callers that must be audited refuse. */
export async function logMfaEvent(
  admin: SupabaseClient,
  row: { orgId: string; actorUserId: string; targetUserId: string; action: 'grant' | 'default'; before: string; after: string }
): Promise<void> {
  const { error } = await orgDb(admin, row.orgId).from('permission_audit').insert({
    actor_user_id: row.actorUserId,
    target_user_id: row.targetUserId,
    permission_name: MFA_AUDIT_PERMISSION,
    action: row.action,
    before_state: row.before,
    after_state: row.after,
  })
  if (error) throw new Error(`two-step audit failed: ${error.message}`)
}
