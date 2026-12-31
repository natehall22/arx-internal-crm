/**
 * Paths a logged-out visitor can load. Single source for both middleware
 * (skip the session check) and the root layout's client chrome (don't mount
 * session-only widgets — notification stream, keepalive — so
 * public pages make no authed API calls). Every other page is gated by
 * middleware, so reaching it means a session cookie was present.
 *
 * Edge-runtime safe: no imports.
 */
export function isPublicPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false
  return (
    pathname === '/' ||
    pathname === '/login' ||
    pathname === '/trial' ||
    pathname === '/reset-password' ||
    pathname === '/privacy' ||
    pathname === '/terms' ||
    pathname.startsWith('/login/') ||
    pathname.startsWith('/contracts/') ||
    pathname.startsWith('/change-orders/sign/') ||
    pathname.startsWith('/pdfjs/') || // the PDF viewer's worker script (static, no data); the signer page needs it logged out
    pathname.startsWith('/sign/') || // a signer's own link for a document the company sent for signature (hashed per-signer tokens; lib/signing/requests/db.ts)
    pathname.startsWith('/r/') || // public inspection-report share links (unguessable tokens)
    pathname.startsWith('/crew/') ||
    pathname.startsWith('/po/') || // a vendor's one-tap purchase-order confirm link (hashed per-send tokens; lib/purchase-orders-db.ts)
    pathname.startsWith('/s/') || // customer selection links (unguessable per-selection tokens; lib/project-tools/selections-public.ts)
    pathname.startsWith('/q/') || // customer quote links (hashed per-link tokens; lib/quotes/links.ts)
    pathname.startsWith('/pay/') || // customer pay / save-card links (hashed per-link tokens; lib/online-payments/links.ts)
    pathname.startsWith('/m/') || // automatic customer email links: visit photos + unsubscribe (hashed per-message tokens; lib/customer-messages-db.ts)
    pathname.startsWith('/book/') || // customer checkup self-booking links (hashed per-checkup tokens; lib/checkup-self-booking.ts)
    pathname === '/request' || // the company's own request page (app/request): company from the host only, no token, off until an owner turns it on
    pathname === '/portal' ||
    pathname.startsWith('/portal/') || // customer portal: its own magic-link session (lib/portal/server.ts), never staff auth
    // compensation agreements a new hire signs from an email (hashed per-agreement tokens; no account needed)
    pathname.startsWith('/comp-agreements/sign/') ||
    pathname.startsWith('/comp-agreements/receipt/') || // crew photo links from install invites (unguessable per-trade tokens)
    // AI connector (lib/ai-connector): discovery, sign-in endpoints and the MCP endpoint do their own bearer-token / ticket checks.
    // /oauth/authorize is public so it can keep its query string through sign-in; /oauth/resume is NOT (it needs the session).
    pathname.startsWith('/.well-known/') ||
    pathname === '/oauth/authorize' ||
    pathname === '/oauth/token' ||
    pathname === '/oauth/register' ||
    pathname === '/oauth/revoke' ||
    pathname === '/mcp' ||
    pathname.startsWith('/_next/') ||
    pathname === '/favicon.ico' ||
    pathname === '/manifest.webmanifest' || // the company's home-screen app (name + icon only; browsers fetch it without the session)
    isPublicStaticFile(pathname)
  )
}

/**
 * The static files in `public/` (security audit L8): an explicit list, never "anything ending in .json / .js / .png",
 * which would make a future page at `/<anything>.json` skip the session check. A new file in public/ goes here (top-level
 * name) or under one of the folders below; `lib/__tests__/public-paths.test.ts` fails if one is missing.
 */
export const PUBLIC_STATIC_FILES: readonly string[] = [
  '/manifest.json',
  '/canvass-manifest.json',
  '/crew-sw.js',
  '/canvass-sw.js',
  '/icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-icon.png',
]
export const PUBLIC_STATIC_FOLDERS: readonly string[] = ['/brand/', '/canvass-icons/', '/sisu/banners/', '/sisu/medals/']
const STATIC_SUFFIX = /\.(json|js|mjs|png|jpe?g|webp|ico|svg|css)$/i

function isPublicStaticFile(pathname: string): boolean {
  if (PUBLIC_STATIC_FILES.includes(pathname)) return true
  // A folder of plain static files: one more path segment, a static suffix, no dot-dot.
  return PUBLIC_STATIC_FOLDERS.some((f) => pathname.startsWith(f) && STATIC_SUFFIX.test(pathname) && !pathname.includes('..'))
}
