import type { NextResponse } from 'next/server'

/**
 * Session refresh helpers — shared by middleware.ts and /api/auth/refresh.
 * Edge-runtime safe (fetch only, no Node APIs).
 * writeSessionCookies is the ONE writer of the session cookie (sign-in, refresh, two-step, password change); the reader is
 * lib/supabase/session-cookie.ts.
 */

/**
 * Most bytes of ENCODED value one cookie may hold. Browsers drop a cookie over 4,096 bytes without a word, and Safari counts the name
 * and the attributes too (2026-12-28: turning on two-step sign-in grew the cookie to 4,102 and iPhones looped back to /login).
 * Measured after encoding, because each quote and comma in the JSON travels as three bytes.
 */
const MAX_CHUNK_SIZE = 3500
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7 // 7 days — matches login route

/** Refresh when the access token is within this many seconds of expiry. */
export const REFRESH_BUFFER_SECONDS = 5 * 60

export type SupabaseSession = {
  access_token: string
  refresh_token: string
  expires_at?: number // unix seconds
  expires_in?: number
  token_type?: string
  user?: unknown
}

export function getSessionCookieName(): string {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = new URL(supabaseUrl).hostname.split('.')[0]
  return `sb-${projectRef}-auth-token`
}

export function isExpiringSoon(
  expiresAt: number | undefined,
  bufferSeconds: number = REFRESH_BUFFER_SECONDS
): boolean {
  if (!expiresAt) return false
  return Date.now() > (expiresAt - bufferSeconds) * 1000
}

export function isExpired(expiresAt: number | undefined): boolean {
  if (!expiresAt) return false
  return Date.now() > expiresAt * 1000
}

/**
 * Exchange a refresh token for a new session via the Supabase GoTrue
 * token endpoint. Returns null on any failure (caller decides fallback).
 * Note: Supabase rotates refresh tokens; the old token is reusable only
 * within the project's reuse interval (~10s default), which absorbs
 * near-simultaneous refreshes from parallel requests.
 */
export async function refreshSupabaseSession(
  refreshToken: string,
  signal?: AbortSignal
): Promise<SupabaseSession | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseKey) return null

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    })

    if (!res.ok) {
      console.log('session-refresh: token endpoint returned', res.status)
      return null
    }

    const data = await res.json()
    if (!data?.access_token || !data?.refresh_token) return null

    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at:
        data.expires_at ??
        (data.expires_in
          ? Math.floor(Date.now() / 1000) + Number(data.expires_in)
          : undefined),
      expires_in: data.expires_in,
      token_type: data.token_type,
      user: data.user,
    }
  } catch (e) {
    console.log('session-refresh: fetch failed', e instanceof Error ? e.message : e)
    return null
  }
}

/**
 * End THIS browser's session on the Supabase side (scope=local: other devices stay signed in), so a copied cookie or
 * refresh token stops working the moment the person logs out. An expired access token is first refreshed (the refresh keeps
 * the same session id) because GoTrue refuses to log out with a dead token. Best effort and time-boxed: the caller clears
 * the cookies whatever this returns. Returns true only when GoTrue confirmed the revoke.
 */
export async function revokeSupabaseSession(
  session: { access_token?: string; refresh_token?: string; expires_at?: number } | null,
  timeoutMs = 4000
): Promise<boolean> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseKey || !session) return false
  // ONE deadline around the refresh AND the logout call, and a race on top so a hang that ignores the signal still ends.
  const signal = AbortSignal.timeout(timeoutMs)
  const work = async (): Promise<boolean> => {
    let accessToken = session.access_token
    if ((!accessToken || isExpired(session.expires_at)) && session.refresh_token) {
      accessToken = (await refreshSupabaseSession(session.refresh_token, signal))?.access_token
    }
    if (!accessToken) return false
    const res = await fetch(`${supabaseUrl}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: { apikey: supabaseKey, Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal,
    })
    return res.ok
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work(),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs)
      }),
    ])
  } catch (e) {
    console.log('session-refresh: revoke failed', e instanceof Error ? e.message : e)
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Cut a cookie value into pieces that each stay within MAX_CHUNK_SIZE once encoded (whole characters only). */
function splitByEncodedSize(value: string): string[] {
  const pieces: string[] = []
  let piece = ''
  let size = 0
  for (const ch of Array.from(value)) {
    const chSize = encodeURIComponent(ch).length
    if (piece && size + chSize > MAX_CHUNK_SIZE) {
      pieces.push(piece)
      piece = ''
      size = 0
    }
    piece += ch
    size += chSize
  }
  pieces.push(piece)
  return pieces
}

/**
 * Write the session onto a response as a single or chunked cookie, and expire any leftover cookies from a previous
 * single/chunked layout so parsing never picks up stale ones. The Supabase `user` object is NOT stored: nothing reads it
 * (every request asks the server who the person is) and it is what made the cookie outgrow the browser limit.
 */
export function writeSessionCookies(
  res: NextResponse,
  existingCookieNames: string[],
  session: SupabaseSession,
  isSecure: boolean
): void {
  const cookieName = getSessionCookieName()
  const value = JSON.stringify({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
    expires_in: session.expires_in,
    token_type: session.token_type ?? 'bearer',
  })

  const options = {
    path: '/',
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax' as const,
    maxAge: COOKIE_MAX_AGE,
  }

  const written = new Set<string>()

  const pieces = splitByEncodedSize(value)
  pieces.forEach((piece, i) => {
    const name = pieces.length === 1 ? cookieName : `${cookieName}.${i}`
    res.cookies.set(name, piece, options)
    written.add(name)
  })

  for (const name of existingCookieNames) {
    if (
      !written.has(name) &&
      (name === cookieName || name.startsWith(`${cookieName}.`))
    ) {
      res.cookies.set(name, '', { ...options, maxAge: 0 })
    }
  }
}

/**
 * Every session cookie name to expire on logout: the single cookie and any chunk (`<name>.0`, `<name>.1`, …) present on the
 * request. The single name is always included so a logout with no cookie still answers with a clearing header.
 */
export function sessionCookieNamesToClear(existingCookieNames: string[], cookieName: string = getSessionCookieName()): string[] {
  const names = new Set<string>([cookieName])
  for (const name of existingCookieNames) {
    if (name === cookieName || name.startsWith(`${cookieName}.`)) names.add(name)
  }
  return Array.from(names)
}

/** Expire the session cookie (single or chunked) on a response, with the same path/flags the login route set it with. */
export function clearSessionCookies(res: NextResponse, existingCookieNames: string[], isSecure: boolean): void {
  for (const name of sessionCookieNamesToClear(existingCookieNames)) {
    res.cookies.set(name, '', { path: '/', httpOnly: true, secure: isSecure, sameSite: 'lax', maxAge: 0 })
  }
}
