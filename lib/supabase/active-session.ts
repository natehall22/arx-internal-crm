/**
 * The ONE "may this signed-in person be here" rule after the token check: their profile exists, it belongs to the company this
 * request is fenced to (lib/company-host.ts), and it is active. `resolveAuth` (lib/auth.ts → requireAuthApi) uses
 * `profileGateRefusal`; the routes that still parse the session cookie by hand (Known Redundancy KR-4, all on
 * SUPPORT_OWN_TOKEN_ROUTES) call `getActiveSessionUser` in place of `auth.getUser(token)`, so a deactivated person, or a person
 * of another company on this address, gets 401 there too (security audit 2026-12-22, M3).
 *
 * Kept out of lib/auth.ts on purpose: those routes are tested in node jest, which cannot load lib/auth.ts (next/navigation). No
 * next/server import here either: cron and db libs load this module (through lib/auth.ts importers) in node-env jest.
 */
import { createClient, type User as AuthUser } from '@supabase/supabase-js'

import { fenceAllowsOrg, type CompanyFence } from '@/lib/company-host'
import { hasVerifiedFactor, tokenAal } from '@/lib/mfa'
import { getRequestCompanyFence } from '@/lib/company-host-server'
import { createServiceClient } from '@/lib/supabase/service'

export type ProfileGateRefusal = 'company_unavailable' | 'no_profile' | 'inactive'

/** Pure: why this profile row may not use this request (null = allowed). A missing row is `no_profile`. */
export function profileGateRefusal(
  row: { org_id?: string | null; active?: boolean | null } | null | undefined,
  fence: CompanyFence,
): ProfileGateRefusal | null {
  if (fence.kind === 'closed' && fence.reason === 'lookup_error') return 'company_unavailable'
  if (!row) return 'no_profile'
  if (!fenceAllowsOrg(fence, row.org_id)) return 'no_profile'
  if (row.active === false) return 'inactive'
  return null
}

/** Reads the person's row (service client) and applies `profileGateRefusal`. A failed read refuses (fail closed). */
export async function sessionUserRefusal(userId: string): Promise<ProfileGateRefusal | null> {
  try {
    const admin = createServiceClient()
    // org-scope-ok: the sign-in identity read itself (by the verified user's own id); the company fence is applied to the row.
    const { data, error } = await admin.from('users').select('org_id, active').eq('id', userId).maybeSingle()
    if (error) return 'no_profile'
    return profileGateRefusal(data as { org_id?: string | null; active?: boolean | null } | null, await getRequestCompanyFence())
  } catch (e) {
    console.error('sign-in gate: profile read failed', e instanceof Error ? e.message : e)
    return 'no_profile'
  }
}

/** `unavailable` = the company lookup failed: answer 503 (`companyLookupUnavailableResponse`, lib/supabase/company-unavailable-response.ts), never 401, like requireAuthApi. */
export type ActiveSessionUserResult = { data: { user: AuthUser | null }; error: { message: string } | null; unavailable?: boolean }

/**
 * Same answer shape as `supabase.auth.getUser(token)`, plus the active check, the company fence and two-step: `user` is null (with
 * an error) for a bad token, a missing profile, another company's profile on this address, a deactivated person, or a person
 * with an authenticator app whose session has not passed two-step (aal1).
 */
export async function getActiveSessionUser(accessToken: string | null | undefined): Promise<ActiveSessionUserResult> {
  if (!accessToken) return { data: { user: null }, error: { message: 'No session' } }
  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data, error } = await anon.auth.getUser(accessToken)
  const user = data?.user ?? null
  if (error || !user) return { data: { user: null }, error: { message: error?.message || 'Invalid session' } }
  // Two-step sign-in (lib/mfa.ts): someone who HAS an authenticator app must be on a session that passed it (aal2). The token was
  // just verified, so its aal claim is trusted. Set-up for required roles is asked by every page (resolveAuth), not here.
  if (tokenAal(accessToken) !== 'aal2' && hasVerifiedFactor(user)) {
    return { data: { user: null }, error: { message: 'Two-step sign-in required' } }
  }
  const refusal = await sessionUserRefusal(user.id)
  if (refusal) {
    console.log('hand-rolled auth: refused', user.id, refusal)
    if (refusal === 'company_unavailable') return { data: { user: null }, error: { message: 'Temporarily unavailable' }, unavailable: true }
    return { data: { user: null }, error: { message: refusal === 'inactive' ? 'Account disabled' : 'Unauthorized' } }
  }
  return { data: { user }, error: null }
}
