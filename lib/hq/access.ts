/**
 * Who may open HQ (server only). THE one gate: every HQ page calls `requireHqPage`, every HQ route `requireHqApi`, and both ask
 * `resolveHq`. Anything short of a clear yes is a no:
 *   1. the request is on the HQ address and HQ is switched on (lib/hq/host.ts);
 *   2. a session cookie of this address (never a Bearer token, never a support session) that Supabase confirms;
 *   3. the person's id is in HQ_PEOPLE;
 *   4. the account belongs to NO company (no `users` row). A company's admins can reset the password and two-step of their own people,
 *      so an account inside a company could be taken over from there. HQ people sign in with an account of their own;
 *   5. two-step sign-in was passed in this session. Always; there is no grace time.
 * It never uses lib/auth.ts: that answers "which company", and HQ is no company.
 */
import { createClient } from '@supabase/supabase-js'
import { cookies, headers } from 'next/headers'
import { NextResponse } from 'next/server'
import { notFound, redirect } from 'next/navigation'

import { hqPeople, isHqHost } from '@/lib/hq/host'
import { hasVerifiedFactor, tokenAal } from '@/lib/mfa'
import { perRequest } from '@/lib/per-request'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { createServiceClient } from '@/lib/supabase/service'

export type HqPerson = { id: string; email: string; name: string }
export type HqResolution =
  | { status: 'ok'; person: HqPerson }
  | { status: 'two_step'; need: 'challenge' | 'enroll'; person: HqPerson; accessToken: string }
  | { status: 'off' | 'signed_out' | 'refused' | 'unavailable' }

type AuthUserLike = { id: string; email?: string | null; user_metadata?: Record<string, unknown> | null }

/** Is this account on the HQ list and in no company? Asked at sign-in and again on every request. */
export async function hqAccountCheck(userId: string): Promise<'ok' | 'refused' | 'unavailable'> {
  if (!hqPeople().includes(userId.toLowerCase())) return 'refused'
  try {
    // org-scope-ok: asks only whether this very sign-in belongs to a company at all (then it is refused); reads its own id, nothing else
    const { data, error } = await createServiceClient().from('users').select('id').eq('id', userId).limit(1)
    if (error || !Array.isArray(data)) return 'unavailable'
    return data.length === 0 ? 'ok' : 'refused'
  } catch {
    return 'unavailable'
  }
}

function personOf(u: AuthUserLike): HqPerson {
  const email = u.email ?? ''
  const full = u.user_metadata?.full_name
  return { id: u.id, email, name: (typeof full === 'string' && full.trim() ? full.trim() : email.split('@')[0] || 'HQ').slice(0, 80) }
}

export const resolveHq = perRequest(async (): Promise<HqResolution> => {
  if (!isHqHost(headers().get('host'))) return { status: 'off' }
  const token = getSupabaseSessionFromCookieStore(cookies())?.access_token
  if (!token) return { status: 'signed_out' }
  try {
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })
    const { data, error } = await supabase.auth.getUser(token)
    if (error || !data.user) return { status: typeof error?.status === 'number' && error.status >= 500 ? 'unavailable' : 'signed_out' }
    const account = await hqAccountCheck(data.user.id)
    if (account !== 'ok') return { status: account }
    const person = personOf(data.user)
    // The token was just confirmed above, so its two-step claim counts.
    if (tokenAal(token) !== 'aal2') return { status: 'two_step', need: hasVerifiedFactor(data.user) ? 'challenge' : 'enroll', person, accessToken: token }
    return { status: 'ok', person }
  } catch (e) {
    console.error('[hq] sign-in not readable', e instanceof Error ? e.message : e)
    return { status: 'unavailable' }
  }
})

/** For pages. Off (any company address, or HQ switched off) is a plain "not found". */
export async function requireHqPage(): Promise<HqPerson> {
  const r = await resolveHq()
  if (r.status === 'ok') return r.person
  if (r.status === 'off') notFound()
  if (r.status === 'two_step') redirect('/hq/two-step')
  redirect(r.status === 'signed_out' ? '/hq/login' : `/hq/login?problem=${r.status}`)
}

export const hqJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } })

/** For routes. */
export async function requireHqApi(): Promise<{ person: HqPerson; error?: undefined } | { person?: undefined; error: NextResponse }> {
  const r = await resolveHq()
  if (r.status === 'ok') return { person: r.person }
  if (r.status === 'signed_out' || r.status === 'two_step') return { error: hqJson({ error: 'Please sign in again.' }, 401) }
  if (r.status === 'unavailable') return { error: hqJson({ error: 'Not available right now. Try again.' }, 503) }
  return { error: hqJson({ error: 'Not found' }, 404) }
}
