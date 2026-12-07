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
  signedOrgIconUrl: async (_a: unknown, orgId: string) => { asked.push(`icon:${orgId}`); return icons[orgId] ?? null },
  signedOrgLogoUrl: async (_a: unknown, orgId: string) => { asked.push(`logo:${orgId}`); return logos[orgId] ?? null },
}))

import { GET } from '@/app/api/company-icon/route'

let wide: Buffer
const ICON_BYTES = new Uint8Array([137, 80, 78, 71, 1, 2, 3])

beforeAll(async () => {
  wide = await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()
})

beforeEach(() => {
  fence = { kind: 'org', orgId: A }
  icons = { [A]: `https://s/icon-a.png`, [B]: `https://s/icon-b.png` }
  logos = { [A]: `https://s/logo-a.png`, [B]: `https://s/logo-b.png` }
  asked.length = 0
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
    if (url.includes('icon-')) return new Response(ICON_BYTES, { headers: { 'content-type': 'image/png' } })
    return new Response(new Uint8Array(wide), { headers: { 'content-type': 'image/png' } })
  })
})

test('serves the company icon as is, with no redirect and no company id in the response', async () => {
  const res = await GET()
  expect(res.status).toBe(200)
  expect(res.headers.get('location')).toBeNull()
  expect(JSON.stringify(Object.fromEntries(res.headers.entries()))).not.toContain('9f0c1b2a')
  expect(res.headers.get('content-security-policy')).toContain('sandbox')
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(ICON_BYTES)
  expect(asked).toEqual([`icon:${A}`])
})

test('no icon set → the logo fitted into a padded square, not stretched', async () => {
  icons = { [A]: null }
  const res = await GET()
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

test('logo that cannot be processed → the logo as today', async () => {
  icons = { [A]: null }
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }))
  const res = await GET()
  expect(res.status).toBe(200)
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
})

test('neither icon nor logo → 404', async () => {
  icons = {}
  logos = {}
  expect((await GET()).status).toBe(404)
})

test('no company behind this address (legacy / apex / unknown) → 404 and nothing is read', async () => {
  for (const kind of ['open', 'closed']) {
    fence = { kind }
    expect((await GET()).status).toBe(404)
  }
  expect(asked).toEqual([])
})

test("another company's address never gets this company's icon or logo", async () => {
  fence = { kind: 'org', orgId: B }
  icons = { [A]: 'https://s/icon-a.png' }
  logos = { [A]: 'https://s/logo-a.png' }
  expect((await GET()).status).toBe(404)
  expect(asked.every((a) => a.endsWith(B))).toBe(true)
})
