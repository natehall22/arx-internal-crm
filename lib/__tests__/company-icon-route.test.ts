/** @jest-environment node */
/** /api/company-icon: host-scoped browser icon — own icon, else the logo fitted into a square, 404 without a company. */
import sharp from 'sharp'

const A = '9f0c1b2a-0000-4000-8000-00000000000a'
const B = '9f0c1b2a-0000-4000-8000-00000000000b'
let fence: { kind: string; orgId?: string } = { kind: 'org', orgId: A }
let icons: Record<string, string | null> = {}
let logos: Record<string, string | null> = {}
const asked: string[] = []

jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => fence }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/org-logo-serve', () => ({
  ...jest.requireActual('@/lib/org-logo-serve'),
  signedOrgImage: async (_a: unknown, orgId: string, variant: string, v: string | null) => {
    asked.push(`${variant === 'icon' ? 'icon' : 'logo'}:${orgId}`)
    const url = (variant === 'icon' ? icons : logos)[orgId]
    return url ? { url, current: v === 'now' } : null
  },
}))

import { GET } from '@/app/api/company-icon/route'

let wide: Buffer
let wideIcon: Buffer
let hugeHeader: Buffer

beforeAll(async () => {
  wideIcon = await sharp({ create: { width: 300, height: 100, channels: 4, background: { r: 0, g: 0, b: 200, alpha: 1 } } }).png().toBuffer()
  // 50,000 x 1,000 = 50 MP of one colour: tiny file, over the 40 MP input limit.
  hugeHeader = await sharp({ create: { width: 50000, height: 1000, channels: 3, background: { r: 1, g: 1, b: 1 } } }).png({ compressionLevel: 9 }).toBuffer()
  hugeHeader = Buffer.concat([hugeHeader, Buffer.alloc(300 * 1024)]) // trailing bytes after the PNG are ignored by decoders; keeps it over the small-raw cap
  wide = await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()
})

beforeEach(() => {
  fence = { kind: 'org', orgId: A }
  icons = { [A]: `https://s/icon-a.png`, [B]: `https://s/icon-b.png` }
  logos = { [A]: `https://s/logo-a.png`, [B]: `https://s/logo-b.png` }
  asked.length = 0
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
    if (url.includes('icon-')) return new Response(new Uint8Array(wideIcon), { headers: { 'content-type': 'image/png' } })
    return new Response(new Uint8Array(wide), { headers: { 'content-type': 'image/png' } })
  })
})

const decode = async (res: Response) => sharp(Buffer.from(await res.arrayBuffer())).raw().ensureAlpha().toBuffer({ resolveWithObject: true })
const px = (o: { data: Buffer; info: { width: number } }, x: number, y: number) => Array.from(o.data.subarray((y * o.info.width + x) * 4, (y * o.info.width + x) * 4 + 4))
const get = (q = '') => GET(new Request(`https://a.test/api/company-icon${q}`))

test('serves the company icon fitted into a transparent square (a non-square upload is contained, not stretched), no company id in the response', async () => {
  const res = await get()
  expect(res.status).toBe(200)
  expect(res.headers.get('location')).toBeNull()
  expect(JSON.stringify(Object.fromEntries(res.headers.entries()))).not.toContain('9f0c1b2a')
  expect(res.headers.get('content-security-policy')).toContain('sandbox')
  const out = await decode(res)
  expect(out.info.width).toBe(256)
  expect(out.info.height).toBe(256)
  expect(px(out, 2, 2)[3]).toBe(0)
  expect(px(out, 128, 128)).toEqual([0, 0, 200, 255])
  expect(px(out, 128, 8)[3]).toBe(0) // 3:1 upload keeps its ratio: empty above and below
  expect(asked).toEqual([`icon:${A}`])
})

test('?for=apple is 180 px and flattened onto white (no see-through pixels)', async () => {
  const out = await decode(await get('?for=apple'))
  expect(out.info.width).toBe(180)
  expect(out.info.height).toBe(180)
  expect(px(out, 1, 1)).toEqual([255, 255, 255, 255])
  expect(px(out, 90, 90)).toEqual([0, 0, 200, 255])
  for (let i = 3; i < out.data.length; i += 4) expect(out.data[i]).toBe(255)
})

test('the fitted-logo fallback is also flattened white for apple', async () => {
  icons = { [A]: null }
  const out = await decode(await get('?for=apple'))
  expect(px(out, 1, 1)).toEqual([255, 255, 255, 255])
})

test('an image over the pixel limit is refused (404), never decoded', async () => {
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => new Response(new Uint8Array(hugeHeader), { headers: { 'content-type': 'image/png' } }))
  expect(hugeHeader.byteLength).toBeGreaterThan(256 * 1024)
  expect((await get()).status).toBe(404)
  expect((await get('?for=apple')).status).toBe(404)
})

test('no icon set → the logo fitted into a padded square, not stretched', async () => {
  icons = { [A]: null }
  const res = await get()
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('image/png')
  const out = await sharp(Buffer.from(await res.arrayBuffer())).raw().ensureAlpha().toBuffer({ resolveWithObject: true })
  expect(out.info.width).toBe(out.info.height)
  const { width, height, data } = out.info && { width: out.info.width, height: out.info.height, data: out.data }
  const alphaAt = (x: number, y: number) => data[(y * width + x) * 4 + 3]
  expect(alphaAt(2, 2)).toBe(0) // padding corner
  expect(alphaAt(width / 2, height / 2)).toBe(255) // logo in the middle
  expect(alphaAt(width / 2, 8)).toBe(0) // wide logo keeps its ratio: empty above and below it
})

test('small logo that cannot be processed → the logo as today (tab icon only)', async () => {
  icons = { [A]: null }
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }))
  const res = await get()
  expect(res.status).toBe(200)
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
})

test('neither icon nor logo → 404', async () => {
  icons = {}
  logos = {}
  expect((await get()).status).toBe(404)
})

test('no company behind this address (legacy / apex / unknown) → 404 and nothing is read', async () => {
  for (const kind of ['open', 'closed']) {
    fence = { kind }
    expect((await get()).status).toBe(404)
  }
  expect(asked).toEqual([])
})

test("another company's address never gets this company's icon or logo", async () => {
  fence = { kind: 'org', orgId: B }
  icons = { [A]: 'https://s/icon-a.png' }
  logos = { [A]: 'https://s/logo-a.png' }
  expect((await get()).status).toBe(404)
  expect(asked.every((a) => a.endsWith(B))).toBe(true)
})

test('home-screen app sizes (the company manifest): ?size=192 and ?size=512; any other size is the tab icon', async () => {
  for (const [q, size] of [['?size=192', 192], ['?size=512', 512], ['?size=999', 256]] as const) {
    const res = await get(q)
    expect(res.status).toBe(200)
    const out = await decode(res)
    expect([out.info.width, out.info.height]).toEqual([size, size])
  }
})

test('only a current ?v= is cached for good, and never a logo standing in for an icon that failed to load', async () => {
  expect((await get()).headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300')
  expect((await get('?v=old')).headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300')
  expect((await get('?v=now')).headers.get('cache-control')).toContain('immutable')
  icons = { [A]: null }
  expect((await get('?v=now')).headers.get('cache-control')).toContain('immutable')
  icons = { [A]: 'https://s/icon-a.png' }
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) =>
    url.includes('icon-') ? new Response('', { status: 500 }) : new Response(new Uint8Array(wide), { headers: { 'content-type': 'image/png' } }))
  const res = await get('?v=now')
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300')
})
