/** @jest-environment node */
/** next.config.js headers() — security audit M3. Next applies matching entries in order; a later one wins per key. */
const nextConfig = require('../../next.config.js') as { headers: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>> }

type Entry = Awaited<ReturnType<typeof nextConfig.headers>>[number]
const asMap = (e: Entry) => Object.fromEntries(e.headers.map((h) => [h.key, h.value]))

test('every page gets nosniff, a referrer policy and same-origin-only framing', async () => {
  const entries = await nextConfig.headers()
  const base = entries[0]
  expect(base.source).toBe('/:path*')
  expect(asMap(base)).toEqual(
    expect.objectContaining({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': "frame-ancestors 'self'",
    })
  )
  // Security audit S5: HSTS for a year incl. subdomains; camera + location only for our own pages, no microphone.
  expect(asMap(base)['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains')
  expect(asMap(base)['Permissions-Policy']).toMatch(/camera=\(self\)/)
  expect(asMap(base)['Permissions-Policy']).toMatch(/geolocation=\(self\)/)
  expect(asMap(base)['Permissions-Policy']).toMatch(/microphone=\(\)/)
  // No script CSP: Maps and PDF previews depend on it being absent.
  expect(asMap(base)['Content-Security-Policy']).not.toMatch(/script-src|default-src/)
})

test('secret-link pages send no referrer and cannot be framed, after the base entry', async () => {
  const entries = await nextConfig.headers()
  for (const source of [
    '/contracts/:path*', '/change-orders/sign/:path*', '/comp-agreements/:path*', '/r/:path*', '/crew/:path*',
    '/sign/:path*', '/pay/:path*', '/q/:path*', '/m/:path*', '/book/:path*', '/po/:path*', '/s/:path*',
    '/payroll/approve/:path*', '/reset-password', '/portal/enter',
  ]) {
    const i = entries.findIndex((e) => e.source === source)
    expect(i).toBeGreaterThan(0)
    expect(asMap(entries[i])).toEqual(
      expect.objectContaining({
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'",
        'Cache-Control': 'private, no-store, max-age=0',
      })
    )
  }
})

test('every [token] page in app/ is on the one secret-link list', async () => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const root = path.join(__dirname, '../../app')
  const found: string[] = []
  const walk = (dir: string, route: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name === 'api' || d.name === 'dev-harness') continue
      const seg = /^\(.+\)$/.test(d.name) ? '' : `/${d.name}` // route groups add no segment
      if (d.name === '[token]') found.push(route)
      walk(path.join(dir, d.name), route + seg)
    }
  }
  walk(root, '')
  expect(found.length).toBeGreaterThan(10)
  const strict = (await nextConfig.headers()).filter((e) => asMap(e)['Referrer-Policy'] === 'no-referrer').map((e) => e.source)
  const covered = (route: string) => strict.some((s) => (s.endsWith('/:path*') ? `${route}/`.startsWith(`${s.slice(0, -'/:path*'.length)}/`) : s === route))
  expect(found.filter((r) => !covered(r))).toEqual([])
})
