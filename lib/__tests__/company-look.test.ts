import { readFileSync } from 'fs'
import { join } from 'path'

import { mergeSettingsAt } from '@/lib/org-settings'
import {
  INK,
  MIN_CHIP_CONTRAST,
  MIN_TEXT_CONTRAST,
  mix,
  LOOK_PRESETS,
  PLAIN_VARS,
  contrast,
  lookStyle,
  customerButton,
  CUSTOMER_INK,
  parseCustomerButtonPatch,
  readCustomerButton,
  parseLookPatch,
  readCompanyLook,
  settingsOfRow,
  readableFill,
  readableSurface,
  themeVar,
  themeVars,
  mobileLook,
  MOBILE_LOOK_KEYS,
  toneClass,
  uiToneOf,
  quoteColor,
  quoteHeaderStyle,
} from '@/lib/company-look'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('company look: one setting, Pearl & Sage when none is chosen', () => {
  it('settings read with no look chosen = Pearl & Sage', () => {
    // A row read with NULL settings, `look: null`, and the same company after a later save all read the same.
    expect(readCompanyLook(settingsOfRow({ settings: null }))).toEqual({ preset: 'pearl_sage' })
    expect(readCompanyLook(settingsOfRow(null))).toEqual({ preset: 'plain' })
    for (const s of [{}, { look: null }, { daily_welcome_enabled: false }, { look: {} }, { look: { customerButton: '#1a2b3c' } }]) {
      expect(readCompanyLook(s)).toEqual({ preset: 'pearl_sage' })
      expect(uiToneOf(s)).toBe('themed')
      expect(mobileLook(s).preset).toBe('pearl_sage')
    }
  })

  it('no settings at all (signed out, failed read), a stored Plain, an unknown preset or a broken value = Plain: no variables, original classes', () => {
    for (const s of [undefined, null, 'x', [], { look: 'cream_gold' }, { look: { preset: 'plain' } }, { look: { preset: 'disco' } }]) {
      expect(readCompanyLook(s)).toEqual({ preset: 'plain' })
      expect(uiToneOf(s)).toBe('plain')
    }
    expect(lookStyle({ preset: 'plain' })).toEqual({})
    expect(themeVars({ preset: 'plain' })).toBeNull()
    expect(toneClass('plain', 'page', 'bg-gray-50')).toBe('bg-gray-50')
    expect(toneClass('themed', 'page', 'bg-gray-50')).toBe('bg-theme-page')
    // The variables fall back to today's plain colors wherever none are set.
    expect(themeVar('card')).toBe(`var(--theme-card, ${PLAIN_VARS.card})`)
  })

  it('maps a look to CSS variables in ONE place', () => {
    expect(uiToneOf({ look: { preset: 'cream_gold' } })).toBe('themed')
    const cream = lookStyle({ preset: 'cream_gold' })
    expect(cream['--theme-page']).toBe('#f6f1e7')
    expect(cream['--theme-accent']).toBe('#c4a35a')
    expect(cream['--theme-primary']).toBe('#152238')
    expect(cream['--theme-on-primary']).toBe('#ffffff')
    expect(lookStyle({ preset: 'navy_gold' })['--theme-page']).toBe('#eef1f6')
    // Precision: its calculator's navy and gold. Navy header bar with white text, cream cards, navy headings.
    const precision = lookStyle({ preset: 'precision' })
    expect(precision).toMatchObject({
      '--theme-page': '#f5efdf', '--theme-card': '#fffdf7', '--theme-card-deep': '#f6ebd2', '--theme-edge': '#dac9a5',
      '--theme-heading': '#142945', '--theme-primary': '#203954', '--theme-primary-to': '#11253f', '--theme-on-primary': '#fffaf0',
      '--theme-accent': '#bb8e41', '--theme-accent-fill': '#d6a346', '--theme-accent-fill-mid': '#ffe3a0', '--theme-accent-fill-to': '#d5a047',
      '--theme-on-accent': '#12233b',
    })
    const custom = lookStyle({ preset: 'custom', primary: '#004d40', accent: '#ff8f00', card: '#fffde7' })
    expect(custom['--theme-card']).toBe('#fffde7')
    expect(custom['--theme-accent']).toBe('#ff8f00')
    expect(Object.keys(custom).every((k) => k.startsWith('--theme-') || k.startsWith('--tint-'))).toBe(true)
  })

  it('readability guard: text is always dark ink on a light surface, whatever colors the owner picks', () => {
    const dark = themeVars({ preset: 'custom', primary: '#ffeb3b', accent: '#333333', card: '#202020' })!
    for (const surface of [dark.page, dark.card, dark.cardDeep, dark.cardTop]) expect(contrast(INK, surface)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
    // A light main color takes dark text; a mid one is darkened until white reads.
    expect(dark.onPrimary).toBe(INK)
    expect(contrast(dark.onPrimary, dark.primary)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
    const mid = readableFill('#3fa7d6')
    expect(contrast(mid.text, mid.fill)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
    expect(readableSurface('#000000')).toMatch(/^#[0-9a-f]{6}$/)
    expect(contrast(INK, readableSurface('#000000'))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
    // A light color that already reads is kept as picked.
    expect(readableSurface('#fffde7')).toBe('#fffde7')
    // Every preset and a set of hostile custom colors: dark text on every light surface (7:1), light text only on the main
    // color fill (4.5:1), headings in the company color still 7:1, active-state text on the accent fill 4.5:1.
    const hostile = ['#000000', '#ffffff', '#ffff00', '#808080', '#3fa7d6', '#c4a35a', '#17294a', '#ff00ff']
    const looks = [
      ...LOOK_PRESETS.filter((p) => p !== 'plain' && p !== 'custom').map((preset) => ({ preset })),
      ...hostile.flatMap((a) => hostile.map((b) => ({ preset: 'custom' as const, primary: a, accent: b, card: hostile[(hostile.indexOf(a) + 3) % hostile.length] }))),
    ]
    for (const look of looks) {
      const v = themeVars(look)!
      for (const surface of [v.page, v.card, v.cardTop, v.cardDeep]) expect([look, surface, contrast(INK, surface) >= MIN_TEXT_CONTRAST]).toEqual([look, surface, true])
      expect([look, contrast(v.heading, v.card) >= MIN_TEXT_CONTRAST && contrast(v.heading, v.page) >= MIN_TEXT_CONTRAST]).toEqual([look, true])
      for (const f of [v.primary, v.primaryTo]) expect([look, f, contrast(v.onPrimary, f) >= MIN_CHIP_CONTRAST]).toEqual([look, f, true])
      for (const f of [v.accentFill, v.accentFillMid, v.accentFillTo]) expect([look, f, contrast(v.onAccent, f) >= MIN_CHIP_CONTRAST]).toEqual([look, f, true])
      const sideStops = ((v.sideGradient.match(/#[0-9a-f]{6}/g) ?? []) as string[]).concat(v.topBar)
      for (const f of sideStops) for (const t of [v.navText, v.onPrimary, v.navActive, v.navMuted]) expect([look, f, t, contrast(t, f) >= MIN_CHIP_CONTRAST]).toEqual([look, f, t, true])
    }
  })

  it('the save takes a known preset and real hex colors only, written per key under settings.look', () => {
    expect(parseLookPatch({ preset: 'custom', primary: '#ABCDEF' })).toEqual({ set: { preset: 'custom', primary: '#abcdef' } })
    expect(parseLookPatch({ preset: 'neon' })).toHaveProperty('error')
    expect(parseLookPatch({ preset: 'custom', card: 'red' })).toHaveProperty('error')
    expect(parseLookPatch({ preset: 'custom', card: 'url(x)' })).toHaveProperty('error')
    expect(mergeSettingsAt({ other: 1, look: { preset: 'custom', card: '#ffffff' } }, ['look'], { preset: 'cream_gold' })).toEqual({ other: 1, look: { preset: 'cream_gold', card: '#ffffff' } })
  })

  it('owner-only route, per-key merge at [look]; the old warm switch is gone', () => {
    const route = read('app/api/admin/settings/route.ts')
    const block = route.slice(route.indexOf("type === 'look'"), route.indexOf("type === 'features'"))
    expect(block).toMatch(/isSuperAdmin\(profile\)/)
    expect(block).toMatch(/mergeOrgSettings\(adminClient, profile\.org_id, parsed\.set, \{ path: \[LOOK_SETTINGS_KEY\] \}\)/)
    expect(route).not.toMatch(/warm_tone/)
    expect(read('lib/org-settings.ts')).toMatch(/'look' in set/)
  })

  it('no screen hard-codes the look colors; the layout sets the variables server-side', () => {
    const files = ['components/dashboard/CardGrid.tsx', 'components/proposals/QuickPricing.tsx', 'components/proposals/QuoteMarginPanel.tsx', 'components/ui/goal-ring.tsx', 'app/proposals/builder/page.tsx', 'app/dashboard/page.tsx']
    for (const f of files) {
      const src = read(f).toLowerCase()
      for (const h of ['#c4a35a', '#f6f1e7', '#f7f3e8', '#fffdf8', '#152238', 'warm-']) expect({ f, h, found: src.includes(h) }).toEqual({ f, h, found: false })
    }
    expect(read('app/layout.tsx')).toContain('loadRequestLookStyle()')
  })
})

describe('company look: gold / navy gradients for boxes and buttons', () => {
  it('Plain sets no gradient variable and no data-look; fallbacks are none', () => {
    expect(lookStyle({ preset: 'plain' })['--theme-gold-gradient']).toBeUndefined()
    expect(PLAIN_VARS.goldGradient).toBe('none')
    expect(PLAIN_VARS.panelGradient).toBe('none')
    expect(PLAIN_VARS.headerGradient).toBe('none')
    expect(lookStyle({ preset: 'plain' })['--theme-header-gradient']).toBeUndefined()
    expect(read('app/layout.tsx')).toContain("data-look={Object.keys(lookVars).length > 0 ? 'themed' : undefined}")
    // every rule is scoped to a look attribute, so Plain matches none; themed visual rules outrank a component's own single utility class
    const css = read('app/globals.css').split('/* Company look')[1].split('/* end company look */')[0]
    const rules = css.split('\n').filter((l) => l.includes('{') && !l.startsWith('/*') && !l.startsWith(' '))
    expect(rules.length).toBeGreaterThan(10)
    const classCount = (sel: string) => (sel.replace(/:not\(/g, '(').match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length
    for (const line of rules) {
      const sel = line.slice(0, line.indexOf('{')).trim()
      expect(/^\[data-look="(themed|plain)"\]/.test(sel)).toBe(true)
      expect(sel).not.toContain(':where')
      expect(classCount(sel)).toBeGreaterThanOrEqual(2)
    }
    // text on a gold / navy fill is set by a rule that beats the button's built-in text-white / text-ink
    expect(css).toMatch(/\.look-btn-primary:not\(:disabled\)[^{]*\{[^}]*color: var\(--theme-on-accent\)/)
    expect(css).toMatch(/\.bg-theme-panel \.look-btn-secondary[^{]*\{[^}]*color: var\(--theme-on-primary\)/)
    expect(css).toMatch(/\.look-card:not\(\.look-plain\) \.look-card:not\(\.look-plain\)/)
    // The AI change page (redesigned 2026-12-23) sets no colors of its own on kit cards, so it takes the company look throughout.
    expect(read('app/ai-changes/[id]/ReviewClient.tsx')).not.toContain('look-plain')
  })
  it('Precision uses the exact gold and navy gradients; dark text reads on every gold stop', () => {
    const p = lookStyle({ preset: 'precision' })
    expect(p['--theme-gold-gradient']).toBe('linear-gradient(115deg, #d6a346 0%, #ffe3a0 48%, #d5a047 100%)')
    expect(p['--theme-panel-gradient']).toBe('linear-gradient(120deg, #203954, #11253f)')
    expect(p['--theme-on-accent']).toBe('#12233b')
    expect(p['--theme-header-gradient']).toBe('linear-gradient(115deg, #fbf1d8 0%, #f6e3b4 45%, #fff6df 100%)')
    for (const stop of ['#d6a346', '#ffe3a0', '#d5a047']) expect(contrast('#12233b', stop)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
  })
  it('Charcoal & Gold skin keeps its exact values and passes the guard', () => {
    const p = lookStyle({ preset: 'arx_charcoal' })
    expect(p['--theme-gold-gradient']).toBe('linear-gradient(115deg, #a99d6c 0%, #ddd5ad 48%, #b3a878 100%)')
    expect(p['--theme-panel-gradient']).toBe('linear-gradient(120deg, #4a4a4a, #2b2b2b)')
    expect(p['--theme-page']).toBe('#f4f2ec')
    expect(p['--theme-on-accent']).toBe('#222222')
    for (const stop of ['#a99d6c', '#ddd5ad', '#b3a878']) expect(contrast('#222222', stop)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
    for (const stop of ['#4a4a4a', '#2b2b2b']) expect(contrast('#fffaf0', stop)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
  })
  it('sidebar text colors read on both panel stops, for every preset and for light or mid custom colors', () => {
    const looks = [{ preset: 'precision' }, { preset: 'arx_charcoal' }, { preset: 'cream_gold' }, { preset: 'navy_gold' }, { preset: 'custom' }, { preset: 'custom', primary: '#f5d76e', accent: '#ffe08a', card: '#ffffff' }, { preset: 'custom', primary: '#8a8a40', accent: '#c4a35a', card: '#f7f3e8' }] as const
    for (const l of looks) {
      const v = themeVars(l as never)!
      for (const c of [v.onPrimary, v.navActive, v.navMuted]) for (const f of [v.primary, v.primaryTo]) expect(contrast(c, f)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
      for (const stop of v.headerGradient.match(/#[0-9a-f]{6}/g)!) expect(contrast(v.heading, stop)).toBeGreaterThanOrEqual(7)
    }
  })
  it('every preset and custom look builds gradients from guarded stops', () => {
    for (const preset of ['precision', 'arx_charcoal', 'cream_gold', 'navy_gold', 'custom'] as const) {
      const v = themeVars({ preset })!
      expect(v.goldGradient).toContain(v.accentFill)
      const stops = v.headerGradient.match(/#[0-9a-f]{6}/g)!
      expect(stops).toHaveLength(3)
      for (const stop of stops) expect(contrast(v.heading, stop)).toBeGreaterThanOrEqual(7)
      for (const stop of [v.accentFill, v.accentFillMid, v.accentFillTo]) expect(contrast(v.onAccent, stop)).toBeGreaterThanOrEqual(MIN_CHIP_CONTRAST)
    }
  })
})

describe('mobileLook (iPhone app colors)', () => {
  it('is Plain with no colors when nothing is stored or the value is broken', () => {
    expect(mobileLook(undefined)).toEqual({ preset: 'plain', colors: null })
    expect(mobileLook({ look: { preset: 'nope' } })).toEqual({ preset: 'plain', colors: null })
  })
  it('sends exactly the themeVars hex values (one source) for a preset', () => {
    const r = mobileLook({ look: { preset: 'navy_gold' } })
    const v = themeVars({ preset: 'navy_gold' })
    expect(r.preset).toBe('navy_gold')
    for (const k of MOBILE_LOOK_KEYS) expect(r.colors![k]).toBe(v![k])
    for (const k of MOBILE_LOOK_KEYS) expect(r.colors![k]).toMatch(/^#[0-9a-f]{6}$/i)
  })
  it('uses the stored custom colors', () => {
    const c = { preset: 'custom', primary: '#112233', accent: '#c4a35a', card: '#f7f3e8' } as const
    const r = mobileLook({ look: c })
    expect(r.preset).toBe('custom')
    expect(r.colors!.card).toBe(themeVars(c)!.card)
  })
})

test('the request look never embeds orgs from users (ambiguous: users.org_id and orgs.install_scheduling_user_id)', () => {
  const src = read('lib/company-look-server.ts')
  expect(src).not.toMatch(/orgs\s*\(/)
})

test('customer and signing routes are always Plain', () => {
  for (const d of ['q', 'sign', 'm', 'pay', 'portal', 'contracts/sign', 'change-orders/sign', 'comp-agreements', 'book', 's', 'r', 'po']) {
    expect(read(`app/${d}/layout.tsx`)).toContain('@/components/look/PlainLookLayout')
  }
})

describe('accent text reads for any company color (UI kit)', () => {
  const colors = ['#9fbfa3', '#d6a346', '#4a4a4a', '#2f6fed', '#d92d20', '#a3e635', '#152238']
  it.each(colors)('%s: 4.5:1 on light and dark surfaces', (accent) => {
    const v = themeVars({ preset: 'custom', accent })!
    for (const s of [v.card, v.page, v.accentSoft]) expect(contrast(v.accentInk, s)).toBeGreaterThanOrEqual(4.5)
    for (const s of ['#151d20', '#1b2528', '#263132', v.accentSoftDark]) expect(contrast(v.accentInkDark, s)).toBeGreaterThanOrEqual(4.5)
  })
})

it('Pearl & Sage accent text is its own gold, and it reads', () => {
  const v = themeVars({ preset: 'pearl_sage' })!
  for (const s of [v.card, v.page, v.accentSoft]) expect(contrast(v.accentInk, s)).toBeGreaterThanOrEqual(4.5)
})

describe('customer button color: near-black unless the company picked one that reads', () => {
  it('nothing, a bad value or a middle tone = ink with white words', () => {
    for (const v of [undefined, '', 'red', '#12', '#777777']) expect(customerButton(v)).toEqual({ fill: CUSTOMER_INK, text: '#ffffff' })
  })

  it('picks white or ink words, always 4.5:1 or better', () => {
    expect(customerButton('#1F3A5F')).toEqual({ fill: '#1f3a5f', text: '#ffffff' })
    expect(customerButton('#d4ad6d')).toEqual({ fill: '#d4ad6d', text: CUSTOMER_INK })
    for (let i = 0; i < 4096; i += 7) {
      const b = customerButton(`#${i.toString(16).padStart(3, '0').replace(/./g, '$&$&')}`)
      expect(contrast(b.text, b.fill)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('reads and saves one key under settings.look, beside the staff look', () => {
    expect(readCustomerButton({ look: { preset: 'navy_gold', customerButton: '#1F3A5F' } })).toBe('#1f3a5f')
    expect(readCustomerButton({ look: { customerButton: 'navy' } })).toBe('')
    expect(parseCustomerButtonPatch({ color: '#ABCDEF' })).toEqual({ set: { customerButton: '#abcdef' } })
    expect(parseCustomerButtonPatch({ color: '' })).toEqual({ set: { customerButton: '' } })
    expect(parseCustomerButtonPatch({ color: 'blue' })).toHaveProperty('error')
  })
})

describe('a color too pale to see on a white page', () => {
  it.each(['#ffffff', '#fefefe', '#fff9d6'])('%s falls back to near-black', (c) => expect(customerButton(c)).toEqual({ fill: CUSTOMER_INK, text: '#ffffff' }))
  it('gold is still the company color', () => expect(customerButton('#d4ad6d').fill).toBe('#d4ad6d'))
})

describe('the color a quote starts in', () => {
  it('customer button color, else the look, else ink', () => {
    expect(quoteColor({ look: { preset: 'precision', customerButton: '#0b5d3b' } })).toBe('#0b5d3b')
    expect(quoteColor({ look: { preset: 'precision' } })).toBe('#203954')
    expect(quoteColor({})).toBe('#d4ad6d') // Pearl & Sage: its main color is near white, so its gold
    expect(quoteColor({ look: { preset: 'plain' } })).toBe('#211f1d')
    expect(quoteColor(null)).toBe('#211f1d')
    expect(quoteColor({ look: { customerButton: '#ffffff' } })).toBe('#211f1d') // unreadable: what its customer pages show
  })
  it('a stored color is drawn as it is, with words that read on it', () => {
    for (const c of ['#4f46e5', '#059669', '#dc2626', '#7c3aed', '#0891b2', '#ea580c', '#777777', '#D4AD6D', '#ffffff', '#000000']) {
      const s = quoteHeaderStyle(c, '#0b5d3b')
      expect(s.backgroundColor).toBe(c)
      expect(contrast(s.color, c)).toBeGreaterThanOrEqual(4.5)
    }
    expect(quoteHeaderStyle(null, '#0b5d3b').backgroundColor).toBe('#0b5d3b')
    expect(quoteHeaderStyle('red', null).backgroundColor).toBe('#211f1d')
  })
})

describe('the open phone tab stays readable', () => {
  it('washes with less accent (or none) wherever the menu words would drop under 4.5:1', () => {
    const looks = ['#ff8f00', '#ffffff', '#ffe08a', '#333333', '#c4a35a', '#00e5ff'].flatMap((accent) =>
      ['#004d40', '#112233', '#8a8a40', '#f5d76e'].map((primary) => ({ preset: 'custom' as const, primary, accent, card: '#ffffff' })))
    for (const look of looks) {
      const v = themeVars(look)!
      const share = parseInt(v.navTabTint, 10) / 100
      for (const stop of v.sideGradient.match(/#[0-9a-f]{6}/g)!) {
        // With no wash at all the words sit on the menu itself, which its own rule already checks.
        if (share) expect([look, contrast(v.navText, mix(stop, v.accent, share)) >= MIN_CHIP_CONTRAST]).toEqual([look, true])
      }
    }
  })
})
