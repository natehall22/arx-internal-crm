/**
 * The whole of middleware for the HQ address. null = not the HQ address: middleware.ts then does exactly what it always did.
 * On it, only HQ's own pages and API answer; every company page, API, sign-in and customer link is "not found".
 * Who may come in is decided by each page and route (lib/hq/access.ts), never here.
 */
import { NextResponse, type NextRequest } from 'next/server'

import { RESOLVED_LOOKUPS_HEADER } from '@/lib/company-host'
import { crossSiteWriteRefusal } from '@/lib/csrf-origin'
import { isHqHost } from '@/lib/hq/host'
import { isHqPath } from '@/lib/hq/path'
import { isPublicPath } from '@/lib/public-paths'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { isExpiringSoon, refreshSupabaseSession, writeSessionCookies } from '@/lib/supabase/session-refresh'
import { SUPPORT_REQUEST_HEADER } from '@/lib/support/token'

const noStore = { 'cache-control': 'no-store' }

export async function hqMiddleware(request: NextRequest): Promise<NextResponse | null> {
  const host = request.headers.get('host') ?? request.nextUrl.host
  if (!isHqHost(host)) return null
  const { pathname } = request.nextUrl

  const goTo = (to: string) => {
    const url = request.nextUrl.clone()
    url.pathname = to
    url.search = ''
    return NextResponse.redirect(url, { status: 307, headers: noStore })
  }
  if (pathname === '/') return goTo('/hq')
  // The product's own pictures (a plain file list, no data).
  if (pathname.startsWith('/brand/') && isPublicPath(pathname)) return NextResponse.next()
  const isApi = pathname.startsWith('/api/')
  if (!isHqPath(pathname) && !pathname.startsWith('/api/hq/')) {
    return isApi ? NextResponse.json({ error: 'Not found' }, { status: 404, headers: noStore }) : new NextResponse('Not found', { status: 404, headers: noStore })
  }

  if (isApi) {
    const refused = crossSiteWriteRefusal({
      method: request.method,
      pathname,
      host,
      origin: request.headers.get('origin'),
      referer: request.headers.get('referer'),
      // Always judged, cookies or not: sign-in itself is a write here.
      hasCookies: true,
      secFetchSite: request.headers.get('sec-fetch-site'),
    })
    if (refused) return NextResponse.json({ error: refused }, { status: 403, headers: noStore })
  }

  // A session about to run out is renewed, and this same request already uses the new one.
  const names = request.cookies.getAll().map((c) => c.name)
  const session = getSupabaseSessionFromCookieStore(request.cookies)
  // Signed out: straight to HQ's sign-in. (Only a shortcut: each page checks for itself.)
  if (!isApi && !session?.access_token && pathname !== '/hq/login') return goTo('/hq/login')
  const fresh = session?.refresh_token && isExpiringSoon(session.expires_at) ? await refreshSupabaseSession(session.refresh_token) : null
  const secure = request.url.startsWith('https')
  if (fresh) {
    const written = new NextResponse()
    writeSessionCookies(written, names, fresh, secure)
    for (const c of written.cookies.getAll()) {
      if (c.value) request.cookies.set(c.name, c.value)
      else request.cookies.delete(c.name)
    }
  }
  const headers = new Headers(request.headers)
  headers.delete(RESOLVED_LOOKUPS_HEADER)
  headers.delete(SUPPORT_REQUEST_HEADER)
  const res = NextResponse.next({ request: { headers } })
  if (fresh) writeSessionCookies(res, names, fresh, secure)
  return res
}

/** On any address but HQ's: an HQ path becomes a path that does not exist, so it answers exactly like one. null = not an HQ path. */
export function notHqHere(request: NextRequest, headers: Headers): NextResponse | null {
  const isApi = request.nextUrl.pathname.startsWith('/api/hq/')
  if (!isApi && !isHqPath(request.nextUrl.pathname)) return null
  const url = request.nextUrl.clone()
  url.pathname = isApi ? '/api/not-a-route' : '/not-a-page'
  return NextResponse.rewrite(url, { request: { headers } })
}
