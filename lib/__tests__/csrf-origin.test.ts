/** @jest-environment node */
import { existsSync } from 'fs'
import path from 'path'
import { NextRequest } from 'next/server'
import { TOKEN_PAGE_API_PREFIXES, crossSiteWriteRefusal } from '@/lib/csrf-origin'
import { middleware } from '@/middleware'

const base = {
  method: 'POST',
  pathname: '/api/leads',
  host: 'acme.arxcapitol.example',
  origin: 'https://acme.arxcapitol.example',
  referer: null,
  hasCookies: true,
}

describe('crossSiteWriteRefusal', () => {
  test('our own page posting to its own host passes', () => {
    expect(crossSiteWriteRefusal(base)).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, host: 'acme.arxcapitol.example:443' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, host: 'localhost:3111', origin: 'http://localhost:3111' })).toBeNull()
  })

  test('a sibling company address posting with the cookie is refused', () => {
    expect(crossSiteWriteRefusal({ ...base, origin: 'https://evil.arxcapitol.example' })).toBe('Cross-site request refused')
    // Origin "null" on a staff route with no Sec-Fetch-Site: refused (only token routes accept it, see below).
    expect(crossSiteWriteRefusal({ ...base, origin: 'null' })).toBe('Cross-site request refused')
    expect(crossSiteWriteRefusal({ ...base, host: 'localhost:3111', origin: 'http://localhost:3000' })).toBe('Cross-site request refused')
  })

  test('Referer is used when Origin is missing', () => {
    expect(crossSiteWriteRefusal({ ...base, origin: null, referer: 'https://acme.arxcapitol.example/leads/1' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, origin: null, referer: 'https://other.example/x' })).toBe('Cross-site request refused')
  })

  test('iPhone app (Bearer, no cookies, no Origin) and other non-browser callers pass', () => {
    expect(crossSiteWriteRefusal({ ...base, hasCookies: false, origin: null })).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, origin: null, referer: null })).toBeNull()
  })

  test('reads, non-API paths and the exempt prefixes are never refused', () => {
    const evil = { ...base, origin: 'https://evil.example' }
    expect(crossSiteWriteRefusal({ ...evil, method: 'GET' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...evil, method: 'options' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...evil, pathname: '/leads/new' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...evil, pathname: '/api/webhooks/leads' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...evil, pathname: '/api/public/estimate' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...evil, pathname: '/api/cron/morning-update' })).toBeNull()
  })

  test('writes of every other verb are checked', () => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(crossSiteWriteRefusal({ ...base, method, origin: 'https://evil.example' })).toBe('Cross-site request refused')
    }
  })
})

describe('Sec-Fetch-Site decides first', () => {
  test('same-origin and none pass whatever Origin says; same-site and cross-site are refused', () => {
    expect(crossSiteWriteRefusal({ ...base, origin: 'null', secFetchSite: 'same-origin' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, origin: null, secFetchSite: 'none' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, secFetchSite: 'same-site' })).toBe('Cross-site request refused')
    expect(crossSiteWriteRefusal({ ...base, origin: 'https://acme.arxcapitol.example', secFetchSite: 'cross-site' })).toBe('Cross-site request refused')
  })
})

// Secret-link pages send Referrer-Policy: no-referrer, so browsers send Origin: null even on a same-host POST (review HIGH, 2026-12-22).
const TOKEN_FLOWS: Array<[string, string]> = [
  ['AI connector consent', '/api/oauth/consent'],
  ['owner pay-sheet approval', '/api/payroll/approve-link'],
  ['crew photos', '/api/crew/abc123'],
  ['crew day on-the-way', '/api/crew/day/abc123/on-the-way'],
  ['crew day collect', '/api/crew/day/abc123/collect'],
  ['crew day status', '/api/crew/day/abc123/status'],
  ['crew session refresh', '/api/auth/refresh'],
  ['portal enter', '/api/portal/enter'],
  ['signer finishes (/sign)', '/api/signing/requests/sign'],
  ['signer declines (/sign)', '/api/signing/decline'],
  ['pay link', '/api/pay/tok'],
  ['quote approval', '/api/q/tok'],
  ['selection (/s)', '/api/public/selections/tok'],
  ['checkup booking', '/api/book/tok'],
  ['purchase order confirm', '/api/po/tok'],
  ['contract sign', '/api/contracts/sign'],
  ['change order sign', '/api/change-orders/sign'],
]

describe('secret-link page flows with cookies present', () => {
  test.each(TOKEN_FLOWS)('%s: passes with Sec-Fetch-Site same-origin, and with Origin null when the header is absent', (_n, pathname) => {
    expect(crossSiteWriteRefusal({ ...base, pathname, origin: 'null', secFetchSite: 'same-origin' })).toBeNull()
    expect(crossSiteWriteRefusal({ ...base, pathname, origin: 'null', secFetchSite: null })).toBeNull()
  })

  test.each(TOKEN_FLOWS)('%s: a sibling company address is still refused', (_n, pathname) => {
    if (pathname.startsWith('/api/public/')) return // exempt on purpose (company websites post cross-origin)
    expect(crossSiteWriteRefusal({ ...base, pathname, secFetchSite: 'same-site' })).toBe('Cross-site request refused')
    expect(crossSiteWriteRefusal({ ...base, pathname, origin: 'https://evil.arxcapitol.example' })).toBe('Cross-site request refused')
  })

  test('every token API entry is a real route folder', () => {
    for (const p of TOKEN_PAGE_API_PREFIXES) {
      expect(existsSync(path.join(__dirname, '../../app', p.replace(/\/$/, '')))).toBe(true)
    }
  })
})

describe('middleware', () => {
  const post = (pathname: string, headers: Record<string, string>) =>
    middleware(new NextRequest(`https://acme.arxcapitol.example${pathname}`, { method: 'POST', headers: { host: 'acme.arxcapitol.example', cookie: 'x=1', ...headers } }))

  test('a no-referrer token page posting to its own host is let through', async () => {
    const res = await post('/api/payroll/approve-link', { origin: 'null', 'sec-fetch-site': 'same-origin' })
    expect(res.status).not.toBe(403)
  })

  test('a sibling company address is answered 403', async () => {
    const res = await post('/api/leads', { origin: 'https://evil.arxcapitol.example', 'sec-fetch-site': 'same-site' })
    expect(res.status).toBe(403)
  })

  test('the iPhone app (Bearer, no cookies, no Origin) is let through', async () => {
    const res = await middleware(new NextRequest('https://acme.arxcapitol.example/api/leads', { method: 'POST', headers: { host: 'acme.arxcapitol.example', authorization: 'Bearer t' } }))
    expect(res.status).not.toBe(403)
  })
})
