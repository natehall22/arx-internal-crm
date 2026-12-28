import { type NextRequest, NextResponse } from 'next/server'
import { isPublicPath } from '@/lib/public-paths'
import { oldAddressMove } from '@/lib/old-address'
import { devHarnessAllowed } from '@/lib/dev-harness'
import { safeNextPath } from '@/lib/safe-next-path'
import {
  COMPANY_CODE_HEADER,
  COMPANY_LOOKUP_UNAVAILABLE,
  RESOLVED_LOOKUPS_HEADER,
  appBaseDomain,
  classifyHost,
  companyAppUrl,
  deploymentOrgId,
  lookupCompanyBySubdomain,
  lookupSubdomainAlias,
  normalizeSubdomain,
  signResolvedLookups,
  type ResolvedLookups,
} from '@/lib/company-host'
import { SAFE_METHODS, SUPPORT_REQUEST_HEADER, supportCookieFrom, supportRequestRefusal, verifySupportToken } from '@/lib/support/token'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { crossSiteWriteRefusal } from '@/lib/csrf-origin'
import {
  isExpired,
  isExpiringSoon,
  refreshSupabaseSession,
  writeSessionCookies,
} from '@/lib/supabase/session-refresh'

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Company web address (<company>.<APP_BASE_DOMAIN>): a name that is no company gets a 404 on EVERY page and
  // API — public or not — so it can never show another company's login; a failed lookup is 503 with
  // code company_lookup_unavailable (never 401, so clients keep their session). Off while APP_BASE_DOMAIN is unset.
  const gate = await companyHostGate(request)
  if (gate.response) return gate.response
  // Every pass-through carries the gate's lookups (signed) and never a client-sent copy of that header.
  // Support session (lib/support/): a cookie WE signed. Middleware only reads it (signature + expiry); resolveAuth re-checks the
  // grant on every request. It adds the method + path header resolveAuth enforces writes with (a client-sent copy was deleted in
  // the gate), and in view-only mode refuses every write itself with a 403, before any route or server action runs.
  const support = await verifySupportToken(supportCookieFrom(request.cookies), 'session')
  if (support) {
    gate.requestHeaders.set(SUPPORT_REQUEST_HEADER, `${request.method.toUpperCase()} ${pathname}`)
    const refusal = supportRequestRefusal(request.method, pathname, support.l)
    if (refusal) {
      // A page opened in the browser gets a readable page; everything else (API, server actions) the JSON answer.
      if (!pathname.startsWith('/api/') && SAFE_METHODS.has(request.method.toUpperCase())) return supportRefusalPage(refusal)
      return NextResponse.json({ error: refusal }, { status: 403, headers: { 'cache-control': 'no-store' } })
    }
  }
  const pass = () => NextResponse.next({ request: { headers: gate.requestHeaders } })

  // API routes handle their own auth (no HTML redirects to API calls). A cookie-carrying write from another host is refused
  // first (lib/csrf-origin.ts: sibling company addresses share a "site", so SameSite=Lax alone does not stop them).
  if (pathname.startsWith('/api/')) {
    const crossSite = crossSiteWriteRefusal({
      method: request.method,
      pathname,
      host: request.headers.get('host') ?? request.nextUrl.host,
      origin: request.headers.get('origin'),
      referer: request.headers.get('referer'),
      hasCookies: request.cookies.getAll().length > 0,
      secFetchSite: request.headers.get('sec-fetch-site'),
    })
    if (crossSite) return NextResponse.json({ error: crossSite }, { status: 403, headers: { 'cache-control': 'no-store' } })
    return pass()
  }

  // Test harness for the mobile checks (e2e/mobile.spec.ts). Dev, or a production build started by CI with ENABLE_DEV_HARNESS=1
  // against the fake Supabase address; never the live app (lib/dev-harness.ts).
  if (pathname.startsWith('/dev-harness') && devHarnessAllowed({
    nodeEnv: process.env.NODE_ENV,
    flag: process.env.ENABLE_DEV_HARNESS,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  })) {
    return pass()
  }

  // A staff page (or /login) opened on an old app address: it continues on the company's address (lib/old-address.ts).
  // Null for everything else, on every other address, and inside a support session.
  const moved = support
    ? null
    : oldAddressMove({
        method: request.method,
        headers: request.headers,
        host: request.headers.get('host') ?? request.nextUrl.host,
        pathname,
        search: request.nextUrl.search,
      })

  // Public paths - no auth required
  if (!moved && isPublicPath(pathname)) {
    return pass()
  }

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return pass()
  }

  // A signed support cookie is a session on its own (it carries no Supabase token; resolveAuth validates it for real).
  if (support) return pass()

  const sessionData = getSupabaseSessionFromCookieStore(request.cookies)

  // If no session cookie found, redirect to login
  if (!sessionData?.access_token) {
    return moved ? temporaryRedirect(moved.signedOut) : NextResponse.redirect(loginUrlFor(request))
  }

  // If the access token is expired or about to expire, silently refresh it
  // using the stored refresh token instead of kicking the user to /login.
  if (isExpiringSoon(sessionData.expires_at) && sessionData.refresh_token) {
    const refreshed = await refreshSupabaseSession(sessionData.refresh_token)
    if (refreshed) {
      const to = await moved?.signedIn(refreshed.access_token)
      const res = to ? temporaryRedirect(to) : pass()
      writeSessionCookies(
        res,
        request.cookies.getAll().map((c) => c.name),
        refreshed,
        request.url.startsWith('https')
      )
      return res
    }
    // Refresh failed. If the token still has time left (e.g. transient
    // network error during the pre-expiry buffer), let the request through
    // and retry on the next one. Only redirect once it's truly dead.
  }

  if (isExpired(sessionData.expires_at)) {
    return moved ? temporaryRedirect(moved.signedOut) : NextResponse.redirect(loginUrlFor(request))
  }

  const to = await moved?.signedIn(sessionData.access_token)
  if (to) return temporaryRedirect(to)

  // User has a valid session cookie - let them through
  return pass()
}

/** Never cached, so it can be switched off at any time. */
function temporaryRedirect(to: string): NextResponse {
  return NextResponse.redirect(to, { status: 307, headers: { 'cache-control': 'no-store' } })
}

/** Sign-in, then back to this page with its query (an emailed link to one day or one tab opens that day or tab). */
function loginUrlFor(request: NextRequest): URL {
  const url = new URL(request.url)
  const query = new URLSearchParams(request.nextUrl.search)
  query.delete('_rsc')
  const page = request.nextUrl.pathname
  const search = query.toString()
  const full = search ? `${page}?${search}` : page
  url.pathname = '/login'
  url.search = ''
  url.searchParams.set('next', safeNextPath(full, page)) // too long to carry = the page alone
  return url
}

const NOT_FOUND_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Not found</title></head><body style="font-family:system-ui,sans-serif;color:#1a1917;padding:48px 20px;text-align:center">' +
  '<h1 style="font-size:22px">This address is not in use</h1>' +
  '<p style="font-size:16px">Check the web address your company gave you.</p></body></html>'

/** null = carry on; otherwise the response to send (404 unknown company, 503 lookup failure). */
function notFound(isApi: boolean): NextResponse {
  return isApi
    ? NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    : new NextResponse(NOT_FOUND_HTML, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

/**
 * A company's own copy (company address, or DEPLOYMENT_ORG_ID): the product home page and the product trial sign-up
 * are not that company's pages — `/` goes to the CRM, `/trial` to sign-in. Everywhere else (legacy unfenced, bare
 * product domain) they stay as they are.
 */
function companyOnlyPages(request: NextRequest): NextResponse | null {
  const p = request.nextUrl.pathname
  if (p !== '/' && p !== '/trial') return null
  const to = request.nextUrl.clone()
  to.pathname = p === '/' ? '/today' : '/login'
  to.search = ''
  return NextResponse.redirect(to)
}

/** The page a support session sees on a screen it may not use (message is one of our own constants, never user text). */
function supportRefusalPage(message: string): NextResponse {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${message}</title></head><body style="margin:0;font-family:system-ui,sans-serif;background:#fff;color:#2c2c2a"><main style="max-width:32rem;margin:0 auto;padding:48px 20px"><h1 style="font-size:22px;margin:0 0 12px">${message}</h1><p style="font-size:16px;line-height:1.5;margin:0 0 24px">This screen can’t be used while you are inside a company as support.</p><a href="/today" style="display:inline-block;min-height:44px;line-height:44px;padding:0 20px;border-radius:8px;background:#2c2c2a;color:#fff;font-size:16px;text-decoration:none">Back to Today</a></main></body></html>`
  return new NextResponse(html, { status: 403, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

type GateResult = { response: NextResponse | null; requestHeaders: Headers }

async function companyHostGate(request: NextRequest): Promise<GateResult> {
  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete(RESOLVED_LOOKUPS_HEADER)
  requestHeaders.delete(SUPPORT_REQUEST_HEADER) // never trust a client-sent copy; middleware sets its own for a valid support cookie
  const done = (response: NextResponse | null): GateResult => ({ response, requestHeaders })

  const isApi = request.nextUrl.pathname.startsWith('/api/')
  const rawHost = request.headers.get('host') ?? request.nextUrl.host
  const host = classifyHost(rawHost)
  if (host.kind === 'invalid') return done(notFound(isApi))

  const resolved: ResolvedLookups = {}
  if (host.kind === 'company') {
    resolved.host = await lookupCompanyBySubdomain(host.subdomain)
    if (resolved.host.status === 'not_found') {
      // A company's former address (renamed): same path on its current address, so links already sent keep working.
      const alias = await lookupSubdomainAlias(host.subdomain)
      if (alias.status === 'error') return done(unavailable(isApi))
      const current = alias.status === 'moved' ? companyAppUrl(alias.subdomain) : null
      if (!current) return done(notFound(isApi))
      const to = new URL(request.nextUrl.pathname + request.nextUrl.search, current)
      return done(NextResponse.redirect(to, { status: 308, headers: { 'cache-control': 'no-store' } }))
    }
    if (resolved.host.status === 'error') return done(unavailable(isApi))
  }
  // iPhone company code (any host, routing on): a failed lookup is 503 here too; an unknown code is left to
  // resolveAuth (401 — a wrong code is an auth answer, not an outage).
  const code = request.headers.get(COMPANY_CODE_HEADER)
  const codeSub = code && appBaseDomain() ? normalizeSubdomain(code) : null
  if (codeSub) {
    resolved.code = await lookupCompanyBySubdomain(codeSub)
    if (resolved.code.status === 'error') return done(unavailable(isApi))
  }
  if (resolved.host || resolved.code) {
    const signed = await signResolvedLookups(rawHost, code, resolved)
    if (signed) requestHeaders.set(RESOLVED_LOOKUPS_HEADER, signed)
  }

  if (host.kind === 'company' || (host.kind !== 'apex' && deploymentOrgId())) return done(companyOnlyPages(request))
  return done(null)
}

function unavailable(isApi: boolean): NextResponse {
  const headers = { 'cache-control': 'no-store', 'retry-after': '30' }
  return isApi
    ? NextResponse.json({ error: 'Temporarily unavailable', code: COMPANY_LOOKUP_UNAVAILABLE }, { status: 503, headers })
    : new NextResponse('Temporarily unavailable. Please try again in a minute.', {
        status: 503,
        headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' },
      })
}

export const config = {
  // API routes run through the company gate only (see the /api/ early return); static files are excluded.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
