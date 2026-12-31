import { createClient } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'

import { hqAccountCheck } from '@/lib/hq/access'
import { isHqHost } from '@/lib/hq/host'
import { waitForFailureTarget } from '@/lib/login-refusal-timing'
import { clearLoginFailures, issueKnownDevice, KNOWN_DEVICE_MAX_AGE_SECONDS, knownDeviceCookieName, loginLockedFor, loginThrottleKeys, readKnownDevice, recordLoginFailure } from '@/lib/login-throttle'
import { clientIpFromRequest } from '@/lib/public-estimate-rate-limit'
import { createServiceClient } from '@/lib/supabase/service'
import { writeSessionCookies } from '@/lib/supabase/session-refresh'

export const dynamic = 'force-dynamic'

const go = (to: string) => new NextResponse(null, { status: 303, headers: { location: to, 'cache-control': 'no-store' } })

/**
 * Sign in to HQ. Its own door: a company sign-in (/api/auth/login) is never served on this address, and this one answers nowhere else.
 * The cookie is host-only, so it is not sent to any company's address. Same throttle and same "wrong" answer as the company sign-in,
 * so a right password for an account that may not come in looks like a wrong one.
 */
export async function POST(req: NextRequest) {
  if (!isHqHost(req.headers.get('host'))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const startedAt = Date.now()
  const back = async (problem: 'wrong' | 'wait' | 'unavailable') => {
    await waitForFailureTarget(startedAt)
    return go(`/hq/login?problem=${problem}`)
  }

  const form = await req.formData().catch(() => null)
  const email = String(form?.get('email') ?? '').trim()
  const password = String(form?.get('password') ?? '')
  if (!email || !password) return back('wrong')

  const admin = createServiceClient()
  // A browser that signed in here before answers only for its own tries, so a stranger guessing can't keep an owner out.
  const deviceId = readKnownDevice(req.cookies.get(knownDeviceCookieName(email))?.value, email)
  const keys = loginThrottleKeys(email, clientIpFromRequest(req), deviceId)
  if ((await loginLockedFor(admin, keys)) > 0) return back('wait')

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } })
  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  if (error || !data.session) {
    if (error?.status === 429) return back('wait')
    if (typeof error?.status === 'number' && error.status >= 500) return back('unavailable')
    await recordLoginFailure(admin, keys)
    return back('wrong')
  }

  const account = await hqAccountCheck(data.session.user.id)
  if (account !== 'ok') {
    // Ends only the session made a moment ago, never the person's other devices.
    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
    if (account === 'unavailable') return back('unavailable')
    await recordLoginFailure(admin, keys)
    return back('wrong')
  }

  await clearLoginFailures(admin, keys)
  const res = go('/hq/two-step')
  const device = issueKnownDevice(email, deviceId)
  if (device) res.cookies.set(device.name, device.value, { path: '/api/hq/login', httpOnly: true, secure: req.url.startsWith('https'), sameSite: 'lax', maxAge: KNOWN_DEVICE_MAX_AGE_SECONDS })
  writeSessionCookies(res, req.cookies.getAll().map((c) => c.name), data.session, req.url.startsWith('https'))
  return res
}
