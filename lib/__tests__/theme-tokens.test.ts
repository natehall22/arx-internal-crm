import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

import { contrast, lookStyle, PEARL_SAGE, PEARL_TINTS } from '@/lib/company-look'
import { tokenName } from '@/lib/token-name'
import { ARBITRARY, BRIGHT_FILLS, DARK, DARK_LOOK, DARK_ROOT, DARK_SOFT, DARK_SOFT_ROOT, TOKENS, channels, darkForHex, darkRules, softDarkTokens, themeColors } from '@/lib/theme-tokens'
import { readThemeMode, THEME_MODES, themeKey, themeScript } from '@/lib/theme-mode'

const DARK_SURFACES = [DARK.ground, DARK.panel, DARK.inset]

describe('dark mode colors', () => {
  it('light mode is unchanged: every utility falls back to its own color', () => {
    expect((themeColors('b').white as string)).toBe('rgb(var(--p-b-white, 255 255 255) / <alpha-value>)')
    expect((themeColors('t').ink as Record<string, string>).DEFAULT).toBe('rgb(var(--p-t-ink, 44 44 42) / <alpha-value>)')
  })

  it('every dark text color reads at 4.5:1 on every dark surface', () => {
    for (const t of TOKENS.filter((x) => x.role === 't')) {
      for (const s of DARK_SURFACES) expect([t.family, t.shade, contrast(t.dark, s) >= 4.5]).toEqual([t.family, t.shade, true])
    }
    for (const c of [DARK.ink, DARK.muted, DARK.gold]) expect(contrast(c, DARK.line)).toBeGreaterThanOrEqual(4.5)
  })

  it('every tinted or neutral background has a dark value that carries its own text', () => {
    // Color-coding tokens pair with their own ink: lib/__tests__/color-code.test.ts.
    for (const bg of TOKENS.filter((x) => x.role === 'b' && x.family !== 'cc')) {
      const hue = bg.family === 'brand' || ['white', 'surface', 'gray', 'slate', 'zinc', 'neutral', 'stone'].includes(bg.family) ? null : bg.family
      for (const c of [DARK.ink, DARK.ink2]) expect([bg.family, bg.shade, contrast(c, bg.dark) >= 4.5]).toEqual([bg.family, bg.shade, true])
      if (hue) {
        const pill = TOKENS.find((x) => x.role === 't' && x.family === hue && x.shade === '800')!
        expect([hue, bg.shade, contrast(pill.dark, bg.dark) >= 4.5]).toEqual([hue, bg.shade, true])
      }
    }
  })

  it('the home tiles’ tone colors go through the theme variables, so dark mode gets its light twin', () => {
    const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8')
    for (const [family, shade] of [['amber', '900'], ['red', '800'], ['green', '800']]) {
      const color = (themeColors('t')[family] as Record<string, string>)[shade].replace(' / <alpha-value>', '')
      expect(css).toContain(`.home-value.text-${family}-${shade} { color: ${color}; }`)
    }
  })

  it('every hand-written dark-text or light-surface hex in the app has a dark counterpart', () => {
    const src = execFileSync('git', ['grep', '-hoE', '(text|bg)-\\[#[0-9a-fA-F]+\\]', '--', 'app', 'components', ':!app/(canvass-app)'], { encoding: 'utf8' })
    const missing = new Set<string>()
    for (const m of src.split('\n').filter(Boolean)) {
      const [, util, color] = /(text|bg)-\[(#[0-9a-fA-F]+)\]/.exec(m)!
      const full = color.length === 4 ? color.replace(/[0-9a-f]/gi, '$&$&') : color.slice(0, 7)
      // Light text and dark / bright fills are fine as they are.
      const needs = util === 'text' ? contrast(full, '#ffffff') >= 7 : contrast(full, '#000000') >= 15
      const known = (util === 'text' ? ARBITRARY.text : ARBITRARY.bg) as readonly string[]
      if (needs && !known.includes(color) && !(BRIGHT_FILLS as readonly string[]).includes(color)) missing.add(m)
    }
    expect(Array.from(missing)).toEqual([])
    for (const c of ARBITRARY.text) for (const s of DARK_SURFACES) expect(contrast(darkForHex('text', c), s)).toBeGreaterThanOrEqual(4.5)
    for (const c of ARBITRARY.bg) expect(contrast(DARK.ink, darkForHex('bg', c))).toBeGreaterThanOrEqual(4.5)
  })

  it('light-only pages (customer, signing, canvass, print, crew) never take a dark variable', () => {
    expect(DARK_ROOT).toBe(':root[data-theme="dark"]:not(:has([data-light-only], .crew-skin))')
    const screen = (darkRules()['@media screen'] as Record<string, Record<string, string>>)
    expect(screen[DARK_ROOT]['--p-b-white']).toContain('!important')
    for (const p of ['components/look/PlainLookScope.tsx', 'app/(canvass-app)/layout.tsx', 'components/AuthShell.tsx', 'app/invoices/[invoiceId]/print/page.tsx']) {
      expect(readFileSync(join(process.cwd(), p), 'utf8')).toContain('data-light-only')
    }
  })

  it('each theme choice is remembered per person and set before paint', () => {
    expect(themeKey('u1')).toBe('arx-theme:u1')
    // Dark is opt-in: nothing stored (or anything odd) is light, and the device's dark mode is never read.
    expect(THEME_MODES).toEqual(['light', 'dark'])
    window.localStorage.clear()
    expect(readThemeMode('u1')).toBe('light')
    window.localStorage.setItem('arx-theme:u1', 'system')
    expect(readThemeMode('u1')).toBe('light')
    window.localStorage.setItem('arx-theme:u1', 'dark')
    expect(readThemeMode('u1')).toBe('dark')
    expect(themeScript('u1')).not.toContain('prefers-color-scheme')
    expect(themeScript('u1')).toContain("m==='dark'?'dark':'light'")
    expect(themeScript('3f2a-9b')).toContain("localStorage.getItem('arx-theme:3f2a-9b')")
    expect(themeScript(null)).toBeNull()
    expect(themeScript("x');alert(1)//")).toBeNull()
  })

  it('Pearl & Sage: every text on its surface reads at 4.5:1, light and dark', () => {
    const v = lookStyle({ preset: 'pearl_sage' })
    const light = ['#ffffff', PEARL_SAGE.page, PEARL_SAGE.card, '#f4f7f5', '#e8eeeb', '#e5ece4', '#f5f3ed']
    // Plus the soft panel, line fills, and the strongest point of each page glow.
    light.push(PEARL_SAGE.panel2, PEARL_SAGE.line, '#d5deda', '#e1dece', '#f2efe4')
    const { page: _p, card: _c, panel2: _p2, line: _l, ...inks } = PEARL_SAGE
    for (const s of light) for (const c of Object.values(inks)) expect([c, s, contrast(c, s) >= 4.5]).toEqual([c, s, true])
    // Each text color on every faint pill tint, and white / pale text on the gold that replaces the olive fills.
    for (const s of Object.values(PEARL_TINTS).flat()) for (const c of Object.values(inks)) expect([c, s, contrast(c, s) >= 4.5]).toEqual([c, s, true])
    // Solid brand fills wear the look's gold: its on-accent text on every stop, never white.
    for (const k of ['--theme-accent-fill', '--theme-accent-fill-mid', '--theme-accent-fill-to']) expect(contrast(v['--theme-on-accent'], v[k])).toBeGreaterThanOrEqual(4.5)
    const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8')
    const fill = css.split('\n').filter((l) => l.includes('data-look-shape="soft"') && l.includes('bg-brand-700'))
    expect(fill.length).toBeGreaterThan(0)
    expect(fill.join('\n')).toContain('color: var(--theme-on-accent)')
    // The quiet "done" stage: green text on the green tint, light and dark.
    expect(contrast(PEARL_SAGE.green, PEARL_TINTS.green[1])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(DARK_SOFT.green, DARK_SOFT.tints.green[1])).toBeGreaterThanOrEqual(4.5)
    // The current page: gold text on the faint gold tint over the sidebar (17% of #d6ab5a over #ffffff and #edf1ef).
    for (const s of ['#f8f1e3', '#eee5d6']) expect(contrast(PEARL_SAGE.gold, s)).toBeGreaterThanOrEqual(4.5)
    for (const s of [v['--theme-accent-fill'], v['--theme-accent-fill-mid']]) expect(contrast(v['--theme-on-accent'], s)).toBeGreaterThanOrEqual(4.5)
    for (const s of [...DARK_SURFACES, '#101719', '#212c2b', '#2a2b26']) for (const c of [DARK.ink, DARK.muted, DARK_LOOK['--theme-nav-active']]) expect([c, s, contrast(c, s) >= 4.5]).toEqual([c, s, true])
  })

  it('Pearl & Sage dark: its own colors on its own root only, all readable; other looks keep the shared dark', () => {
    const { ink, muted, gold, green, blue, red, ground, panel, inset, line } = DARK_SOFT
    const surfaces = [ground, panel, inset, line, '#101719', ...Object.values(DARK_SOFT.tints).flat()]
    for (const s of surfaces) for (const c of [ink, muted, gold, green, blue, red]) expect([c, s, contrast(c, s) >= 4.5]).toEqual([c, s, true])
    expect(DARK_SOFT_ROOT).toBe(`${DARK_ROOT}[data-look-shape="soft"]`)
    const screen = darkRules()['@media screen'] as Record<string, Record<string, string>>
    expect(screen[DARK_SOFT_ROOT]['--p-t-ink']).toBe(`${channels(ink)} !important`)
    expect(screen[DARK_ROOT]['--p-t-ink']).toBe(`${channels(DARK.ink)} !important`)
    // Every variable it sets is a real token, so light-only boxes and keep-light still reset it.
    const known = new Set(TOKENS.map((t) => tokenName(t)))
    for (const [role, family, shades] of softDarkTokens()) for (const shade of shades) expect([role, family, shade, known.has(tokenName({ role, family, shade }))]).toEqual([role, family, shade, true])
    for (const k of Object.keys(lookStyle({ preset: 'pearl_sage' })).filter((x) => x.startsWith('--p-'))) expect([k, known.has(k)]).toEqual([k, true])
  })
})
