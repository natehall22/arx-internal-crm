/** @jest-environment node */
/** /manifest.webmanifest: each company's home-screen app (its name and icon); the legacy address keeps /manifest.json. */
const A = '9f0c1b2a-0000-4000-8000-00000000000a'
let fence: { kind: string; orgId?: string; reason?: string } = { kind: 'org', orgId: A }
const brands: Record<string, { name: string; shortName: string }> = { [A]: { name: 'Summit Lawn Care', shortName: 'Summit' } }
let look: Record<string, string> = {}

jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => fence }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrand: async (_a: unknown, orgId: string) => brands[orgId] ?? { name: '', shortName: '' } }))
jest.mock('@/lib/company-look-server', () => ({ loadOrgLookStyle: async () => look }))

import { GET } from '@/app/manifest.webmanifest/route'

const get = () => GET(new Request('https://summit.crm.test/manifest.webmanifest'))

beforeEach(() => {
  fence = { kind: 'org', orgId: A }
  look = {}
})

test('a company address: its own name, icons from its host-scoped icon route, opens on Today, never ARX', async () => {
  const res = await get()
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('application/manifest+json')
  const m = await res.json()
  expect(m).toMatchObject({ name: 'Summit Lawn Care', short_name: 'Summit', start_url: '/today', scope: '/', display: 'standalone', theme_color: '#ffffff' })
  expect(m.icons.map((i: { src: string; sizes: string }) => `${i.src} ${i.sizes}`)).toEqual(['/api/company-icon?size=192 192x192', '/api/company-icon?size=512 512x512'])
  const text = JSON.stringify(m)
  expect(text).not.toMatch(/ARX|Capitol|canvass/i)
  expect(text).not.toContain(A)
})

test('the company look sets the page color; a company with no name stays neutral', async () => {
  look = { '--theme-page': '#f5efdf' }
  expect((await (await get()).json()).theme_color).toBe('#f5efdf')
  fence = { kind: 'org', orgId: 'b0000000-0000-4000-8000-00000000000b' }
  const m = await (await get()).json()
  expect([m.name, m.short_name]).toEqual(['CRM', 'CRM'])
})

test('the legacy address keeps the static /manifest.json; an address that is no company is 404', async () => {
  fence = { kind: 'open' }
  const legacy = await get()
  expect(legacy.status).toBe(307)
  expect(legacy.headers.get('location')).toBe('https://summit.crm.test/manifest.json')
  fence = { kind: 'closed', reason: 'unknown_company' }
  expect((await get()).status).toBe(404)
})
