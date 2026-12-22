/**
 * Cross-site write backstop for cookie-authenticated API calls (security audit L4, batch S5, 2026-12-22).
 *
 * SameSite=Lax already keeps the session cookie off cross-SITE posts, but every company address under the product domain
 * is the same "site", so Lax does not stop one company's subdomain posting to another's. Middleware asks this before any
 * /api route runs, for a write (non-GET/HEAD/OPTIONS) that carries cookies:
 * 1. `Sec-Fetch-Site` (every current browser sends it): `same-origin` / `none` pass; `same-site` (a sibling company
 *    address) and `cross-site` are refused.
 * 2. Only when that header is absent (older browsers): Origin, else Referer, must name the very host the request was sent
 *    to. Secret-link pages send `Referrer-Policy: no-referrer`, so the browser sends `Origin: null` even from our own page:
 *    `null` is accepted only on the token-authenticated API routes those pages call (TOKEN_PAGE_API_PREFIXES).
 * Session cookies are host-only, so our own pages always pass.
 *
 * Never refused here:
 * - requests with no cookies: the iPhone app (Bearer token), webhooks, crons, server-to-server callers;
 * - requests with neither Origin nor Referer (not a browser form or fetch; browsers always send Origin on a cross-origin write);
 * - the exempt prefixes below, which are called cross-origin on purpose and authenticate by signature, secret or link token.
 *
 * Edge-runtime safe: no imports.
 */
export const CROSS_SITE_EXEMPT_API_PREFIXES: readonly string[] = [
  '/api/webhooks/', // Stripe / Telnyx signatures, ABC Supply secret, lead-source token (company websites post from the browser)
  '/api/public/', // instant estimate + selections from company websites (CORS allow-list, no cookie auth)
  '/api/cron/', // CRON_SECRET bearer
]

/**
 * API routes called by the secret-link pages (next.config.js TOKEN_PAGE_SOURCES). Each authenticates by its link token (or a
 * ticket bound to this browser), so a cookie riding along adds nothing a forged request could use. An entry ending in "/" is
 * a prefix; any other entry matches itself and anything below it.
 */
export const TOKEN_PAGE_API_PREFIXES: readonly string[] = [
  '/api/oauth/consent', // AI connector consent (/oauth)
  '/api/payroll/approve-link', // owner's pay-sheet approval (/payroll/approve)
  '/api/crew/', // crew photo + crew day pages (/crew)
  '/api/auth/refresh', // crew day keeps its session fresh
  '/api/portal/', // customer portal (/portal/enter and the portal it opens)
  '/api/pay/',
  '/api/q/',
  '/api/m/',
  '/api/book/',
  '/api/po/',
  '/api/r/',
  '/api/contracts/sign',
  '/api/change-orders/sign',
  '/api/comp-agreements/sign',
  '/api/signing/requests/sign', // signer's own link (/sign)
  '/api/signing/requests/file',
  '/api/signing/decline',
  '/api/signing/viewed',
  '/api/signing/consent',
  '/api/signing/uploads',
  '/api/signing-link/',
]

const isTokenPageApi = (path: string) =>
  TOKEN_PAGE_API_PREFIXES.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(`${p}/`)))

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/** host[:port] lowercased, no trailing dot, default ports (80/443) dropped, so `Host: x:443` equals `https://x`. */
function hostOf(url: string): string | null {
  try {
    const u = new URL(url)
    const name = u.hostname.toLowerCase().replace(/\.+$/, '')
    return u.port && u.port !== '80' && u.port !== '443' ? `${name}:${u.port}` : name
  } catch {
    return null
  }
}

/** null = carry on; otherwise the refusal message (answered 403 by middleware). */
export function crossSiteWriteRefusal(input: {
  method: string
  pathname: string
  host: string | null
  origin: string | null
  referer: string | null
  hasCookies: boolean
  /** The browser's `Sec-Fetch-Site` header, when sent. */
  secFetchSite?: string | null
}): string | null {
  if (SAFE.has(input.method.toUpperCase())) return null
  if (!input.pathname.startsWith('/api/')) return null
  if (CROSS_SITE_EXEMPT_API_PREFIXES.some((p) => input.pathname.startsWith(p))) return null
  if (!input.hasCookies) return null

  const site = input.secFetchSite?.trim().toLowerCase()
  if (site) return site === 'same-origin' || site === 'none' ? null : 'Cross-site request refused'

  const origin = input.origin?.trim() || null
  let from: string | null
  if (origin) {
    // `null`: a no-referrer page (our secret-link pages), a sandboxed frame or a privacy redirect. Only the token routes accept it.
    if (origin === 'null') return isTokenPageApi(input.pathname) ? null : 'Cross-site request refused'
    from = hostOf(origin)
  } else if (input.referer) {
    from = hostOf(input.referer)
  } else {
    return null
  }
  const to = input.host ? hostOf(`http://${input.host.trim()}`) : null
  if (!from || !to || from !== to) return 'Cross-site request refused'
  return null
}
