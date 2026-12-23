import {
  ALERTS, CATEGORY_HUES, HUES, HUE_CLASS, HUE_KEYS, SERIES_HUES, STATUSES, STATUS_KEYS, categoryColor, categoryColorVars, categoryHue,
  defaultCategoryHue, parseColorPatch, readColorOverrides,
} from '@/lib/color-code'
import { contrast } from '@/lib/company-look'
import { mergeOrgSettings, mergeSettingsAt } from '@/lib/org-settings'
import { DARK, TOKENS } from '@/lib/theme-tokens'
import { statusMeta, statusPillClass } from '@/lib/status'

const trades = [{ slug: 'roofing' }, { slug: 'gutters' }, { slug: 'siding' }]

describe('color coding', () => {
  it('every hue reads in light and dark: text on its fill 4.5:1, dots 3:1 on the card', () => {
    for (const h of HUE_KEYS) {
      for (const mode of ['light', 'dark'] as const) {
        const s = HUES[h][mode]
        const card = mode === 'light' ? '#ffffff' : DARK.panel
        expect([h, mode, contrast(s.ink, s.fill) >= 4.5]).toEqual([h, mode, true])
        expect([h, mode, contrast(s.ink, card) >= 4.5]).toEqual([h, mode, true])
        expect([h, mode, contrast(s.solid, card) >= 3]).toEqual([h, mode, true])
      }
    }
  })

  it('every status and alert has its own classes and a token that flips in dark', () => {
    for (const h of [...STATUS_KEYS.map((k) => STATUSES[k].hue), ...Object.values(ALERTS)]) {
      // Warning also carries a mark, so it never passes for Sold's gold.
      expect(HUE_CLASS[h].pill).toBe(`bg-cc-${h} text-cc-${h} border-cc-${h}${h === 'amber' ? ' cc-warn' : ''}`)
      const t = TOKENS.find((x) => x.role === 'b' && x.family === 'cc' && x.shade === h)!
      expect([t.light, t.dark]).toEqual([HUES[h].light.fill, HUES[h].dark.fill])
    }
  })

  it('one meaning each: no two statuses share a color, a mark or a word', () => {
    for (const key of ['hue', 'mark', 'label'] as const) expect(new Set(STATUS_KEYS.map((k) => STATUSES[k][key])).size).toBe(STATUS_KEYS.length)
  })

  it('stored values map to the same color on every record type', () => {
    expect(statusMeta('job', 'collected').status).toBe('paid')
    expect(statusMeta('invoice', 'paid').status).toBe('paid')
    expect(statusMeta('proposal', 'sent').status).toBe('quote_sent')
    expect(statusPillClass('job', 'cancelled')).toBe(statusPillClass('appointment', 'cancelled'))
    expect(statusPillClass('job', 'something_new')).toBe(HUE_CLASS.gray.pill)
  })

  it('trades and categories fall back to the palette by list order', () => {
    expect(trades.map((t) => defaultCategoryHue(t.slug, trades))).toEqual(CATEGORY_HUES.slice(0, 3))
    expect(defaultCategoryHue('unknown', trades)).toBe('gray')
    expect(defaultCategoryHue(null, trades)).toBe('gray')
    expect(SERIES_HUES).toBe(CATEGORY_HUES)
    expect(categoryColor('trade', 'gutters', trades).solid).toContain('var(--cc-trade-gutters-solid, var(--p-b-cc-blue-solid, 67 115 156))')
    expect(categoryColorVars({})).toEqual({})
    expect(categoryColorVars(null)).toEqual({})
  })

  it('the company’s pick overrides the default, per kind', () => {
    const settings = { colorCoding: { 'trade:gutters': 'rose', 'category:gutters': 'teal', 'trade:roofing': '#ff0000', nonsense: 'sage' } }
    const picked = readColorOverrides(settings)
    expect(picked).toEqual({ trade: { gutters: 'rose' }, category: { gutters: 'teal' } })
    expect(categoryHue('trade', 'gutters', trades, picked)).toBe('rose')
    expect(categoryHue('trade', 'siding', trades, picked)).toBe('sage')
    const vars = categoryColorVars(settings)
    expect(vars['--cc-trade-gutters-fill']).toBe('var(--p-b-cc-rose, 250 234 234)')
    expect(vars['--cc-trade-gutters-ink']).toBe('var(--p-t-cc-rose, 115 41 58)')
    expect(Object.keys(vars)).toHaveLength(8)
  })

  it('saving takes a palette color only, writes one key, and null goes back to the default', () => {
    expect(parseColorPatch({ kind: 'trade', slug: 'roofing', hue: 'sage' })).toEqual({ set: { 'trade:roofing': 'sage' }, remove: [] })
    expect(parseColorPatch({ kind: 'category', slug: 'commercial', hue: null })).toEqual({ set: {}, remove: ['category:commercial'] })
    for (const bad of [{ kind: 'trade', slug: 'roofing', hue: '#000' }, { kind: 'x', slug: 'roofing', hue: 'sage' }, { kind: 'trade', slug: 'a b', hue: 'sage' }]) {
      expect(parseColorPatch(bad)).toHaveProperty('error')
    }
    const after = mergeSettingsAt({ colorCoding: { 'trade:siding': 'clay' }, keep: 1 }, ['colorCoding'], { 'trade:roofing': 'sage' }, [])
    expect(after).toEqual({ keep: 1, colorCoding: { 'trade:siding': 'clay', 'trade:roofing': 'sage' } })
  })

  it('the setting is only written at its own path', async () => {
    const res = await mergeOrgSettings({} as never, 'org', { colorCoding: {} })
    expect(res.error).toContain('colorCoding')
  })
})
