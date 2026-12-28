/**
 * Staff pages opened on an OLD app address go to the company's address (docs/domain-cutover.md, owner decision 2026-12-28).
 *
 * "Old address" has ONE definition, `handoffTarget` (lib/host-handoff.ts), the same one behind the "We've moved" notice on
 * /canvass. This file only decides WHICH requests move and to WHOSE address; middleware.ts sends the 307.
 * Off switch: env OLD_ADDRESS_REDIRECT=off, then redeploy.
 *
 * Edge-runtime safe (middleware imports it): fetch only, no Node APIs.
 */
import { appBaseDomain, companyAppUrl } from '@/lib/company-host'
import { handoffTarget } from '@/lib/host-handoff'
import { isPublicPath } from '@/lib/public-paths'
import { safeNextPath } from '@/lib/safe-next-path'

/**
 * Signed-in pages that keep working on the old address, each with the reason. Everything in lib/public-paths.ts except
 * /login stays too, so a new customer page is safe by default. A new page that keeps unsent work on the device goes here.
 */
export const KEPT_ON_OLD_ADDRESS: ReadonlyArray<{ path: RegExp; why: string }> = [
  { path: /^\/canvass(\/|$)/, why: 'field app: visits and photos not sent yet live on this address' },
  { path: /^\/sisu(\/|$)/, why: 'a tab of the field app' },
  { path: /^\/my-day(\/|$)/, why: 'crew day: unsent taps, clock and photos, and its own offline copy' },
  { path: /^\/ops\/jobs\/[^/]+(\/|$)/, why: 'job page and its tabs: unsent job photos and clock taps' },
  { path: /^\/c\/(?!lead(\/|$))/, why: 'customer file: unsent job photos (Files)' },
  { path: /^\/opportunities\/[^/]+\/report$/, why: 'inspection report: unsent report photos' },
  { path: /^\/foundercalendar$/, why: 'contacts waiting to send are saved on the device' },
  { path: /^\/proposals\/(?!builder$)[^/]+$/, why: 'the iPhone app opens it in Safari' },
  { path: /^\/two-step$/, why: 'second step of signing in on this address, on the way back to a kept page' },
  { path: /^\/oauth(\/|$)/, why: 'AI app sign-in (the address is part of the request)' },
  { path: /^\/ai-changes(\/|$)/, why: 'approve links an AI app connected on this address hands out' },
  { path: /^\/payroll\/approve(\/|$)/, why: 'the link carries a secret' },
  { path: /^\/signing(\/|$)/, why: 'signing' },
  { path: /^\/support(\/|$)/, why: 'support enters companies from here' },
]

/** Query names that may carry a secret. Such a request is never sent to another host: it is served here, as before. */
const SECRET_QUERY = /^(t|k|key|sig|code|state|ticket|session|jwt|pass|password|.*(token|secret|signature|api_?key|password).*)$/i

const hasSecret = (q: URLSearchParams) => Array.from(q.keys()).some((k) => SECRET_QUERY.test(k))

/** A signed-in staff page that moves. */
export function isMovingPage(pathname: string): boolean {
  let p: string
  try {
    p = decodeURIComponent(pathname)
  } catch {
    return false
  }
  if (p.startsWith('/api/') || p === '/api' || isPublicPath(p)) return false
  if (/\.[a-z0-9]+$/i.test(p)) return false // a file, never a page of ours
  return !KEPT_ON_OLD_ADDRESS.some((k) => k.path.test(p))
}

/**
 * Path and query to open on the new address, or null = serve this request here. /login moves only when the page it leads
 * back to moves, so the way back to /canvass (and every kept page) stays on this address.
 */
export function movingPath(pathname: string, search: string): string | null {
  const q = new URLSearchParams(search)
  if (hasSecret(q)) return null
  if (pathname !== '/login') return isMovingPage(pathname) ? `${pathname}${search}` : null
  const next = safeNextPath(q.get('next'), '')
  q.delete('next')
  if (next) {
    const to = new URL(next, 'https://same-site.invalid')
    if (!isMovingPage(to.pathname) || hasSecret(to.searchParams)) return null
    q.set('next', next)
  }
  const rest = q.toString()
  return rest ? `/login?${rest}` : '/login'
}

/** A person opening a page in the browser: never a data fetch, a prefetch, a frame or a server action. */
export function isPageOpen(method: string, h: Headers): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false
  if (['rsc', 'next-action', 'next-router-prefetch', 'x-middleware-prefetch'].some((n) => h.has(n))) return false
  if (['sec-purpose', 'purpose', 'x-purpose', 'x-moz'].some((n) => /prefetch|preview/i.test(h.get(n) ?? ''))) return false
  // Next removes its own fetch headers before middleware runs, so the browser's say-so decides; older browsers send only Accept.
  const mode = h.get('sec-fetch-mode')
  if (mode) return mode === 'navigate' && (h.get('sec-fetch-dest') ?? 'document') === 'document'
  return (h.get('accept') ?? '').includes('text/html')
}

function targetOn(appUrl: string | null | undefined, host: string, path: string): string | null {
  return handoffTarget({
    currentUrl: `https://${host}${path}`,
    appUrl,
    vercelEnv: process.env.VERCEL_ENV ?? process.env.NEXT_PUBLIC_VERCEL_ENV,
  })
}

export type OldAddressMove = {
  /** For a signed-out person: the same page on the configured app address. */
  signedOut: string
  /** For a signed-in person: the same page on their OWN company's address; null = serve it here. */
  signedIn: (accessToken: string) => Promise<string | null>
}

/** null = nothing to do (not an old address, or a request that stays). No network. */
export function oldAddressMove(req: { method: string; headers: Headers; host: string; pathname: string; search: string }): OldAddressMove | null {
  if (process.env.OLD_ADDRESS_REDIRECT?.trim().toLowerCase() === 'off') return null
  if (!isPageOpen(req.method, req.headers)) return null
  const path = movingPath(req.pathname, req.search)
  if (!path) return null
  const signedOut = targetOn(process.env.NEXT_PUBLIC_APP_URL, req.host, path)
  if (!signedOut) return null
  return {
    signedOut,
    signedIn: async (accessToken) => {
      const own = await ownCompanyAddress(accessToken)
      if (own.status === 'signed_out') return signedOut
      return own.status === 'found' ? targetOn(own.appUrl, req.host, path) : null
    },
  }
}

type OwnAddress = { status: 'found'; appUrl: string | undefined } | { status: 'signed_out' } | { status: 'unknown' }

const LOOKUP_MS = 3_000

/**
 * The signed-in person's company address. Asked only when a page is about to move (afterwards they are on the new address), so
 * no other request pays for it. Supabase checks the session first: a made-up cookie must not reveal which company a user id
 * belongs to. Any doubt (an outage, a company with no web name) = unknown, and the old address keeps serving them.
 */
async function ownCompanyAddress(accessToken: string): Promise<OwnAddress> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '')
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !anon || !service) return { status: 'unknown' }
  const signal = AbortSignal.timeout(LOOKUP_MS)
  const one = async (query: string): Promise<Record<string, unknown> | null> => {
    const res = await fetch(`${base}/rest/v1/${query}`, { headers: { apikey: service, Authorization: `Bearer ${service}` }, cache: 'no-store', signal })
    if (!res.ok) throw new Error(`lookup ${res.status}`)
    const rows: unknown = await res.json()
    return Array.isArray(rows) ? (rows[0] as Record<string, unknown>) ?? null : null
  }
  try {
    const who = await fetch(`${base}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${accessToken}` }, cache: 'no-store', signal })
    if (who.status === 401 || who.status === 403) return { status: 'signed_out' }
    if (!who.ok) return { status: 'unknown' }
    const id = ((await who.json()) as { id?: unknown }).id
    if (typeof id !== 'string' || !id) return { status: 'unknown' }
    // Company addresses off: one address serves every company.
    if (!appBaseDomain()) return { status: 'found', appUrl: process.env.NEXT_PUBLIC_APP_URL }
    const user = await one(`users?select=org_id&id=eq.${encodeURIComponent(id)}`)
    if (typeof user?.org_id !== 'string') return { status: 'unknown' }
    const org = await one(`orgs?select=subdomain&id=eq.${encodeURIComponent(user.org_id)}`)
    const own = companyAppUrl(typeof org?.subdomain === 'string' ? org.subdomain : null)
    return own ? { status: 'found', appUrl: own } : { status: 'unknown' }
  } catch (e) {
    console.error('old-address: company lookup failed', e instanceof Error ? e.message : e)
    return { status: 'unknown' }
  }
}
