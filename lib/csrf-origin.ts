/**
 * Cross-site write backstop for cookie-authenticated API calls (security audit L4, batch S5, 2026-12-22).
 *
 * SameSite=Lax already keeps the session cookie off cross-SITE posts, but every company address under the product domain
 * is the same "site", so Lax does not stop one company's subdomain posting to another's. Middleware asks this before any
 * /api route runs: a write (non-GET/HEAD/OPTIONS) that carries cookies AND says where it came from (Origin, else Referer)
 * must come from the very host it was sent to. Session cookies are host-only, so our own pages always do.
 *
 * Never refused here:
 * - requests with no cookies: the iPhone app (Bearer token), webhooks, crons, server-to-server callers;
 * - requests with neither Origin nor Referer (not a browser form or fetch; browsers always send Origin on a cross-origin write);
 * - the exempt prefixes below, which are called cross-origin on purpose and authenticate by signature, secret or link token.
 * Token pages (/sign, /pay, /q, ...) call their API from our own host, so they pass the same-host rule without a list.
 *
 * Edge-runtime safe: no imports.
 */
export const CROSS_SITE_EXEMPT_API_PREFIXES: readonly string[] = [
  '/api/webhooks/', // Stripe / Telnyx signatures, ABC Supply secret, lead-source token (company websites post from the browser)
  '/api/public/', // instant estimate + selections from company websites (CORS allow-list, no cookie auth)
  '/api/cron/', // CRON_SECRET bearer
]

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
}): string | null {
  if (SAFE.has(input.method.toUpperCase())) return null
  if (!input.pathname.startsWith('/api/')) return null
  if (CROSS_SITE_EXEMPT_API_PREFIXES.some((p) => input.pathname.startsWith(p))) return null
  if (!input.hasCookies) return null

  const origin = input.origin?.trim() || null
  let from: string | null
  if (origin) {
    if (origin === 'null') return 'Cross-site request refused' // sandboxed frame or privacy redirect: never our page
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
