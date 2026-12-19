import { readFileSync } from 'fs'
import { join } from 'path'

import { WARM, WARM_TONE_KEY, parseWarmTonePatch, readWarmTone, toneClass, uiToneOf } from '@/lib/warm-tone'

describe('warm look (per-company switch, off by default)', () => {
  it('nothing stored, or anything but true = plain: ARX and every existing company keep their screens', () => {
    expect(uiToneOf(undefined)).toBe('plain')
    expect(uiToneOf({})).toBe('plain')
    expect(uiToneOf({ [WARM_TONE_KEY]: 'true' })).toBe('plain')
    expect(uiToneOf({ [WARM_TONE_KEY]: false })).toBe('plain')
    expect(readWarmTone({ [WARM_TONE_KEY]: true })).toBe(true)
    expect(toneClass('plain', 'page', 'bg-gray-50')).toBe('bg-gray-50')
    expect(toneClass('warm', 'page', 'bg-gray-50')).toBe('bg-warm-page')
  })

  it('the save takes only a true/false and writes only its own key', () => {
    expect(parseWarmTonePatch({ enabled: true })).toEqual({ set: { [WARM_TONE_KEY]: true } })
    expect(parseWarmTonePatch({ enabled: 'yes' })).toHaveProperty('error')
    expect(parseWarmTonePatch({})).toHaveProperty('error')
  })

  it('the colors live in ONE place: no screen repeats the warm hex values', () => {
    const files = ['components/dashboard/CardGrid.tsx', 'components/proposals/QuickPricing.tsx', 'components/proposals/QuoteMarginPanel.tsx', 'components/ui/goal-ring.tsx', 'app/proposals/builder/page.tsx', 'app/dashboard/page.tsx']
    const hexes = Object.values(WARM).map((h) => h.toLowerCase())
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), 'utf8').toLowerCase()
      for (const h of hexes) expect({ f, h, found: src.includes(h) }).toEqual({ f, h, found: false })
    }
  })

  it('owner-only save through the settings route (per-key merge)', () => {
    const route = readFileSync(join(process.cwd(), 'app/api/admin/settings/route.ts'), 'utf8')
    const block = route.slice(route.indexOf("type === 'warm_tone'"), route.indexOf("type === 'features'"))
    expect(block).toMatch(/isSuperAdmin\(profile\)/)
    expect(block).toMatch(/mergeOrgSettings\(adminClient, profile\.org_id, parsed\.set\)/)
  })
})
