import { NextRequest, NextResponse } from 'next/server'

import { TWO_STEP_PATH } from '@/lib/auth'
import { hasVerifiedFactor } from '@/lib/mfa'
import { safeNextPath } from '@/lib/safe-next-path'
import { SIGN_IN_PATH } from '@/lib/whats-new-landing'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { writeSessionCookies } from '@/lib/supabase/session-refresh'
import { waitForFailureTarget } from '@/lib/login-refusal-timing'
import {
  KNOWN_DEVICE_COOKIE_PATH,
  KNOWN_DEVICE_MAX_AGE_SECONDS,
  clearLoginFailures,
  issueKnownDevice,
  knownDeviceCookieName,
  loginLockedFor,
  loginLockedMessage,
  loginThrottleKeys,
  readKnownDevice,
  recordLoginFailure,
} from '@/lib/login-throttle'
import { clientIpFromRequest } from '@/lib/public-estimate-rate-limit'
import {
  COMPANY_CODE_HEADER,
  RESOLVED_LOOKUPS_HEADER,
  fenceAllowsOrg,
  resolveCompanyFence,
  verifyResolvedLookups,
} from '@/lib/company-host'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  url.pathname = '/login'
  return NextResponse.redirect(url, { status: 302 })
}

/**
 * Same words Supabase uses for a wrong password, so a right password for an account in ANOTHER company is
 * indistinguishable from a wrong one (no account / company enumeration).
 */
const GENERIC_LOGIN_ERROR = 'Invalid login credentials'
/** The only other answers: an outage and a rate limit. Neither says anything about the account. */
const UNAVAILABLE_LOGIN_ERROR = 'Sign-in is unavailable right now. Please try again.'
const RATE_LIMITED_LOGIN_ERROR = 'Too many attempts. Please wait a minute and try again.'

export async function POST(req: NextRequest) {
  const startedAt = Date.now()
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

  if (!supabaseUrl || !supabaseKey) {
    const errorUrl = new URL(req.url)
    errorUrl.pathname = '/login'
    errorUrl.searchParams.set('error', 'Server configuration error')
    return NextResponse.redirect(errorUrl, { status: 303 })
  }

  const formData = await req.formData()
  const email = String(formData.get('email') ?? '')
  const password = String(formData.get('password') ?? '')
  // Same-site path only (never another host); its query string survives (e.g. /oauth/resume/<ticket>).
  const askedPath = safeNextPath(formData.get('next'), '')
  const nextPath = askedPath || SIGN_IN_PATH

  const loginError = async (message: string) => {
    await waitForFailureTarget(startedAt)
    const errorUrl = new URL(req.url)
    errorUrl.pathname = '/login'
    errorUrl.searchParams.set('error', message)
    // Only a page that was asked for: the next try must not look as if one was.
    if (askedPath) errorUrl.searchParams.set('next', askedPath)
    return NextResponse.redirect(errorUrl, { status: 303 })
  }

  // Which company this address belongs to (lib/company-host.ts; middleware's signed lookup when present). Web sign-in
  // reads the host only — no company-code header. Every refusal below waits out the same floor and says the same thing.
  const host = req.headers.get('host') ?? req.nextUrl.host
  const resolved = await verifyResolvedLookups(req.headers.get(RESOLVED_LOOKUPS_HEADER), host, req.headers.get(COMPANY_CODE_HEADER))
  const fence = await resolveCompanyFence({ host, resolved: resolved ? { host: resolved.host } : null })
  if (fence.kind === 'closed') {
    return await loginError(fence.reason === 'lookup_error' ? UNAVAILABLE_LOGIN_ERROR : GENERIC_LOGIN_ERROR)
  }

  // Database-backed throttle per account + address, account and address (lib/login-throttle.ts; fails open before its
  // migration). A locked key is refused before the password is checked, with the same words for every account. From a
  // known device (signed cookie from an earlier sign-in) only that device's own key can refuse.
  const throttleDb = createServiceClient()
  const deviceId = readKnownDevice(req.cookies.get(knownDeviceCookieName(email))?.value, email)
  const throttleKeys = loginThrottleKeys(email, clientIpFromRequest(req), deviceId)
  const lockedFor = await loginLockedFor(throttleDb, throttleKeys)
  if (lockedFor > 0) return await loginError(loginLockedMessage(lockedFor))

  // Use regular supabase-js client for auth (not SSR)
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  })

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  })

  if (error || !data.session) {
    console.log('LOGIN error:', error?.message || 'No session')
    // A wrong password counts; an outage or Supabase's own rate limit does not (it says nothing about the password).
    if (error && error.status !== 429 && !(typeof error.status === 'number' && error.status >= 500)) await recordLoginFailure(throttleDb, throttleKeys)
    return await loginError(error?.status === 429 ? RATE_LIMITED_LOGIN_ERROR : GENERIC_LOGIN_ERROR)
  }

  // One profile read for both checks. On a fenced address it must succeed (fail closed); on the legacy address a
  // failed read lets the sign-in through, as before.
  type ProfileCheck = { org_id: string | null; active: boolean | null }
  const { profile, profileReadFailed } = await (async (): Promise<{ profile: ProfileCheck | null; profileReadFailed: boolean }> => {
    try {
      const { data: row, error: rowError } = await createServiceClient()
        .from('users')
        .select('org_id, active')
        .eq('id', data.session!.user.id)
        .maybeSingle()
      if (rowError) throw rowError
      return { profile: (row as ProfileCheck | null) ?? null, profileReadFailed: false }
    } catch (e) {
      console.error('LOGIN profile check:', e)
      return { profile: null, profileReadFailed: true }
    }
  })()

  const refuse = async (why: string) => {
    console.log('LOGIN refused:', why, data.session!.user.id)
    // Revoke only the session just created (scope 'local'), never the user's other devices.
    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
    // Counted like a wrong password, so the throttle can't tell an attacker which refusals had the right password.
    await recordLoginFailure(throttleDb, throttleKeys)
    return await loginError(GENERIC_LOGIN_ERROR)
  }
  if (fence.kind === 'org' && (profileReadFailed || !fenceAllowsOrg(fence, profile?.org_id))) {
    return await refuse('account is not in this company')
  }
  if (profile?.active === false) return await refuse('account disabled')

  await clearLoginFailures(throttleDb, throttleKeys)

  // Build redirect URL
  const redirectUrl = new URL(req.url)
  // Someone with an authenticator app goes to the code step carrying the page, so it is still there afterwards.
  const target = new URL(hasVerifiedFactor(data.user) ? `${TWO_STEP_PATH}?next=${encodeURIComponent(nextPath)}` : nextPath, redirectUrl.origin)
  redirectUrl.pathname = target.pathname
  redirectUrl.search = target.search

  // CREATE RESPONSE
  const res = NextResponse.redirect(redirectUrl, { status: 303 })

  // This browser is now a known device for this account (renewed each sign-in; sent only to this route).
  const device = issueKnownDevice(email, deviceId)
  if (device) {
    res.cookies.set(device.name, device.value, { path: KNOWN_DEVICE_COOKIE_PATH, httpOnly: true, secure: req.url.startsWith('https'), sameSite: 'lax', maxAge: KNOWN_DEVICE_MAX_AGE_SECONDS })
  }

  // The one session-cookie writer: sized for iPhones, and clears whatever an earlier session left behind.
  writeSessionCookies(res, req.cookies.getAll().map((c) => c.name), data.session, req.url.startsWith('https'))

  // The page only: its query can hold a customer's name, address or a search, and never belongs in a log.
  console.log('LOGIN success for user', data.session!.user.id, '- redirecting to', nextPath.split(/[?#]/)[0])
  return res
}
