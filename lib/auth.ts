import { redirect } from 'next/navigation'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { cookies, headers } from 'next/headers'
import type { User } from '@/lib/types/database'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { COMPANY_LOOKUP_UNAVAILABLE, deploymentOrgId, fenceAllowsOrg } from '@/lib/company-host'
import { getRequestCompanyFence } from '@/lib/company-host-server'
import { checkSupportSession, logSupportEvent, type SupportMarker } from '@/lib/support/access'
import { SAFE_METHODS, SUPPORT_REQUEST_HEADER, supportCookieFrom, supportRequestRefusal, verifySupportToken } from '@/lib/support/token'
import { perRequest } from '@/lib/per-request'
import { safeNextPath } from '@/lib/safe-next-path'
import { hasVerifiedFactor, mfaDecision, mfaRequiredFor, tokenAal, type MfaNeed } from '@/lib/mfa'
import { mfaGraceState, mfaRequiredInApp } from '@/lib/mfa-server'
import { profileGateRefusal } from '@/lib/supabase/active-session'

export type AuthContext = {
  authUser: {
    id: string
    email: string | null
  }
  profile: User
  /**
   * Present ONLY inside a support session (lib/support/access.ts): `profile` is then the acting-as user's and `support`
   * says who is really behind it. Set by `resolveSupport` below and nowhere else.
   */
  support?: SupportMarker
  /**
   * Two-step sign-in (lib/mfa.ts), set by resolveAuthUncached for a real sign-in (never inside a support session). `need` is
   * 'ok' on every context requireAuth / requireAuthApi hand out; only requireAuthForTwoStep sees 'challenge' / 'enroll'.
   */
  mfa?: { need: MfaNeed; required: boolean; enrolled: boolean; aal: 'aal1' | 'aal2'; graceEndsAt: string | null }
}

type AuthResolution =
  | { status: 'ok'; context: AuthContext }
  | { status: 'mfa_required'; context: AuthContext }
  | { status: 'no_session' }
  | { status: 'invalid_token' }
  | { status: 'no_profile' }
  | { status: 'inactive' }
  | { status: 'config_error' }
  | { status: 'company_unavailable' }

function getSessionFromCookies() {
  return getSupabaseSessionFromCookieStore(cookies())
}

// Extracts the access token from either the Authorization header (iOS/native)
// or the Supabase session cookie (web). Cookie auth is the fallback so existing
// web sessions are unaffected.
function getAccessToken(): string | null {
  try {
    const authHeader = headers().get('authorization') ?? headers().get('Authorization')
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7)
    }
  } catch {
    // headers() can throw outside of a request context (e.g. in tests)
  }
  return getSessionFromCookies()?.access_token ?? null
}

/**
 * Per-copy fence (env only). Each company's copy of the CRM sets env DEPLOYMENT_ORG_ID to its own org id.
 * Unset (or blank) = no fence. Used where there is no request host to consult (e.g. the leads webhook's
 * token check). resolveAuth uses the full company fence (`lib/company-host.ts`: DEPLOYMENT_ORG_ID, then the
 * company web address, then the iPhone company code), which includes this rule.
 */
export function profileAllowedOnThisDeployment(orgId: string | null | undefined): boolean {
  const pinned = deploymentOrgId()
  if (!pinned) return true
  return orgId === pinned
}

/**
 * Support session (lib/support/access.ts): the signed cookie + a fresh database check of the staff row, the company's live
 * grant (or always-on) and the acting-as user. The ONLY way another company's profile can come out of resolveAuth for someone who
 * is not that company's own user. Anything short of a fully valid session (no cookie, forged, expired, grant ended, staff
 * removed) returns null and the ordinary path runs — a support cookie never widens anything by being present.
 * The company fence applies to the ACTING profile's company, so a company's copy or address admits support only into itself.
 */
async function resolveSupport(): Promise<AuthResolution | null> {
  let cookieValue: string | null
  try {
    // The iPhone app and other Bearer callers authenticate their own token only: a support cookie never applies to them.
    const authHeader = headers().get('authorization') ?? ''
    if (/^bearer\s/i.test(authHeader)) return null
    cookieValue = supportCookieFrom(cookies())
  } catch {
    return null
  }
  if (!cookieValue) return null
  const payload = await verifySupportToken(cookieValue, 'session')
  if (!payload) return null
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return null
  const admin = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const checked = await checkSupportSession(admin, payload)
  if (checked.status !== 'ok') {
    console.error('requireAuth: support session refused', checked.reason)
    return null
  }
  const fence = await getRequestCompanyFence()
  if (fence.kind === 'closed' && fence.reason === 'lookup_error') return { status: 'company_unavailable' }
  if (!fenceAllowsOrg(fence, checked.profile.org_id)) {
    console.error('requireAuth: support session not allowed on this company address')
    return null
  }
  return {
    status: 'ok',
    context: { authUser: { id: checked.profile.id, email: checked.profile.email ?? null }, profile: checked.profile, support: checked.support },
  }
}

function isBearerRequest(): boolean {
  try {
    return /^bearer\s/i.test(headers().get('authorization') ?? '')
  } catch {
    return false
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The `sub` claim of an access token, read WITHOUT checking the signature — only so the profile read can start while Supabase
 * checks the token. Never trusted on its own: resolveAuthUncached uses the early read only when the verified user id equals it.
 */
export function unverifiedTokenSubject(token: string): string | null {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')))
    const sub = json && typeof json === 'object' ? (json as { sub?: unknown }).sub : null
    return typeof sub === 'string' && UUID_RE.test(sub) ? sub : null
  } catch {
    return null
  }
}

/**
 * One auth answer per server request: a page, its server components and helpers that each call requireAuth / getAuthContext share
 * ONE token check and ONE profile read. `perRequest` is React's request-scoped memo (lib/per-request.ts): it is empty at the start of
 * every request and never crosses requests, so two people or two companies can never share an answer (a plain call where there is
 * no request scope, e.g. jest). Keyed on the one boolean, so the support-ignoring answer (getRealAuthContext) is cached apart.
 * Every caller gets its own copy of the context, so a caller that changes the profile object cannot change another caller's.
 */
const resolveAuthOnce = perRequest((ignoreSupport: boolean): Promise<AuthResolution> => resolveAuthUncached({ ignoreSupport }))

async function resolveAuth(opts: { ignoreSupport?: boolean } = {}): Promise<AuthResolution> {
  const r = await resolveAuthOnce(opts.ignoreSupport === true)
  if (r.status !== 'ok' && r.status !== 'mfa_required') return r
  const c = r.context
  return { status: r.status, context: { ...c, authUser: { ...c.authUser }, profile: { ...c.profile }, ...(c.mfa ? { mfa: { ...c.mfa } } : {}) } }
}

async function resolveAuthUncached(opts: { ignoreSupport?: boolean } = {}): Promise<AuthResolution> {
  if (!opts.ignoreSupport) {
    const support = await resolveSupport()
    if (support) {
      // Every caller (requireAuth in a server action, getAuthContext, requireAuthApi) gets the same write rule.
      if (support.status === 'ok' && support.context.support) await enforceSupportWrites(support.context.support)
      return support
    }
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  const accessToken = getAccessToken()

  if (!accessToken) {
    console.log('requireAuth: No session cookie found')
    return { status: 'no_session' }
  }

  const supabase = createSupabaseClient(supabaseUrl, supabaseKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })

  const adminClient = serviceRoleKey
    ? createSupabaseClient(supabaseUrl, serviceRoleKey, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      })
    : null
  const readProfile = (id: string) =>
    // org-scope-ok: the sign-in identity read itself (by the verified user's own id); the company fence is applied to the row below.
    adminClient!.from('users').select('*').eq('id', id)

  // Start the profile read for the id the token claims while Supabase checks the token (one round trip instead of two in a row).
  // The early answer is used ONLY when the verified user id is that same id; otherwise it is thrown away and read again below.
  const claimedId = adminClient ? unverifiedTokenSubject(accessToken) : null
  const earlyProfile = claimedId ? Promise.resolve(readProfile(claimedId)) : null
  earlyProfile?.catch(() => undefined)

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(accessToken)

  if (authError || !user) {
    console.log('requireAuth: Token invalid or expired', authError?.message)
    return { status: 'invalid_token' }
  }

  if (!adminClient) {
    console.error('requireAuth: SUPABASE_SERVICE_ROLE_KEY is not set!')
    return { status: 'config_error' }
  }

  const { data: profiles, error: profileError } =
    earlyProfile && claimedId === user.id ? await earlyProfile : await readProfile(user.id)

  const profile = profiles?.[0]

  if (profileError || !profile) {
    console.error('User profile missing for auth user:', user.id, profileError)
    return { status: 'no_profile' }
  }

  const row = profile as User
  // Company fence: DEPLOYMENT_ORG_ID > the company web address > the iPhone company code (lib/company-host.ts).
  // A profile from any other company — or any request on an unknown company address — is treated as no profile.
  // The ONE gate (lib/supabase/active-session.ts), shared with the hand-rolled cookie routes (KR-4).
  const fence = await getRequestCompanyFence()
  const refusal = profileGateRefusal(row, fence)
  if (refusal === 'company_unavailable') {
    // Not "signed out": the company lookup failed. Surfaced as 503 so clients keep the session and retry.
    console.error('requireAuth: company lookup unavailable', user.id)
    return { status: 'company_unavailable' }
  }
  if (refusal === 'no_profile') {
    console.error('requireAuth: user not allowed on this company address', user.id, fence.kind === 'closed' ? fence.reason : 'other_org')
    return { status: 'no_profile' }
  }
  if (refusal === 'inactive') {
    console.log('requireAuth: user disabled in users.active', user.id)
    return { status: 'inactive' }
  }

  // Two-step sign-in: ONE check for every page and API (lib/mfa.ts mfaDecision). The token was verified by getUser above, so its
  // `aal` claim is trusted. The company grace window is read only for a required person with no app on a session below aal2.
  const required = mfaRequiredFor(row)
  const aal = tokenAal(accessToken)
  const enrolled = hasVerifiedFactor(user)
  let graceEndsAt: string | null = null
  let graceOpen = true
  if (required && aal !== 'aal2' && !enrolled) {
    const grace = await mfaGraceState(adminClient, row.org_id)
    graceOpen = grace.open
    graceEndsAt = grace.endsAt
  }
  let need = mfaDecision({ aal, enrolled, required, graceOpen })
  // "Require two-step set-up in the iPhone app" off (the default until the app has a set-up screen): a Bearer request may DEFER
  // set-up ('enroll'). Never 'challenge': anyone who has an app enters its code in the iPhone app too, or a password alone would open the API.
  if (need === 'enroll' && isBearerRequest() && !(await mfaRequiredInApp(adminClient, row.org_id))) need = 'ok'
  const context: AuthContext = {
    authUser: { id: user.id, email: user.email ?? null },
    profile: row,
    mfa: { need, required, enrolled, aal, graceEndsAt },
  }
  if (need !== 'ok') {
    console.log('requireAuth: two-step sign-in needed', user.id, need)
    return { status: 'mfa_required', context }
  }
  return { status: 'ok', context }
}

/**
 * Thrown by requireAuth / requireAuthApi when the company behind the web address could not be looked up. Not an
 * auth failure: API callers should answer 503 + `code: 'company_lookup_unavailable'` (middleware already does so
 * for /api on company addresses before the route runs), never 401.
 */
export class CompanyLookupUnavailableError extends Error {
  readonly code = COMPANY_LOOKUP_UNAVAILABLE
  constructor() {
    super('Service unavailable')
    this.name = 'CompanyLookupUnavailableError'
  }
}

/**
 * Thrown by requireAuthApi when the person must pass (or set up) two-step sign-in first. Routes' usual catch answers 401; the
 * iPhone app and pages can tell it apart by `code` (answer `{ error, code: 'mfa_required', need }` where a route chooses to).
 */
export class MfaRequiredError extends Error {
  readonly code = 'mfa_required'
  readonly status = 401
  constructor(readonly need: MfaNeed) {
    super('Two-step sign-in required')
    this.name = 'MfaRequiredError'
  }
}

/** Where a page sends someone who must pass two-step sign-in (one page for entering a code and for setting up an app). */
export const TWO_STEP_PATH = '/two-step'

/**
 * Optional auth for layouts — returns null if not signed in or disabled.
 */
export async function getAuthContext(): Promise<AuthContext | null> {
  const r = await resolveAuth()
  return r.status === 'ok' ? r.context : null
}

/**
 * The person's OWN signed-in identity, support session ignored (a support cookie is never consulted). Only for the staff side
 * (`/support`, lib/support/staff.ts): "who am I really", not "who am I acting as".
 */
export async function getRealAuthContext(): Promise<AuthContext | null> {
  const r = await resolveAuth({ ignoreSupport: true })
  return r.status === 'ok' ? r.context : null
}

/**
 * Why there is (or isn't) a usable session, for callers that must tell "sign in again" from "refused": `signed_out` = no session
 * cookie, or its token is invalid / expired; `refused` = a real session whose person may not be here (deactivated, another
 * company's profile on this address, no profile); `unavailable` = the company lookup is down (try later). Never throws.
 */
export async function sessionState(): Promise<'ok' | 'signed_out' | 'refused' | 'unavailable'> {
  try {
    const r = await resolveAuth()
    if (r.status === 'ok') return 'ok'
    if (r.status === 'no_session' || r.status === 'invalid_token') return 'signed_out'
    if (r.status === 'company_unavailable' || r.status === 'config_error') return 'unavailable'
    // 'mfa_required': a real session that may not do anything until two-step sign-in is passed.
    return 'refused'
  } catch {
    // A support write refused (lib/auth.ts enforceSupportWrites): a real session that may not do this.
    return 'refused'
  }
}

/**
 * Use in Server Components and pages - redirects to login on failure. `next` (a same-site path, checked by
 * `safeNextPath`) brings the person back to that page after they sign in.
 */
export async function requireAuth(opts?: { next?: string }): Promise<AuthContext> {
  const r = await resolveAuth()
  if (r.status === 'ok') return r.context
  if (r.status === 'company_unavailable') throw new CompanyLookupUnavailableError()
  if (r.status === 'inactive') {
    redirect('/login?inactive=1')
  }
  const next = safeNextPath(opts?.next, '')
  if (r.status === 'mfa_required') redirect(next ? `${TWO_STEP_PATH}?next=${encodeURIComponent(next)}` : TWO_STEP_PATH)
  redirect(next ? `/login?next=${encodeURIComponent(next)}` : '/login')
}

/**
 * Use in API routes - throws error instead of redirecting
 * Catch the error and return appropriate JSON response
 */
export async function requireAuthApi(): Promise<AuthContext> {
  const r = await resolveAuth()
  if (r.status === 'ok') return r.context
  if (r.status === 'company_unavailable') throw new CompanyLookupUnavailableError()
  if (r.status === 'inactive') {
    throw new Error('Account disabled')
  }
  if (r.status === 'mfa_required') throw new MfaRequiredError(r.context.mfa?.need ?? 'challenge')
  throw new Error('Unauthorized')
}

/**
 * ONLY for the two-step page and /api/auth/mfa: the signed-in person even when two-step sign-in is still needed (`context.mfa.need`),
 * plus their own access token (Bearer or cookie) for the factor calls. null = not signed in / refused. A support session is
 * returned with `support` set: callers refuse it (support never touches anyone's two-step sign-in).
 */
export async function requireAuthForTwoStep(): Promise<{ context: AuthContext; accessToken: string | null; bearer: boolean } | null> {
  const r = await resolveAuth()
  if (r.status === 'company_unavailable') throw new CompanyLookupUnavailableError()
  if (r.status !== 'ok' && r.status !== 'mfa_required') return null
  return { context: r.context, accessToken: r.context.support ? null : getAccessToken(), bearer: isBearerRequest() }
}

/**
 * Thrown by requireAuthApi when a support session may not make this write. Middleware already answers 403 "Support view mode"
 * before the route runs; this is the backstop (a route's own catch-all may turn it into a 401, which is still a refusal).
 */
export class SupportWriteRefusedError extends Error {
  readonly status = 403
  constructor(message: string) {
    super(message)
    this.name = 'SupportWriteRefusedError'
  }
}

/** One 'write' log row per request, however many times auth is resolved in it (keyed on the request's headers object). */
const loggedWrites = new WeakMap<object, Promise<void>>()

/**
 * View mode: every write is refused. Full mode: each write is logged first and refused if it cannot be logged; credential and
 * support-settings doors are refused in every mode (`supportRequestRefusal`, lib/support/token.ts — the same rule middleware
 * applies). The method and path come from middleware's header (never from the client: middleware deletes any copy and sets its
 * own); a missing or unreadable header inside a support session is treated as a write (fail closed).
 */
async function enforceSupportWrites(support: SupportMarker): Promise<void> {
  let raw = ''
  let reqKey: object | null = null
  try {
    const h = headers()
    reqKey = h as unknown as object
    raw = h.get(SUPPORT_REQUEST_HEADER) ?? ''
  } catch {
    raw = ''
  }
  const space = raw.indexOf(' ')
  const method = space > 0 ? raw.slice(0, space).toUpperCase() : ''
  const path = space > 0 ? raw.slice(space + 1) : ''
  const refusal = supportRequestRefusal(method, path, support.level)
  if (refusal) throw new SupportWriteRefusedError(refusal)
  if (method && SAFE_METHODS.has(method)) return
  const pending = reqKey ? loggedWrites.get(reqKey) : undefined
  if (pending) return pending
  const write = (async () => {
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) throw new SupportWriteRefusedError('Support write could not be recorded')
    const admin = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
    try {
      await logSupportEvent(admin, { orgId: support.orgId, staffUserId: support.staffUserId, actingAsUserId: support.actingAsUserId, level: 'full', event: 'write', detail: { method: method || 'unknown', route: path || 'unknown' } })
    } catch (e) {
      console.error('[support] write refused: could not record it', e)
      throw new SupportWriteRefusedError('Support write could not be recorded')
    }
  })()
  if (reqKey) loggedWrites.set(reqKey, write)
  return write
}
