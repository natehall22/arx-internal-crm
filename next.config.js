/** @type {import('next').NextConfig} */
const payWeekOn = String(process.env.PAYROLL_PAY_WEEK_ENABLED || '').toLowerCase().trim() === 'true'

// Security headers (audit M3, 2026-11-07). No script CSP on purpose (Maps, PDFs, inline styles); framing is limited to
// our own origin because job sheets, supplier orders and signed contracts preview same-origin PDFs in an iframe.
const BASE_SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  // Security audit S5 (2026-12-22): HTTPS only for a year on this host AND every name under it (no preload: one-way door).
  // Caveat: anything ever served under a host that sent this must have valid HTTPS (docs/rules/infra-and-tech-debt.md).
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  // Only our own pages may ask for the camera (crew / job photos) and location (canvass map); nothing uses the microphone.
  { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=(), payment=(self)' },
]
// Pages opened from a secret link (signing, customer report, crew photos): the token must never leave in a Referer
// header, and nothing may frame them (clickjacking a signature). Later entries override the base for the same key.
const TOKEN_PAGE_HEADERS = [
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  // A shared or back-button cache must never hand one person's signing / pay / report page to the next.
  { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
]
// The ONE list of secret-link pages (security audit L1, 2026-12-22: signing, pay, quote, message, booking, PO,
// selection, pay-sheet approval, password reset and portal sign-in added). Staff screens are not here: /signing is the staff list
// of documents out for signature (signed-in, no token), so it keeps the base headers.
const TOKEN_PAGE_SOURCES = [
  '/contracts/:path*', // /contracts/sign/<token>, /contracts/<token>, /contracts/<token>/rep
  '/change-orders/sign/:path*',
  '/comp-agreements/:path*', // sign/<token>, receipt/<token>
  '/r/:path*',
  '/crew/:path*',
  '/oauth/:path*', // AI connector consent screen: nothing may frame the Allow button
  '/sign/:path*', // a signer's own link (lib/signing/)
  '/pay/:path*',
  '/q/:path*', // quote approval
  '/m/:path*', // customer message page
  '/book/:path*',
  '/po/:path*', // supplier purchase order
  '/s/:path*',
  '/payroll/approve/:path*', // owner's pay-sheet approval link
  '/reset-password', // the recovery token arrives in the URL
  '/portal/enter', // customer portal magic link (?t=)
]

const nextConfig = {
  reactStrictMode: true,
  // The page compares this with /api/build-id to offer a refresh after a deploy (never auto-reloads).
  env: { NEXT_PUBLIC_BUILD_ID: process.env.VERCEL_GIT_COMMIT_SHA || 'dev' },
  // unpdf (PDF text, signed-document import) is ESM-only and ships its own pdf.js: load it at run time instead of bundling it.
  experimental: { serverComponentsExternalPackages: ['unpdf'] },
  async headers() {
    return [
      { source: '/:path*', headers: BASE_SECURITY_HEADERS },
      // Caps the canvass worker's scope at /canvass (a narrower scope needs no header; this stops it ever being registered wider). Keep in step with lib/service-worker-scope.ts.
      { source: '/canvass-sw.js', headers: [{ key: 'Service-Worker-Allowed', value: '/canvass' }] },
      ...TOKEN_PAGE_SOURCES.map((source) => ({ source, headers: TOKEN_PAGE_HEADERS })),
    ]
  },
  async redirects() {
    return [
      // Payroll is one screen now ("Pay this week"); the old pages were folded into it. Only once PAYROLL_PAY_WEEK_ENABLED is on — until then the old pages stay.
      ...(payWeekOn ? [
        { source: '/admin/payroll/periods', destination: '/admin/payroll', permanent: false },
        { source: '/admin/payroll/weekly', destination: '/admin/payroll', permanent: false },
        { source: '/admin/payroll/statements', has: [{ type: 'query', key: 'period_id', value: '(?<pid>[0-9a-fA-F-]{36})' }], destination: '/admin/payroll?period=:pid', permanent: false },
        { source: '/admin/payroll/statements', destination: '/admin/payroll', permanent: false },
        { source: '/admin/payroll/:periodId/hours', destination: '/admin/payroll?period=:periodId', permanent: false },
      ] : []),
      // Bookmarks that were live on main (page stubs removed by the Settings/nav cleanup): one list, here, instead of a file each.
      { source: '/jobs', destination: '/ops', permanent: false },
      { source: '/jobs/:id', destination: '/projects/:id', permanent: false }, // the old id is a project id; /projects/:id lands on its file
      { source: '/ops/jobs/:id/material-order/print', destination: '/ops/jobs/:id/sheets', permanent: false },
      { source: '/ops/jobs/:id/run-sheet', destination: '/ops/jobs/:id/sheets', permanent: false },
      { source: '/admin/canvass-territories', destination: '/canvass?areas=1', permanent: false },
      { source: '/admin/incentives', destination: '/admin/sisu/incentives', permanent: false },
      // The commission estimator page became the dashboard's "What could I make?" pay calculator (2026-12-26).
      { source: '/commissions/estimator', destination: '/dashboard', permanent: false },
      { source: '/admin/sisu', destination: '/admin/sisu/incentives', permanent: false },
      // Presets are a tab of Roles & permissions; the price book is a tab of Pricing. Any query string is carried over.
      { source: '/admin/presets', destination: '/admin/roles?tab=presets', permanent: false },
      { source: '/admin/proposals', destination: '/admin/pricing?tab=price-book', permanent: false },
    ]
  },
}

module.exports = nextConfig
