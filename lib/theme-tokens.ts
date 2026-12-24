/**
 * Dark mode colors (staff screens only). ONE table: tailwind.config.ts builds the utility colors and the dark rules from it.
 *
 * Every light-surface utility (`bg-white`, `text-gray-700`, `border-gray-200`, tinted pills…) reads a variable `--p-<role>-<color>`
 * whose fallback is Tailwind's own value, so light mode renders exactly as before. Dark mode sets the variables on <html>
 * (`data-theme="dark"`, lib/theme-mode.ts) unless the page is light-only (`data-light-only`: customer, signing, canvass, print; or
 * `.crew-skin`). `.keep-light` resets a subtree. Text on dark fills (text-white, gray-50..400) is not touched.
 * Contrast of every pair is tested in lib/__tests__/theme-tokens.test.ts.
 *
 * Relative import only (tailwind.config.ts loads this file).
 */
import colors from 'tailwindcss/colors'

import { HUES as CODE_HUES, HUE_KEYS as CODE_HUE_KEYS } from './color-code'
import { contrast, mix } from './company-look'
import { tokenName } from './token-name'

/** The dark surfaces and inks ("pearl & sage" dark, owner 2026-12-22). */
export const DARK = {
  ground: '#0b1113',
  panel: '#151d20',
  inset: '#1b2528',
  line: '#263132',
  line2: '#34423f',
  line3: '#5c716d',
  ink: '#e9e9e3',
  ink2: '#ccd3cf',
  muted: '#a4b4b2',
  gold: '#e5bb78',
  /** Tinted pills and notes are mixed from this toward the hue. */
  tint: '#172023',
} as const

const NEUTRALS = ['gray', 'slate', 'zinc', 'neutral', 'stone'] as const
export const HUES = ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'] as const

/** The app's own colors (tailwind.config.ts), light values. */
export const BRAND = { 50: '#f7f5e6', 100: '#efebc9', 200: '#e0d89b', 500: '#a79a2e', 600: '#857a20', 700: '#6a6119', 800: '#544d16', 900: '#3f3a12' } as const

export type Role = 't' | 'b' | 'l'
export type Token = { role: Role; family: string; shade: string; light: string; dark: string }

const palette = colors as unknown as Record<string, Record<string, string>>

function buildTokens(): Token[] {
  const out: Token[] = []
  const add = (role: Role, family: string, shade: string, light: string, dark: string) => out.push({ role, family, shade, light, dark })
  // Text
  add('t', 'ink', 'DEFAULT', '#2c2c2a', DARK.ink)
  add('t', 'ink', 'muted', '#454440', '#c3cfcd')
  add('t', 'black', 'DEFAULT', '#000000', DARK.ink)
  add('t', 'danger', 'DEFAULT', '#b42318', '#fca5a5')
  for (const f of NEUTRALS) {
    for (const s of ['500', '600']) add('t', f, s, palette[f][s], DARK.muted)
    add('t', f, '700', palette[f]['700'], DARK.ink2)
    for (const s of ['800', '900', '950']) add('t', f, s, palette[f][s], DARK.ink)
  }
  const textShade: Record<string, string> = { 500: '400', 600: '400', 700: '300', 800: '200', 900: '200', 950: '100' }
  for (const f of HUES) for (const [s, d] of Object.entries(textShade)) add('t', f, s, palette[f][s], palette[f][d])
  for (const s of ['500', '600', '700'] as const) add('t', 'brand', s, BRAND[Number(s) as 500], DARK.gold)
  for (const s of ['800', '900'] as const) add('t', 'brand', s, BRAND[Number(s) as 800], '#f1d5a1')
  // Backgrounds
  add('b', 'white', 'DEFAULT', '#ffffff', DARK.panel)
  add('b', 'surface', 'DEFAULT', '#ffffff', DARK.panel)
  add('b', 'surface', 'subtle', '#f6f5f2', DARK.ground)
  add('b', 'surface', 'line', '#e3e1db', DARK.line)
  for (const f of NEUTRALS) {
    add('b', f, '50', palette[f]['50'], DARK.ground)
    add('b', f, '100', palette[f]['100'], DARK.inset)
    add('b', f, '200', palette[f]['200'], DARK.line)
    add('b', f, '300', palette[f]['300'], DARK.line2)
  }
  const tint: Record<string, number> = { 50: 0.1, 100: 0.17, 200: 0.26 }
  for (const f of HUES) for (const [s, t] of Object.entries(tint)) add('b', f, s, palette[f][s], mix(DARK.tint, palette[f]['500'], t))
  for (const [s, t] of Object.entries(tint)) add('b', 'brand', s, BRAND[Number(s) as 50], mix(DARK.tint, DARK.gold, t))
  // Borders and dividers
  add('l', 'surface', 'line', '#e3e1db', DARK.line)
  add('l', 'ink', 'DEFAULT', '#2c2c2a', DARK.muted)
  for (const f of NEUTRALS) {
    add('l', f, '50', palette[f]['50'], DARK.line)
    add('l', f, '100', palette[f]['100'], DARK.line)
    add('l', f, '200', palette[f]['200'], DARK.line)
    add('l', f, '300', palette[f]['300'], DARK.line2)
    add('l', f, '400', palette[f]['400'], DARK.line3)
    for (const s of ['800', '900']) add('l', f, s, palette[f][s], DARK.muted)
  }
  for (const f of HUES) {
    add('l', f, '100', palette[f]['100'], mix(DARK.tint, palette[f]['500'], 0.28))
    add('l', f, '200', palette[f]['200'], mix(DARK.tint, palette[f]['500'], 0.4))
    add('l', f, '300', palette[f]['300'], mix(DARK.tint, palette[f]['500'], 0.55))
  }
  for (const s of ['50', '100', '200'] as const) add('l', 'brand', s, BRAND[Number(s) as 50], mix(DARK.tint, DARK.gold, 0.4))
  // Color coding (lib/color-code.ts owns the values): bg-cc-<hue>, text-cc-<hue>, border-cc-<hue> and their -solid.
  for (const h of CODE_HUE_KEYS) {
    const { light, dark } = CODE_HUES[h]
    add('b', 'cc', h, light.fill, dark.fill)
    add('b', 'cc', `${h}-solid`, light.solid, dark.solid)
    add('t', 'cc', h, light.ink, dark.ink)
    add('l', 'cc', h, light.line, dark.line)
    add('l', 'cc', `${h}-solid`, light.solid, dark.solid)
  }
  return out
}

export const TOKENS: readonly Token[] = buildTokens()

/** "#rrggbb" → "r g b" (Tailwind's channel form, so `/50` opacity still works). */
export function channels(color: string): string {
  const h = color.length === 4 ? color.replace(/[0-9a-f]/gi, '$&$&') : color
  const n = parseInt(h.slice(1, 7), 16)
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`
}


/** The Tailwind color overrides for one utility role (textColor / backgroundColor / borderColor). */
export function themeColors(role: Role): Record<string, string | Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const t of TOKENS) {
    if (t.role !== role) continue
    ;(out[t.family] ??= {})[t.shade] = `rgb(var(${tokenName(t)}, ${channels(t.light)}) / <alpha-value>)`
  }
  return Object.fromEntries(Object.entries(out).map(([f, s]) => [f, Object.keys(s).length === 1 && s.DEFAULT ? s.DEFAULT : s]))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Hand-written hex classes (`text-[#2c2c2a]`, `bg-[#f7f6f2]`): the same dark treatment, by the exact class name.
// The test scans app/ and components/: a new dark-text or light-surface hex must be listed here.
// ---------------------------------------------------------------------------------------------------------------------------------

export const ARBITRARY = {
  text: ['#2c2c2a', '#57574f', '#a32d2d', '#9b1c1c', '#111', '#9a3412', '#1A1917', '#7a4b00', '#5A544A', '#211F1D', '#1d4ed8', '#7f1d1d', '#6b6b68', '#4b4b48', '#1f2937', '#8A6D3B', '#2b0a3d', '#166534', '#14532d', '#8a4b00', '#8A1C12', '#7c2d12', '#78350f', '#1B3A6B', '#2B2A28', '#8a1f1f', '#3d0080', '#111827', '#374151', '#1e3a8a', '#991b1b', '#4b5563', '#7c4a03', '#666', '#1a5c2e', '#8a2010', '#064e3b', '#4f46e5'],
  bg: ['#f7f6f2', '#f1efe8', '#fff4cc', '#f2f1ee', '#fef3c7', '#dcfce7', '#e8f3ea', '#e6e4dc', '#e5e3dc', '#fff4d6', '#fee2e2', '#e8f5ec', '#FCFAF5', '#fff7ed', '#ffedd5', '#ffe5e5', '#f6f5f2', '#f4f3ee', '#efeee8', '#e8e6df', '#e5e7eb', '#dbeafe', '#F7F2E8', '#F6F1E7', '#E2D8C3', '#e9e7e2'],
  border: ['#2c2c2a', '#e5e3dc', '#d3d1c7', '#a8a69f', '#e6e4dc', '#8a877d', '#d6d3ca', '#c9c7c0', '#d6d4ce'],
} as const

/** Bright fills that stay bright in dark mode: text on them keeps its light-mode (dark) color. */
export const BRIGHT_FILLS = ['#E2BF73', '#EBCD8B', '#d9ba63', '#fff100', '#ffe600', '#C9A84C'] as const
const BRIGHT_HUES_500 = ['amber', 'yellow', 'lime'] as const

function hex6(c: string): string {
  return c.length === 4 ? c.replace(/[0-9a-f]/gi, '$&$&').toLowerCase() : c.toLowerCase()
}

/** The dark-mode color for a hand-written hex. */
export function darkForHex(role: keyof typeof ARBITRARY, color: string): string {
  const c = hex6(color)
  const n = parseInt(c.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  const neutral = Math.max(r, g, b) - Math.min(r, g, b) <= 24
  if (role === 'text') {
    if (neutral) return contrast(c, '#ffffff') >= 11 ? DARK.ink : DARK.muted
    let out = c
    for (let i = 0; i < 40 && contrast(out, DARK.inset) < 5.5; i++) out = mix(out, '#ffffff', 0.08)
    return out
  }
  if (role === 'border') return contrast(c, '#ffffff') >= 7 ? DARK.muted : contrast(c, '#ffffff') >= 2 ? DARK.line3 : DARK.line
  return neutral || Math.max(r, g, b) - Math.min(r, g, b) <= 32 ? DARK.inset : mix(DARK.tint, c, 0.16)
}

const esc = (cls: string) => cls.replace(/[^a-zA-Z0-9-]/g, (ch) => `\\${ch}`)

/** Light-only pages: no dark variable is ever set there. */
export const DARK_ROOT = ':root[data-theme="dark"]:not(:has([data-light-only], .crew-skin))'

/** Company-look variables (lib/company-look.ts) in dark mode. */
export const DARK_LOOK: Readonly<Record<string, string>> = {
  '--theme-primary': DARK.inset,
  '--theme-primary-to': DARK.panel,
  '--theme-on-primary': DARK.ink,
  '--theme-panel-gradient': `linear-gradient(120deg, ${DARK.inset}, ${DARK.panel})`,
  '--theme-header-gradient': 'linear-gradient(112deg, #212c2b, #1a2323 47%, #2a2b26)',
  '--theme-header-frame': 'linear-gradient(#2e3128, #2e3128)',
  '--theme-frame': `linear-gradient(${DARK.line}, ${DARK.line})`,
  '--theme-side-gradient': 'linear-gradient(155deg, #101719, #0b1113)',
  '--theme-top-bar': DARK.ground,
  '--theme-top-text': DARK.ink,
  '--theme-nav-text': DARK.muted,
  '--theme-nav-muted': DARK.muted,
  '--theme-nav-hover': DARK.inset,
  '--theme-nav-active': DARK.gold,
  '--theme-nav-bar': DARK.gold,
  '--theme-nav-active-bg': 'linear-gradient(95deg, rgba(214,171,90,0.17), rgba(214,171,90,0.024))',
  '--theme-nav-surface': 'dark',
  '--theme-accent-ink': 'var(--theme-accent-ink-dark, #e5bb78)',
  '--theme-accent-soft': 'var(--theme-accent-soft-dark, #31332c)',
}

export const LIGHT_ONLY_BOXES = ':is([data-light-only], .crew-skin)'

/** A look with its own shapes (`data-look-shape="soft"`, only Pearl & Sage) has its own dark colors; other looks keep DARK. */
export const DARK_SOFT_ROOT = `${DARK_ROOT}[data-look-shape="soft"]`

/**
 * Pearl & Sage dark = Evan's dark scheme as his demo renders it (owner 2026-12-23: "clone that"). Ground, panel, muted and
 * gold already equal DARK. Every value passes 4.5:1 as he wrote it. Tints are his pill alphas flattened on the panel: [50, 100].
 */
export const DARK_SOFT = {
  ...DARK,
  inset: '#202b2e',
  line: '#263032',
  ink: '#f1f4f2',
  green: '#7dd7b5',
  blue: '#89badf',
  red: '#f09e9a',
  headerEdge: '#34372f',
  tints: { green: ['#1b2727', '#1e2c2b'], blue: ['#1b262c', '#1f2c34'], red: ['#222527', '#272829'], amber: ['#222724', '#292c26'], brand: ['#222724', '#292c26'] },
} as const

/** What the soft look changes on top of the shared dark table: [role, family, shades, color]. */
export function softDarkTokens(): Array<[Role, string, string[], string]> {
  const d = DARK_SOFT
  const solid = ['500', '600', '700', '800', '900']
  const out: Array<[Role, string, string[], string]> = [
    ['t', 'ink', ['DEFAULT'], d.ink],
    ['t', 'black', ['DEFAULT'], d.ink],
    ['t', 'green', solid, d.green],
    ['t', 'blue', solid, d.blue],
    ['t', 'red', solid, d.red],
    ['t', 'danger', ['DEFAULT'], d.red],
    ['t', 'amber', ['500', '600', '700', '800'], d.gold],
    ['b', 'surface', ['line'], d.line],
    ['l', 'surface', ['line'], d.line],
  ]
  for (const f of NEUTRALS) out.push(['t', f, ['800', '900', '950'], d.ink], ['b', f, ['100'], d.inset], ['b', f, ['200'], d.line], ['l', f, ['50', '100', '200'], d.line])
  for (const [hue, [t50, t100]] of Object.entries(d.tints)) out.push(['b', hue, ['50'], t50], ['b', hue, ['100'], t100])
  return out
}

function softDarkVars(): Record<string, string> {
  const d = DARK_SOFT
  const vars: Record<string, string> = {}
  for (const [role, family, shades, color] of softDarkTokens()) for (const shade of shades) vars[tokenName({ role, family, shade })] = `${channels(color)} !important`
  const look: Record<string, string> = {
    '--theme-heading': d.ink,
    '--theme-needle': d.ink,
    '--theme-primary': d.inset,
    '--theme-on-primary': d.ink,
    '--theme-panel-gradient': `linear-gradient(120deg, ${d.inset}, ${d.panel})`,
    '--theme-header-frame': `linear-gradient(${d.headerEdge}, ${d.headerEdge})`,
    '--theme-frame': `linear-gradient(${d.line}, ${d.line})`,
    '--theme-edge': d.line,
    '--theme-top-text': d.ink,
    '--theme-nav-hover': d.inset,
    '--theme-accent-ink': '#e5bb78',
  }
  for (const [k, v] of Object.entries(look)) vars[k] = `${v} !important`
  return { ...vars, '--foreground': d.ink }
}

/**
 * The dark rules, as a Tailwind `addBase` object. Variables are `!important` so they beat a company look's inline variables.
 */
export function darkRules(): Record<string, unknown> {
  const vars: Record<string, string> = {}
  for (const t of TOKENS) vars[tokenName(t)] = `${channels(t.dark)} !important`
  const reset: Record<string, string> = {}
  for (const t of TOKENS) reset[tokenName(t)] = 'initial !important'
  const textReset: Record<string, string> = {}
  for (const t of TOKENS) if (t.role === 't') textReset[tokenName(t)] = 'initial'

  const hexRules: Record<string, Record<string, string>> = {}
  const prefix: Array<[string, string]> = [['', ''], ['hover:', ':hover'], ['disabled:', ':disabled']]
  const props = { text: ['text', 'color'], bg: ['bg', 'background-color'], border: ['border', 'border-color'] } as const
  for (const role of ['text', 'bg', 'border'] as const) {
    const [util, prop] = props[role]
    for (const color of ARBITRARY[role]) {
      for (const [variant, pseudo] of prefix) {
        // The variable is set only where dark applies, so a light-only page keeps the class's own color.
        hexRules[`:root[data-theme="dark"] .${esc(`${variant}${util}-[${color}]`)}${pseudo}`] = {
          [prop]: `rgb(var(--p-hex-${role}-${color.slice(1).toLowerCase()}, ${channels(hex6(color))}))`,
        }
      }
      vars[`--p-hex-${role}-${color.slice(1).toLowerCase()}`] = `${channels(darkForHex(role, color))} !important`
      reset[`--p-hex-${role}-${color.slice(1).toLowerCase()}`] = 'initial !important'
    }
  }

  for (const c of ARBITRARY.text) textReset[`--p-hex-text-${c.slice(1).toLowerCase()}`] = 'initial'

  const brightSelectors = [
    ...HUES.flatMap((h) => [`.bg-${h}-300`, `.bg-${h}-400`]),
    ...BRIGHT_HUES_500.map((h) => `.bg-${h}-500`),
    ...BRIGHT_FILLS.map((c) => `.${esc(`bg-[${c}]`)}`),
    '.bg-theme-gold',
    '.bg-theme-accent-fill',
    // Only while it can be pressed: a disabled one is a gray fill, and must follow the dark theme's own ink.
    '.look-btn-primary:not(:disabled):not([aria-disabled="true"])',
    '.look-chip-on',
  ]
  const bright = brightSelectors.map((s) => `:root[data-theme="dark"] ${s}`).join(', ')

  return {
    // Customer, signing, crew and print boxes never wear a look's palette (Pearl & Sage sets these on <html>), in light or print too.
    [LIGHT_ONLY_BOXES]: Object.fromEntries(TOKENS.map((t) => [tokenName(t), 'initial !important'])),
    '@media screen': {
      [DARK_ROOT]: {
        ...vars,
        'color-scheme': 'dark',
        '--background': DARK.ground,
        '--foreground': DARK.ink,
        '--theme-page': `${DARK.ground} !important`,
        '--theme-card-top': `${DARK.panel} !important`,
        '--theme-card': `${DARK.panel} !important`,
        '--theme-card-deep': `${DARK.panel} !important`,
        '--theme-edge': `${DARK.line} !important`,
        '--theme-heading': `${DARK.ink} !important`,
        '--theme-needle': `${DARK.ink} !important`,
        '--theme-track-from': `${DARK.line2} !important`,
        '--theme-track-to': `${DARK.line2} !important`,
        // A company look in dark: the same surfaces for every look; its gold button fills stay.
        ...Object.fromEntries(Object.entries(DARK_LOOK).map(([k, v]) => [k, `${v} !important`])),
      },
      [DARK_SOFT_ROOT]: softDarkVars(),
      [`${DARK_SOFT_ROOT} :is(input, textarea, select):not(.keep-light *)`]: { color: `${DARK_SOFT.ink} !important` },
      // The menu on a company with no look (its own gray classes) goes to the dark sidebar too.
      [`${DARK_ROOT} :is(aside, nav)[aria-label="Main"]`]: { 'background-image': DARK_LOOK['--theme-side-gradient'], 'background-color': DARK.ground, 'border-color': DARK.line },
      [`${DARK_ROOT} header.look-topbar`]: { 'background-color': DARK.ground, 'border-bottom': `1px solid ${DARK.line}` },
      // A subtree that stays light inside a dark page (a look preview, a document picture).
      ':root[data-theme="dark"] .keep-light': { ...reset, '--foreground': '#171717', color: '#171717', 'color-scheme': 'light' },
      [bright]: textReset,
      [`:where(${bright})`]: { color: '#19231d' },
      // Signatures and QR codes are black ink on nothing: they keep a white ground.
      [`${DARK_ROOT} :is(canvas, img[alt*="ignature" i], img[src^="data:image"])`]: { 'background-color': '#ffffff' },
      // Fields: the light rules in app/globals.css force dark ink on white with !important; these are their dark counterparts.
      [`${DARK_ROOT} :is(input, textarea, select):not(.keep-light *)`]: { color: `${DARK.ink} !important`, 'background-color': `${DARK.panel} !important` },
      [`${DARK_ROOT} :is(input, textarea):not(.keep-light *)::placeholder`]: { color: `${DARK.muted} !important` },
      ...hexRules,
    },
  }
}
