/** @jest-environment node */
/** /api/org-logo: a current `?v=` answers with the image, cached for good; anything else redirects as before. */
import { orgLogoHref } from '@/lib/files/files-object'

const ORG = '9f0c1b2a-0000-4000-8000-000000000001'
let row: { logo_url: string | null; settings: Record<string, unknown> }

jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) }),
    storage: { from: () => ({ createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://s/${p}` }, error: null }) }) },
  }),
}))

import { GET } from '@/app/api/org-logo/[orgId]/route'

const get = (href: string) => GET(new Request(`https://a.test${href}`), { params: { orgId: ORG } })

beforeEach(() => {
  row = { logo_url: `org/${ORG}/logo.png?v=1`, settings: {} }
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }))
})

test('the link the app builds is served as the image and cached for good', async () => {
  const res = await get(orgLogoHref(ORG, row)!)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('immutable')
  expect(res.headers.get('content-security-policy')).toContain('sandbox')
})

test('after a new upload the old link redirects (short cache) and the new link is different', async () => {
  const old = orgLogoHref(ORG, row)!
  row = { logo_url: `org/${ORG}/logo.png?v=2`, settings: {} }
  expect(orgLogoHref(ORG, row)).not.toBe(old)
  const res = await get(old)
  expect(res.status).toBe(302)
  expect(res.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300')
})

test('a stored value with no upload stamp can be overwritten in place, so it is never cached for good', async () => {
  row = { logo_url: `org/${ORG}/logo.png`, settings: {} }
  expect((await get(orgLogoHref(ORG, row)!)).status).toBe(302)
})

test('an image that cannot be read falls back to the redirect', async () => {
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => new Response('', { status: 500 }))
  expect((await get(orgLogoHref(ORG, row)!)).status).toBe(302)
})

test('the file kept for a year is fetched with its version, so a storage CDN copy of the old upload cannot be it', async () => {
  const href = orgLogoHref(ORG, row)!
  const v = new URL(`https://a.test${href}`).searchParams.get('v')
  await get(href)
  expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(`https://s/org/${ORG}/logo.png?v=${v}`)
})
