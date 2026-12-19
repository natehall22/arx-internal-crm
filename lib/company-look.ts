/**
 * The company's look: each company picks its own staff-screen colors (owner direction 2026-12-19: "every company coming in
 * has their own unique look and colors"). Settings → Company & features → Look, owners only.
 *
 * Stored at `orgs.settings.look` = { preset, primary?, accent?, card? }, written only by PATCH /api/admin/settings
 * `type: 'look'` (`isSuperAdmin`) through `mergeOrgSettings` path ['look'] (top-level writes refused). Nothing stored = Plain:
 * the white/gray screens every company had, with no variables set and the original classes (the original company unchanged).
 * This is the STAFF look only; a quote template's `accent_color` stays the customer-document color.
 *
 * ONE place maps a look to CSS variables (`lookVars`); the root layout puts them on <html> for the signed-in company on every
 * server render (no flash). Tailwind's `theme-*` tokens and the dial (components/ui/goal-ring.tsx) read the same variables.
 * Readability guard: text is always dark ink (#2c2c2a) on a light surface. A custom card / page color is lightened until ink
 * reads at 7:1 or better; the selected-chip text picks dark or white, darkening the primary until it reads at 4.5:1.
 * Client-safe and dependency-free (tailwind.config.ts loads `THEME_TOKENS` from here).
 */

export const LOOK_PRESETS = ['plain', 'precision', 'cream_gold', 'navy_gold', 'custom'] as const
export type LookPreset = (typeof LOOK_PRESETS)[number]

export const LOOK_PRESET_LABELS: Record<LookPreset, string> = {
  plain: 'Plain',
  precision: 'Navy, gold & cream',
  cream_gold: 'Cream & Gold',
  navy_gold: 'Navy & Gold',
  custom: 'Your colors',
}

export type CompanyLook = { preset: LookPreset; primary?: string; accent?: string; card?: string }

/** Plain screens vs screens drawn with the company's look (the `theme-*` classes). */
export type UiTone = 'plain' | 'themed'

export const LOOK_SETTINGS_KEY = 'look'

/** All text on the app's light surfaces. */
export const INK = '#2c2c2a'
const WHITE = '#ffffff'
/** Ink on a page or card must reach this (AAA body text). */
export const MIN_TEXT_CONTRAST = 7
/** Text on the selected-chip fill (16px semibold) must reach this. */
export const MIN_CHIP_CONTRAST = 4.5

// ---------------------------------------------------------------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------------------------------------------------------------

const HEX = /^#[0-9a-f]{6}$/i

export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && HEX.test(v)
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function hex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('')}`
}

/** `a` moved `t` (0..1) of the way to `b`. */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a)
  const y = rgb(b)
  return hex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t])
}

/** WCAG relative luminance. */
function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio (1..21). */
export function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** The surface, lightened toward white until dark ink reads at `min` on it (a surface for text is always light). */
export function readableSurface(color: string, min = MIN_TEXT_CONTRAST): string {
  let c = color.toLowerCase()
  for (let i = 0; i < 40 && contrast(INK, c) < min; i++) c = mix(c, WHITE, 0.08)
  return contrast(INK, c) < min ? WHITE : c
}

/** A text color from `color`, darkened until it reads at `min` on every surface given (headings in the company color). */
export function readableInk(color: string, surfaces: string[], min = MIN_TEXT_CONTRAST): string {
  let c = color.toLowerCase()
  for (let i = 0; i < 40 && surfaces.some((s) => contrast(c, s) < min); i++) c = mix(c, '#000000', 0.08)
  return surfaces.some((s) => contrast(c, s) < min) ? INK : c
}

/** A fill for chip text: dark ink if it reads, else white, darkening the fill until white reads. */
export function readableFill(color: string, min = MIN_CHIP_CONTRAST): { fill: string; text: string } {
  const c = color.toLowerCase()
  if (contrast(INK, c) >= min) return { fill: c, text: INK }
  let f = c
  for (let i = 0; i < 40 && contrast(WHITE, f) < min; i++) f = mix(f, '#000000', 0.08)
  return { fill: f, text: WHITE }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Look → variables (the ONE mapping)
// ---------------------------------------------------------------------------------------------------------------------------------

/** The variables a themed screen and the dial read. */
export type ThemeVars = {
  page: string
  cardTop: string
  card: string
  cardDeep: string
  accent: string
  accentLight: string
  primary: string
  onPrimary: string
  /** Gold-style active states (current step, accent buttons): the accent as a fill and the text that reads on it. */
  accentFill: string
  onAccent: string
  /** Section headings and the card's top edge: the main color, dark enough to read on the page and the card. */
  heading: string
  dialFrom: string
  dialMid: string
  dialTo: string
  needle: string
  trackFrom: string
  trackTo: string
}

const VAR_NAMES: Record<keyof ThemeVars, string> = {
  page: '--theme-page',
  cardTop: '--theme-card-top',
  card: '--theme-card',
  cardDeep: '--theme-card-deep',
  accent: '--theme-accent',
  accentLight: '--theme-accent-light',
  primary: '--theme-primary',
  onPrimary: '--theme-on-primary',
  heading: '--theme-heading',
  accentFill: '--theme-accent-fill',
  onAccent: '--theme-on-accent',
  dialFrom: '--theme-dial-from',
  dialMid: '--theme-dial-mid',
  dialTo: '--theme-dial-to',
  needle: '--theme-needle',
  trackFrom: '--theme-track-from',
  trackTo: '--theme-track-to',
}

/**
 * What a variable reads when none is set (Plain, or a page outside the signed-in app): today's plain colors. The dial's
 * "good" color in Plain is the same green as the margin bar's goal line.
 */
export const PLAIN_VARS: Readonly<ThemeVars> = Object.freeze({
  page: '#f9fafb',
  cardTop: '#ffffff',
  card: '#ffffff',
  cardDeep: '#f6f5f2',
  accent: '#e3e1db',
  accentLight: '#f6f5f2',
  primary: '#6a6119',
  onPrimary: '#ffffff',
  heading: '#111827',
  accentFill: '#6a6119',
  onAccent: '#ffffff',
  dialFrom: '#065f46',
  dialMid: '#059669',
  dialTo: '#34d399',
  needle: '#2c2c2a',
  trackFrom: '#f1f0ec',
  trackTo: '#e3e1db',
})

/**
 * Ready-made looks. `precision` = Precision Maintenance's own calculator colors (navy #17294a and gold #efac19 from its quote
 * paper, its metallic gold #dbb67f, cream #fff0cc), owner direction 2026-12-19: color structure, not a flat cream wash.
 */
const PRESET_COLORS: Record<'precision' | 'cream_gold' | 'navy_gold', { page: string; card: string; accent: string; primary: string }> = {
  precision: { page: '#f3ecdc', card: '#fdf9ef', accent: '#dbb67f', primary: '#17294a' },
  cream_gold: { page: '#F6F1E7', card: '#F7F3E8', accent: '#C4A35A', primary: '#152238' },
  navy_gold: { page: '#EEF1F6', card: '#F5F7FB', accent: '#C4A35A', primary: '#152238' },
}

/** Starting colors for "Your colors" before the owner picks any. */
export const CUSTOM_DEFAULTS = { primary: '#152238', accent: '#C4A35A', card: '#F7F3E8' } as const

/** The colors a look draws with, after the readability guard. null = Plain (no variables). */
export function lookColors(look: CompanyLook): { page: string; card: string; accent: string; primary: string } | null {
  if (look.preset === 'plain') return null
  if (look.preset !== 'custom') return PRESET_COLORS[look.preset]
  const card = isHexColor(look.card) ? look.card : CUSTOM_DEFAULTS.card
  const accent = isHexColor(look.accent) ? look.accent : CUSTOM_DEFAULTS.accent
  const primary = isHexColor(look.primary) ? look.primary : CUSTOM_DEFAULTS.primary
  return { card, accent, primary, page: mix(card, accent, 0.1) }
}

export function themeVars(look: CompanyLook): ThemeVars | null {
  const c = lookColors(look)
  if (!c) return null
  const card = readableSurface(c.card)
  const page = readableSurface(c.page)
  const chip = readableFill(c.primary)
  const accentChip = readableFill(c.accent)
  return {
    page,
    cardTop: mix(card, WHITE, 0.6),
    card,
    // The bottom of the margin bar's gradient: text sits on it, so it is held to the same rule.
    cardDeep: readableSurface(mix(card, c.accent, 0.25)),
    accent: c.accent.toLowerCase(),
    accentLight: mix(c.accent, WHITE, 0.35),
    primary: chip.fill,
    onPrimary: chip.text,
    heading: readableInk(c.primary, [card, page]),
    accentFill: accentChip.fill,
    onAccent: accentChip.text,
    dialFrom: mix(c.accent, '#000000', 0.35),
    dialMid: c.accent.toLowerCase(),
    dialTo: mix(c.accent, WHITE, 0.4),
    needle: mix(c.primary, '#000000', 0.1),
    trackFrom: mix(card, c.accent, 0.15),
    trackTo: mix(card, c.accent, 0.4),
  }
}

/** The style to put on <html> (or a preview box): CSS variable → color. Empty for Plain. */
export function lookStyle(look: CompanyLook): Record<string, string> {
  const v = themeVars(look)
  if (!v) return {}
  return Object.fromEntries((Object.keys(VAR_NAMES) as Array<keyof ThemeVars>).map((k) => [VAR_NAMES[k], v[k]]))
}

/** A CSS `var()` with the Plain fallback, for inline SVG paint and the Tailwind tokens. */
export function themeVar(k: keyof ThemeVars): string {
  return `var(${VAR_NAMES[k]}, ${PLAIN_VARS[k]})`
}

/** Tailwind tokens (tailwind.config.ts): `bg-theme-page`, `border-theme-accent`, `bg-theme-primary`, `text-theme-on-primary`… */
export const THEME_TOKENS = {
  colors: {
    page: themeVar('page'),
    accent: themeVar('accent'),
    primary: themeVar('primary'),
    'on-primary': themeVar('onPrimary'),
    heading: themeVar('heading'),
    'accent-fill': themeVar('accentFill'),
    'on-accent': themeVar('onAccent'),
  },
  backgroundImage: {
    'theme-card': `linear-gradient(180deg, ${themeVar('cardTop')}, ${themeVar('card')})`,
    'theme-bar': `linear-gradient(180deg, ${themeVar('cardTop')} 0%, ${themeVar('card')} 62%, ${themeVar('cardDeep')} 100%)`,
    'theme-stripe': `linear-gradient(90deg, ${themeVar('primary')} 0%, ${themeVar('accent')} 55%, ${themeVar('accentLight')} 100%)`,
  },
} as const

/** The class sets a themed screen uses (plain screens keep their own classes). */
export const LOOK_CLASS = {
  page: 'bg-theme-page',
  /** Cream card with a gold edge and a thicker gold top edge (the colored dimension). */
  card: 'border-theme-accent border-t-4 border-t-theme-accent bg-theme-card',
  /** A section heading in the main color (dark on light). */
  heading: 'text-theme-heading',
  /** The builder's step bar: a main-color (navy) header with a gold edge; its text is `on-primary` (checked at 4.5:1). */
  stickyBar: 'border-b-2 border-theme-accent bg-theme-primary text-theme-on-primary',
  onBar: 'text-theme-on-primary',
  activeStep: 'bg-theme-accent-fill text-theme-on-accent',
  bottomBar: 'border-theme-accent bg-theme-bar',
} as const

/** The themed class set, or `plain` when the company is on Plain. */
export function toneClass(tone: UiTone, key: keyof typeof LOOK_CLASS, plain: string): string {
  return tone === 'themed' ? LOOK_CLASS[key] : plain
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Stored setting
// ---------------------------------------------------------------------------------------------------------------------------------

/** Plain unless a known preset is stored. Unknown or broken values read as Plain. */
export function readCompanyLook(settings: unknown): CompanyLook {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {}
  const raw = s[LOOK_SETTINGS_KEY]
  const l = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const preset = (LOOK_PRESETS as readonly string[]).includes(String(l.preset)) ? (l.preset as LookPreset) : 'plain'
  const out: CompanyLook = { preset }
  for (const k of ['primary', 'accent', 'card'] as const) if (isHexColor(l[k])) out[k] = (l[k] as string).toLowerCase()
  return out
}

export function uiToneOf(settings: unknown): UiTone {
  return readCompanyLook(settings).preset === 'plain' ? 'plain' : 'themed'
}

/** A save from the Look card: `{ preset, primary?, accent?, card? }` → the keys to merge at ['look'], or why not. */
export function parseLookPatch(body: unknown): { set: Record<string, string> } | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  if (!(LOOK_PRESETS as readonly string[]).includes(String(b.preset))) return { error: 'Pick a look' }
  const set: Record<string, string> = { preset: b.preset as string }
  for (const k of ['primary', 'accent', 'card'] as const) {
    if (b[k] === undefined) continue
    if (!isHexColor(b[k])) return { error: `${k} must be a color like #1a2b3c` }
    set[k] = (b[k] as string).toLowerCase()
  }
  return { set }
}
