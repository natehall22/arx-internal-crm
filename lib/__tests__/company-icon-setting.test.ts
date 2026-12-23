/** @jest-environment node */
/** Browser icon setting: storage path scoping, admin-only write, metadata wiring, uploader reuse. */
import fs from 'fs'
import path from 'path'

import { orgIconHref, orgIconPath } from '@/lib/files/files-object'

const ORG = '9f0c1b2a-0000-4000-8000-000000000001'
const OTHER = '9f0c1b2a-0000-4000-8000-000000000002'
const ROOT = path.join(__dirname, '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('orgIconPath', () => {
  const own = { settings: { logo_icon_url: `org/${ORG}/logo-icon.png?v=1` } }
  test("returns only the company's own logo-icon object", () => {
    expect(orgIconPath(ORG, own)).toBe(`org/${ORG}/logo-icon.png`)
    expect(orgIconPath(OTHER, own)).toBeNull()
    expect(orgIconPath(ORG, { settings: {} })).toBeNull()
    for (const bad of [`org/${OTHER}/logo-icon.png`, `org/${ORG}/logo.png`, `org/${ORG}/contracts/x.pdf`, `org/${ORG}/logo-icon.png/x`, 'https://x.test/logo-icon.png']) {
      expect(orgIconPath(ORG, { settings: { logo_icon_url: bad } })).toBeNull()
    }
  })
  test('the icon is not a logo: the main logo path never returns it', async () => {
    const { orgLogoPath } = await import('@/lib/files/files-object')
    expect(orgLogoPath(ORG, { settings: { logo_icon_url: `org/${ORG}/logo-icon.png` } })).toBeNull()
  })
  test('href goes through the org-logo route with variant=icon and changes with a new upload', () => {
    const a = orgIconHref(ORG, own)
    expect(a).toContain(`/api/org-logo/${ORG}?variant=icon&v=`)
    expect(orgIconHref(ORG, { settings: { logo_icon_url: `org/${ORG}/logo-icon.png?v=2` } })).not.toBe(a)
    expect(orgIconHref(ORG, { settings: {} })).toBeNull()
  })
})

describe('admin logo route', () => {
  const src = read('app/api/admin/logo/route.ts')
  test('the icon variant is behind the same admin-only gate as the logo (POST and DELETE)', () => {
    expect(src).toContain("profile.role !== 'admin'")
    expect((src.match(/requireLogoAdmin\(\)/g) ?? []).length).toBeGreaterThanOrEqual(3) // definition + POST + DELETE
    expect(src).toContain("'logo-icon'")
    expect(src).toContain('logo_icon_url')
  })
  test('the icon accepts raster images only (no SVG)', () => {
    expect(src).toMatch(/ICON_TYPES = \['image\/png', 'image\/jpeg', 'image\/jpg', 'image\/webp'\]/)
  })
})

describe('metadata and card', () => {
  const layout = read('app/layout.tsx')
  const legacy = layout.slice(layout.indexOf('const LEGACY_METADATA'), layout.indexOf('/**\n * Per address'))
  const rest = layout.slice(layout.indexOf('export async function generateMetadata'))
  test('company hosts use /api/company-icon for icon and apple; legacy metadata is unchanged', () => {
    expect(rest).toContain("fence.kind === 'org' ? '/api/company-icon' : null")
    expect(rest).toContain('icons: { icon: [{ url: iconHref(false) }], apple: [{ url: iconHref(true) }] }')
    expect(rest).toContain("apple ? 'for=apple' : ''")
    expect(rest).not.toContain('/api/company-logo')
    expect(legacy).toContain("url: '/icon.png'")
    expect(legacy).toContain("url: '/apple-icon.png'")
    expect(legacy).not.toContain('company-icon')
  })
  test('every sharp() call in the icon route sets the pixel limit and a timeout', () => {
    const route = read('app/api/company-icon/route.ts')
    expect(route).toContain('limitInputPixels: MAX_INPUT_PIXELS')
    expect(route).toContain('MAX_INPUT_PIXELS = 40_000_000')
    expect(route).toContain('.timeout({ seconds: SHARP_TIMEOUT_SECONDS })')
    expect((route.match(/sharp\(/g) ?? []).length).toBe(1)
  })
  test('the logo write merges its settings key (no whole-object overwrite)', () => {
    const src = read('app/api/admin/logo/route.ts')
    expect(src).not.toMatch(/update\(\{ logo_url: value, settings/)
    expect(src).toContain("mergeOrgSettings(admin, orgId, { logo_url: value })")
  })
  test('the card reuses the one logo uploader: drag and drop, hint, 16/32 px preview, 44px buttons', () => {
    const card = read('components/admin/CompanyLogoCard.tsx')
    expect(card).toContain('variant="icon"')
    expect((card.match(/function LogoPicker/g) ?? []).length).toBe(1)
    expect(card).toContain('onDrop')
    expect(card).toContain("Square image, like your logo's symbol. Shown in browser tabs and on phone home screens.")
    expect(card).toContain('[16, 32]')
    expect(card).toContain('previewUrl={urls.main}')
    expect(card).toContain('Changes can take a few minutes to show in browser tabs.')
    expect(card).not.toMatch(/text-gray-[1-5]00/)
    expect(card.match(/min-h-\[44px\]/g)?.length).toBeGreaterThanOrEqual(2)
  })
})
