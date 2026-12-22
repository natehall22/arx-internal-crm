/** @jest-environment node */
import { crossSiteWriteRefusal } from '@/lib/csrf-origin'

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
