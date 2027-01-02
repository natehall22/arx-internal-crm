/**
 * The company's look: each company picks its own staff-screen colors (owner direction 2026-12-19: "every company coming in
 * has their own unique look and colors"). Settings → Company & features → Look, owners only.
 *
 * Stored at `orgs.settings.look` = { preset, primary?, accent?, card? }, written only by PATCH /api/admin/settings
 * `type: 'look'` (`isSuperAdmin`) through `mergeOrgSettings` path ['look'] (top-level writes refused). A company whose settings were
 * read and that has chosen no look = Pearl & Sage (2026-12-26). Plain (stored, unreadable, or no settings at all: signed out,
 * a failed read) is the white/gray screens, with no variables set and the original classes.
 * This is the STAFF look only; a quote template's `accent_color` stays the customer-document color.
 *
 * ONE place maps a look to CSS variables (`lookVars`); the root layout puts them on <html> for the signed-in company on every
 * server render (no flash). Tailwind's `theme-*` tokens and the dial (components/ui/goal-ring.tsx) read the same variables.
 * Readability guard: text is always dark ink on a light surface (dark mode is per person and separate: lib/theme-tokens.ts). A custom card / page color is lightened until ink
 * reads at 7:1 or better; the selected-chip text picks dark or white, darkening the primary until it reads at 4.5:1.
 * Client-safe, no packages (tailwind.config.ts loads `THEME_TOKENS` from here).
 */

import { tokenName } from './token-name'

export const LOOK_PRESETS = ['plain', 'precision', 'arx_charcoal', 'cream_gold', 'navy_gold', 'pearl_sage', 'custom'] as const
export type LookPreset = (typeof LOOK_PRESETS)[number]

export const LOOK_PRESET_LABELS: Record<LookPreset, string> = {
  plain: 'Plain',
  precision: 'Luxury Cream (navy & gold)',
  arx_charcoal: 'Charcoal & Gold',
  cream_gold: 'Cream & Gold',
  navy_gold: 'Navy & Gold',
  pearl_sage: 'Pearl & Sage',
  custom: 'Your colors',
}

export type CompanyLook = {
  preset: LookPreset
  primary?: string
  accent?: string
  card?: string
  /** "Category colors with symbols" (owner-only, Settings → Look). Stored only when a company turned it on; `softColorsOn` is the one reader. */
  softColors?: boolean
}

/** Category colors with symbols are drawn: the company switched them on and its look draws tints (Plain draws none). */
export function softColorsOn(look: CompanyLook): boolean {
  return look.softColors === true && look.preset !== 'plain'
}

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
  /** Card side borders and dividers (a soft tan). */
  edge: string
  accent: string
  accentLight: string
  primary: string
  /** End of the main-color panel gradient (step bar). */
  primaryTo: string
  onPrimary: string
  /** Gold-style active states (current step, accent buttons): the accent as a fill and the text that reads on it. */
  accentFill: string
  /** The bright middle and end of the gold button gradient (selected chips, current step). */
  accentFillMid: string
  accentFillTo: string
  onAccent: string
  /** Section headings and the card's top edge: the main color, dark enough to read on the page and the card. */
  heading: string
  dialFrom: string
  dialMid: string
  dialTo: string
  needle: string
  trackFrom: string
  trackTo: string
  /** Whole gradients for boxes and buttons across the CRM (gold 115deg, navy 120deg). `none` in Plain: nothing draws. Text on gold is `onAccent`. */
  goldGradient: string
  panelGradient: string
  /** The page header band's warm gold-cream fill (inside the gold perimeter); navy heading text reads on every stop. `none` in Plain. */
  headerGradient: string
  /** Sidebar / phone bar: the current page's text (gold when it reads on both panel stops, else the panel text) and the muted link text. */
  navActive: string
  navMuted: string
  /** Sidebar / top bar surfaces (one deeper, calmer base so the seam disappears): sidebar vertical gradient, top bar solid, inactive link text. `none` / Plain values draw nothing. */
  sideGradient: string
  topBar: string
  navText: string
  /** Faint lighter hover fill on the sidebar and top bar. */
  navHover: string
  /** Top bar text and icons. */
  topText: string
  /** The current page's left bar and fill in the sidebar. */
  navBar: string
  navActiveBg: string
  /** How much of the accent washes the open phone tab. */
  navTabTint: string
  /** Card outline (the border-box layer), its width and top width. */
  frame: string
  frameW: string
  frameTop: string
  headerFrame: string
  /** The company font (headings and body) and the soft tints behind the page. */
  font: string
  pageGlow: string
  /** 'light' = the sidebar is a light surface (the menu then uses the light-background logo). */
  navSurface: string
  /** The accent as text / icon and as a wash, and their dark-mode twins (lib/theme-tokens.ts). */
  accentInk: string
  accentSoft: string
  accentInkDark: string
  accentSoftDark: string
}

const VAR_NAMES: Record<keyof ThemeVars, string> = {
  page: '--theme-page',
  cardTop: '--theme-card-top',
  card: '--theme-card',
  cardDeep: '--theme-card-deep',
  edge: '--theme-edge',
  accent: '--theme-accent',
  accentLight: '--theme-accent-light',
  primary: '--theme-primary',
  primaryTo: '--theme-primary-to',
  onPrimary: '--theme-on-primary',
  heading: '--theme-heading',
  accentFill: '--theme-accent-fill',
  accentFillMid: '--theme-accent-fill-mid',
  accentFillTo: '--theme-accent-fill-to',
  onAccent: '--theme-on-accent',
  dialFrom: '--theme-dial-from',
  dialMid: '--theme-dial-mid',
  dialTo: '--theme-dial-to',
  needle: '--theme-needle',
  trackFrom: '--theme-track-from',
  trackTo: '--theme-track-to',
  goldGradient: '--theme-gold-gradient',
  panelGradient: '--theme-panel-gradient',
  headerGradient: '--theme-header-gradient',
  navActive: '--theme-nav-active',
  navMuted: '--theme-nav-muted',
  sideGradient: '--theme-side-gradient',
  topBar: '--theme-top-bar',
  navText: '--theme-nav-text',
  navHover: '--theme-nav-hover',
  topText: '--theme-top-text',
  navBar: '--theme-nav-bar',
  navActiveBg: '--theme-nav-active-bg',
  navTabTint: '--theme-nav-tab-tint',
  frame: '--theme-frame',
  frameW: '--theme-frame-w',
  frameTop: '--theme-frame-top',
  headerFrame: '--theme-header-frame',
  font: '--theme-font',
  pageGlow: '--theme-page-glow',
  navSurface: '--theme-nav-surface',
  accentInk: '--theme-accent-ink',
  accentSoft: '--theme-accent-soft',
  accentInkDark: '--theme-accent-ink-dark',
  accentSoftDark: '--theme-accent-soft-dark',
}

/**
 * What a variable reads when none is set (Plain, or a page outside the signed-in app): today's plain colors. The dial's
 * "good" color in Plain is a vivid green (#16A34A → #22C55E) on a gray-200 track.
 */
export const PLAIN_VARS: Readonly<ThemeVars> = Object.freeze({
  page: '#f9fafb',
  cardTop: '#ffffff',
  card: '#ffffff',
  cardDeep: '#f6f5f2',
  edge: '#e3e1db',
  accent: '#e3e1db',
  accentLight: '#f6f5f2',
  primary: '#6a6119',
  primaryTo: '#6a6119',
  onPrimary: '#ffffff',
  heading: '#111827',
  accentFill: '#6a6119',
  accentFillMid: '#6a6119',
  accentFillTo: '#6a6119',
  onAccent: '#ffffff',
  dialFrom: '#16a34a',
  dialMid: '#16a34a',
  dialTo: '#22c55e',
  needle: '#2c2c2a',
  trackFrom: '#e5e7eb',
  trackTo: '#e5e7eb',
  goldGradient: 'none',
  panelGradient: 'none',
  headerGradient: 'none',
  navActive: '#ffffff',
  navMuted: '#d1d5db',
  sideGradient: 'none',
  topBar: '#1f2937',
  navText: '#ffffff',
  navHover: '#374151',
  topText: '#ffffff',
  navBar: '#6a6119',
  navActiveBg: 'rgba(255, 255, 255, 0.16)',
  navTabTint: '28%',
  frame: 'none',
  frameW: '1px',
  frameTop: '1px',
  headerFrame: 'none',
  font: 'inherit',
  pageGlow: 'none',
  navSurface: 'dark',
  accentInk: '#6a6119',
  accentSoft: '#eae9df',
  accentInkDark: '#e5bb78',
  accentSoftDark: '#31332c',
})

/**
 * Ready-made looks. `precision` = Precision Maintenance's own calculator, its live "Luxury Cream" palette (owner direction
 * 2026-12-19: color structure, not a flat cream wash): navy panels, gold buttons, cream cards with tan edges and a gold top edge.
 */
type PresetColors = { page: string; card: string; accent: string; primary: string; /** Exact values a preset sets; each still passes `guardVars`. */ vars?: Partial<ThemeVars>; /** Exact header stops [from, mid, to]; kept only if the heading reads on all three. */ header?: [string, string, string]; /** Values set after the gradients are built (a preset with its own shapes). */ final?: Partial<ThemeVars>; /** Light palette variables (lib/theme-tokens.ts `--p-*`): ink, lines, status pill tints. */ palette?: Record<string, string>; /** Deeper sidebar/top-bar surfaces [sidebar top, sidebar bottom, top bar] and the soft inactive link text; kept only if every text color reads at 4.5:1 on all three. */ side?: { from: string; to: string; bar: string; text: string } }
/**
 * "Pearl & sage" = Evan's light scheme as his demo renders it (owner 2026-12-23: "clone that"): later stylesheet wins, so
 * experience.css over style.css. His muted (#65716b), gold (#996428) and green (#287a55) fall under 4.5:1 on the soft
 * panel and the page glow; each is the nearest shade that passes. Dark twin: DARK_SOFT in lib/theme-tokens.ts.
 */
export const PEARL_SAGE = { page: '#edf1ef', card: '#f9fbfa', panel2: '#e6eeea', line: '#e1e7e4', ink: '#242c27', muted: '#59635e', gold: '#855723', green: '#246d4c', blue: '#35658a', red: '#9a403c' } as const

/** His faint pill tints (12-27 alpha of each hue, flattened on the card): [50, 100]. */
export const PEARL_TINTS = { green: ['#f0f7f4', '#ecf5f0'], blue: ['#f0f6f8', '#eaf2f7'], red: ['#f8f5f3', '#f8f2f0'], amber: ['#f8f7f0', '#f7f4eb'], brand: ['#f8f7f0', '#f7f4eb'] } as const

/** One value on several light variables. */
function paint(role: 't' | 'b' | 'l', family: string, shades: string[], color: string): Record<string, string> {
  const channels = rgb(color).join(' ')
  return Object.fromEntries(shades.map((shade) => [tokenName({ role, family, shade }), channels]))
}

const PEARL_PALETTE: Record<string, string> = {
  ...paint('t', 'ink', ['DEFAULT'], PEARL_SAGE.ink),
  ...paint('t', 'ink', ['muted'], PEARL_SAGE.muted),
  ...paint('t', 'gray', ['500', '600'], PEARL_SAGE.muted),
  ...paint('t', 'gray', ['700'], '#3a433e'),
  ...paint('t', 'gray', ['800', '900'], PEARL_SAGE.ink),
  ...paint('t', 'green', ['500', '600', '700', '800'], PEARL_SAGE.green),
  ...paint('t', 'blue', ['500', '600', '700', '800'], PEARL_SAGE.blue),
  ...paint('t', 'red', ['500', '600', '700', '800'], PEARL_SAGE.red),
  ...paint('t', 'danger', ['DEFAULT'], PEARL_SAGE.red),
  ...paint('t', 'amber', ['700', '800'], PEARL_SAGE.gold),
  ...paint('t', 'brand', ['500', '600', '700', '800'], PEARL_SAGE.gold),
  // Tab underline, field focus ring, panel links: the deep gold (3:1 or better), not the pale accent.
  '--theme-accent-ink': PEARL_SAGE.gold,
  ...paint('b', 'white', ['DEFAULT'], PEARL_SAGE.card),
  ...paint('b', 'surface', ['DEFAULT'], PEARL_SAGE.card),
  ...paint('b', 'surface', ['subtle'], PEARL_SAGE.page),
  ...paint('b', 'surface', ['line'], PEARL_SAGE.line),
  ...paint('b', 'gray', ['50'], PEARL_SAGE.page),
  ...paint('b', 'gray', ['100'], PEARL_SAGE.panel2),
  ...paint('l', 'surface', ['line'], PEARL_SAGE.line),
  ...paint('l', 'gray', ['100', '200'], PEARL_SAGE.line),
  ...Object.entries(PEARL_TINTS).reduce((all, [hue, [t50, t100]]) => ({ ...all, ...paint('b', hue, ['50'], t50), ...paint('b', hue, ['100'], t100) }), {}),
}

const PRESET_COLORS: Record<'precision' | 'arx_charcoal' | 'cream_gold' | 'navy_gold' | 'pearl_sage', PresetColors> = {
  pearl_sage: {
    page: PEARL_SAGE.page,
    card: PEARL_SAGE.card,
    accent: '#ddb876',
    primary: PEARL_SAGE.card,
    palette: PEARL_PALETTE,
    vars: {
      cardTop: PEARL_SAGE.card,
      cardDeep: '#f3f6f4',
      edge: PEARL_SAGE.line,
      heading: PEARL_SAGE.ink,
      primary: PEARL_SAGE.card,
      primaryTo: '#f3f6f4',
      onPrimary: PEARL_SAGE.ink,
      accentFill: '#d4ad6d',
      accentFillMid: '#f1d5a1',
      accentFillTo: '#d4ad6d',
      onAccent: '#19231d',
      needle: PEARL_SAGE.ink,
      dialFrom: '#996428',
      dialMid: '#c08f3e',
      dialTo: '#d4ad6d',
      trackFrom: PEARL_SAGE.line,
      trackTo: PEARL_SAGE.line,
    },
    final: {
      goldGradient: 'linear-gradient(125deg, #f1d5a1, #d4ad6d)',
      headerGradient: 'linear-gradient(105deg, #e5ece4 0%, #f5f3ed 100%)',
      sideGradient: 'linear-gradient(155deg, #ffffff, #edf1ef)',
      topBar: PEARL_SAGE.page,
      topText: PEARL_SAGE.ink,
      navText: PEARL_SAGE.ink,
      navMuted: PEARL_SAGE.ink,
      navHover: PEARL_SAGE.panel2,
      navActive: PEARL_SAGE.gold,
      navBar: '#996428',
      navActiveBg: 'linear-gradient(95deg, rgba(214,171,90,0.17), rgba(214,171,90,0.024))',
      frame: `linear-gradient(${PEARL_SAGE.line}, ${PEARL_SAGE.line})`,
      frameW: '1px',
      frameTop: '1px',
      headerFrame: 'linear-gradient(#f2efe4, #f2efe4)',
      // The device's Inter when it has one, else its system font: no font download, so no build or page depends on another host.
      font: 'Inter, ui-sans-serif, system-ui, sans-serif',
      pageGlow: 'radial-gradient(ellipse 60% 65% at 28% 0, rgba(69,105,92,0.14), transparent 64%), radial-gradient(ellipse 48% 47% at 98% 8%, rgba(173,138,65,0.19), transparent 65%)',
      navSurface: 'light',
      accentInk: PEARL_SAGE.gold,
    },
  },
  // Evan's live calculator, "Luxury Cream" palette (computed styles, 2026-12-19).
  precision: {
    page: '#f5efdf',
    card: '#fffdf7',
    accent: '#bb8e41',
    primary: '#203954',
    header: ['#fbf1d8', '#f6e3b4', '#fff6df'],
    side: { from: '#16273d', to: '#0e1c2f', bar: '#132438', text: '#efe6d2' },
    vars: {
      cardTop: '#fffdf7',
      cardDeep: '#f6ebd2',
      edge: '#dac9a5',
      heading: '#142945',
      primaryTo: '#11253f',
      onPrimary: '#fffaf0',
      accentFill: '#d6a346',
      accentFillMid: '#ffe3a0',
      accentFillTo: '#d5a047',
      onAccent: '#12233b',
      needle: '#142945',
      dialFrom: '#b8860b',
      dialMid: '#cfa333',
      dialTo: '#e6c25a',
    },
  },
  // Charcoal & Gold skin (built from a client brand: charcoal + muted gold), same intensity as Luxury Cream. Offered, never applied automatically.
  arx_charcoal: {
    page: '#f4f2ec',
    card: '#fffdf8',
    accent: '#8f8458',
    primary: '#4a4a4a',
    header: ['#f1ecd9', '#e6dfc0', '#faf6e8'],
    side: { from: '#2e2e2e', to: '#1f1f1f', bar: '#292929', text: '#efe6d2' },
    vars: {
      cardTop: '#f9f5e8',
      cardDeep: '#e6dec2',
      edge: '#c9bf98',
      heading: '#2b2b2b',
      primaryTo: '#2b2b2b',
      onPrimary: '#fffaf0',
      accentFill: '#a99d6c',
      accentFillMid: '#ddd5ad',
      accentFillTo: '#b3a878',
      onAccent: '#222222',
      needle: '#2b2b2b',
      dialFrom: '#8a7a2e',
      dialMid: '#a8964a',
      dialTo: '#c9b45e',
    },
  },
  cream_gold: { page: '#F6F1E7', card: '#F7F3E8', accent: '#C4A35A', primary: '#152238' },
  navy_gold: { page: '#EEF1F6', card: '#F5F7FB', accent: '#C4A35A', primary: '#152238' },
}

/** Starting colors for "Your colors" before the owner picks any. */
export const CUSTOM_DEFAULTS = { primary: '#152238', accent: '#C4A35A', card: '#F7F3E8' } as const

/** The colors a look draws with, after the readability guard. null = Plain (no variables). */
export function lookColors(look: CompanyLook): PresetColors | null {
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
  const computed: ThemeVars = {
    page,
    cardTop: mix(card, WHITE, 0.6),
    card,
    // The bottom of the margin bar's gradient: text sits on it, so it is held to the same rule.
    cardDeep: readableSurface(mix(card, c.accent, 0.25)),
    edge: mix(card, c.accent, 0.45),
    accent: c.accent.toLowerCase(),
    accentLight: mix(c.accent, WHITE, 0.35),
    primary: chip.fill,
    primaryTo: chip.fill,
    onPrimary: chip.text,
    heading: readableInk(c.primary, [card, page]),
    accentFill: accentChip.fill,
    accentFillMid: accentChip.fill,
    accentFillTo: accentChip.fill,
    onAccent: accentChip.text,
    // The dial's "at goal" arc: a rich version of the accent (deeper start, brighter end), on a soft cream track.
    dialFrom: mix(c.accent, '#000000', 0.12),
    dialMid: c.accent.toLowerCase(),
    dialTo: mix(c.accent, WHITE, 0.22),
    needle: mix(c.primary, '#000000', 0.1),
    trackFrom: mix(card, c.accent, 0.22),
    trackTo: mix(card, c.accent, 0.22),
    goldGradient: 'none',
    panelGradient: 'none',
    headerGradient: 'none',
    navActive: '#ffffff',
    navMuted: '#d1d5db',
    sideGradient: 'none',
    topBar: chip.fill,
    navText: chip.text,
    navHover: chip.fill,
    topText: chip.text,
    navBar: accentChip.fill,
    navActiveBg: 'none',
    navTabTint: '28%',
    frame: 'none',
    frameW: '2px',
    frameTop: '3px',
    headerFrame: 'none',
    font: 'inherit',
    pageGlow: 'none',
    navSurface: 'dark',
    accentInk: INK,
    accentSoft: card,
    accentInkDark: WHITE,
    accentSoftDark: DARK_PANEL,
  }
  const built = withGradients(guardVars(computed, c.vars ?? {}), c.header, c.side)
  const v = { ...built, ...c.final }
  // A preset may name its own accent text (Pearl & Sage's gold); it is for text and icons, never a fill.
  return { ...v, ...accentText(v), ...(c.final?.accentInk ? { accentInk: c.final.accentInk } : {}) }
}

/** Dark-mode surfaces the accent text sits on (lib/theme-tokens.ts DARK panel / inset / line). */
const DARK_PANEL = '#151d20'
const DARK_SURFACES = [DARK_PANEL, '#1b2528', '#263132']
const DARK_MUTED = '#a4b4b2'

/** The accent as text for any company color: darkened (light mode) or lightened (dark mode) until it reads at 4.5:1. */
function accentText(v: ThemeVars): Pick<ThemeVars, 'accentInk' | 'accentSoft' | 'accentInkDark' | 'accentSoftDark'> {
  const accentSoft = mix(v.card, v.accent, 0.14)
  const accentInk = readableInk(v.accent, [v.card, v.page, accentSoft], MIN_CHIP_CONTRAST)
  let dark = v.accent
  const reads = (c: string) => [...DARK_SURFACES, mix(DARK_PANEL, c, 0.14)].every((s) => contrast(c, s) >= MIN_CHIP_CONTRAST)
  for (let i = 0; i < 40 && !reads(dark); i++) dark = mix(dark, WHITE, 0.06)
  return { accentSoft, accentInk, accentInkDark: dark, accentSoftDark: mix(DARK_PANEL, dark, 0.14) }
}

/** The gradients are built LAST from the guarded stops, so they always carry the contrast-checked colors (text on gold = `onAccent`). */
function withGradients(v: ThemeVars, header?: [string, string, string], side?: { from: string; to: string; bar: string; text: string }): ThemeVars {
  // Derived from the card and the gold stops; a preset's own stops win only when the heading reads on every one.
  const derived: [string, string, string] = [mix(v.card, v.accentFill, 0.22), mix(v.card, v.accentFillMid, 0.5), mix(v.card, v.accentFillMid, 0.2)]
  const stops = header && header.every((c) => contrast(v.heading, c) >= MIN_TEXT_CONTRAST) ? header : derived
  const safe = stops.every((c) => contrast(v.heading, c) >= MIN_TEXT_CONTRAST) ? stops : ([v.card, v.card, v.card] as [string, string, string])
  const onPanel = (c: string) => contrast(c, v.primary) >= MIN_CHIP_CONTRAST && contrast(c, v.primaryTo) >= MIN_CHIP_CONTRAST
  const navActive = onPanel(v.accentFillMid) ? v.accentFillMid : v.onPrimary
  const mutedTry = mix(v.onPrimary, v.primary, 0.2)
  const navMuted = onPanel(mutedTry) ? mutedTry : v.onPrimary
  // Sidebar / top bar: the preset's deeper surfaces when every nav text color (soft text, full cream, gold active) reads on all three; else the panel colors.
  const sideOk = !!side && [side.from, side.to, side.bar].every((s) => [side.text, v.onPrimary, v.accentFillMid].every((t) => contrast(t, s) >= MIN_CHIP_CONTRAST))
  const sf = sideOk ? side!.from.toLowerCase() : v.primary
  const st = sideOk ? side!.to.toLowerCase() : v.primaryTo
  const bar = sideOk ? side!.bar.toLowerCase() : v.primary
  const navText = sideOk ? side!.text.toLowerCase() : v.onPrimary
  // The open tab on a phone is washed with the accent: less of it (or none) where the menu's words would drop under 4.5:1.
  const tint = [28, 18, 10].find((p) => [sf, st].every((s) => contrast(navText, mix(s, v.accent, p / 100)) >= MIN_CHIP_CONTRAST)) ?? 0
  return {
    ...v,
    navTabTint: `${tint}%`,
    navActive: sideOk ? v.accentFillMid : navActive,
    navMuted: sideOk ? navText : navMuted,
    sideGradient: `linear-gradient(180deg, ${sf}, ${st})`,
    topBar: bar,
    navText,
    navHover: sideOk ? mix(sf, v.onPrimary, 0.1) : mix(v.primary, v.onPrimary, 0.14),
    goldGradient: `linear-gradient(115deg, ${v.accentFill} 0%, ${v.accentFillMid} 48%, ${v.accentFillTo} 100%)`,
    topText: v.onPrimary,
    navBar: v.accentFillMid,
    navActiveBg: `color-mix(in srgb, ${sideOk ? v.accentFillMid : navActive} 16%, transparent)`,
    frame: `linear-gradient(115deg, ${v.accentFill} 0%, ${v.accentFillMid} 48%, ${v.accentFillTo} 100%)`,
    headerFrame: `linear-gradient(115deg, ${v.accentFill} 0%, ${v.accentFillMid} 48%, ${v.accentFillTo} 100%)`,
    panelGradient: `linear-gradient(120deg, ${v.primary}, ${v.primaryTo})`,
    headerGradient: `linear-gradient(115deg, ${safe[0]} 0%, ${safe[1]} 45%, ${safe[2]} 100%)`,
  }
}

/**
 * A preset's exact values, kept only where they pass the readability rule; anything that fails keeps the computed (guarded)
 * value. Surfaces: ink 7:1. Headings: 7:1 on page and card. Panel text: 4.5:1 on every stop of the panel gradient. Gold
 * button text: 4.5:1 on every stop of the gold gradient.
 */
function guardVars(base: ThemeVars, wanted: Partial<ThemeVars>): ThemeVars {
  const v: ThemeVars = { ...base, ...Object.fromEntries(Object.entries(wanted).map(([k, c]) => [k, String(c).toLowerCase()])) }
  for (const k of ['page', 'card', 'cardTop', 'cardDeep'] as const) if (contrast(INK, v[k]) < MIN_TEXT_CONTRAST) v[k] = base[k]
  if (contrast(v.heading, v.page) < MIN_TEXT_CONTRAST || contrast(v.heading, v.card) < MIN_TEXT_CONTRAST) v.heading = readableInk(v.heading, [v.page, v.card])
  if ([v.primary, v.primaryTo].some((f) => contrast(v.onPrimary, f) < MIN_CHIP_CONTRAST)) {
    v.primary = base.primary
    v.primaryTo = base.primaryTo
    v.onPrimary = base.onPrimary
  }
  if ([v.accentFill, v.accentFillMid, v.accentFillTo].some((f) => contrast(v.onAccent, f) < MIN_CHIP_CONTRAST)) {
    v.accentFill = base.accentFill
    v.accentFillMid = base.accentFillMid
    v.accentFillTo = base.accentFillTo
    v.onAccent = base.onAccent
  }
  return v
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Box tints (2026-12-29, Nathan: "very very light colors in the background of the boxes", all over the CRM)
// ONE table, ONE rule set (`tintRules`, loaded by tailwind.config.ts): shared boxes and hand-made white cards pick it up by
// themselves. Plain sets no tint variables, so nothing draws; customer, crew and print pages are never tinted.
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * [start, end, border], light and dark, 135deg. `light` / `dark` = the very faint tints every company has (the owner picked that
 * strength, 2026-12-29). `soft` = the category colors a company may switch on (2026-12-31, `softColorsOn`): a stronger color for a
 * small box, `big` (about half) for a card with a list or a chart. A name with no `light` exists only when switched on.
 */
export const TINTS = {
  // mint when switched on: paid or done.
  sage: {
    light: ['#fbfdf9', '#edf5eb', '#dce8d8'], dark: ['#1d2622', '#243129', '#2c3a33'],
    soft: { light: ['#f6fcf8', '#d9f5e4', '#c1e1ce'], big: ['#f9fdfb', '#e8f9ef', '#cbe6d7'], dark: ['#1c2a23', '#213d2e', '#305541'], bigDark: ['#1c2825', '#1f332a', '#2b473a'] },
  },
  // sky: booked and today.
  blue: {
    light: ['#fafcfe', '#eaf2f8', '#d8e5ed'], dark: ['#1d262e', '#22313d', '#2b3945'],
    soft: { light: ['#f5faff', '#d9ebff', '#c1d6ed'], big: ['#fafcff', '#e8f3ff', '#ccdef0'], dark: ['#1c2733', '#21364d', '#2f4a66'], bigDark: ['#1c262f', '#1f2e3d', '#2c3f52'] },
  },
  // pink: late or stuck.
  rose: {
    light: ['#fffbfc', '#f9ebed', '#eedadd'], dark: ['#272227', '#30262b', '#382d33'],
    soft: { light: ['#fff7f8', '#fbdde2', '#ebc7cd'], big: ['#fffafb', '#fdebee', '#eecfd4'], dark: ['#2e2328', '#42272f', '#5e3841'], bigDark: ['#2a2328', '#38272d', '#4b323a'] },
  },
  // butter: needs a date or waiting on someone.
  gold: {
    light: ['#fefdf9', '#f7f0e0', '#e8dfc9'], dark: ['#272722', '#302e24', '#39372a'],
    soft: { light: ['#fffcf0', '#fff4c4', '#ede0a8'], big: ['#fffef8', '#fff8dc', '#ede3bc'], dark: ['#2a281e', '#3b3620', '#564e2c'], bigDark: ['#262620', '#312e22', '#46412c'] },
  },
  // turquoise: work in progress.
  eucalyptus: {
    light: ['#fafdfc', '#e9f3ef', '#d7e6df'], dark: ['#1d2828', '#23332f', '#2c3c38'],
    soft: { light: ['#f4fcfc', '#d3f3f2', '#badfde'], big: ['#f9fdfd', '#e4f7f6', '#c6e3e2'], dark: ['#1b2a2a', '#1d3d3c', '#2c5654'], bigDark: ['#1b2829', '#1c3333', '#29474a'] },
  },
  // No meaning: the same either way.
  stone: { light: ['#fcfcfa', '#f2f0eb', '#e5e1d9'], dark: ['#242625', '#2b2c2a', '#313331'] },
  // Switched on only. Money owed, and contract / billed / profit totals.
  apricot: {
    soft: { light: ['#fff9f2', '#ffe9ca', '#edd3b0'], big: ['#fffcf8', '#fff2e1', '#eddcc4'], dark: ['#2c251e', '#43311f', '#5f452b'], bigDark: ['#282420', '#362b21', '#4a3a2b'] },
  },
  lavender: {
    soft: { light: ['#f9f7ff', '#e9deff', '#d3c7ed'], big: ['#fcfbff', '#f1eaff', '#dbd2ee'], dark: ['#27253a', '#352f52', '#4b4373'], bigDark: ['#25252f', '#2d2a41', '#3e3a57'] },
  },
} as const
export type TintName = keyof typeof TINTS
type Stops = readonly [string, string, string]
type TintRow = { light?: Stops; dark?: Stops; soft?: { light: Stops; big: Stops; dark: Stops; bigDark: Stops } }
const tintRows = () => Object.entries(TINTS) as Array<[TintName, TintRow]>
/** Where a box has no meaning of its own, neighbors take these in turn. Never rose or green: those two mean something. */
export const TINT_ORDER: readonly TintName[] = ['blue', 'stone']

/** What a box is about: its color, and (switched on) the symbol before its name (components/ui/box-symbol.tsx). */
export type Meaning = 'booked' | 'today' | 'progress' | 'done' | 'waiting' | 'owed' | 'contract' | 'sales' | 'profit' | 'late' | 'other'
/** `classic` = the faint tints every company has; `soft` = the category colors. */
export const MEANING_TINT: Record<Meaning, { classic: TintName | null; soft: TintName }> = {
  booked: { classic: 'blue', soft: 'blue' },
  today: { classic: 'blue', soft: 'blue' },
  progress: { classic: 'eucalyptus', soft: 'eucalyptus' },
  done: { classic: 'sage', soft: 'sage' },
  waiting: { classic: 'gold', soft: 'gold' },
  owed: { classic: 'gold', soft: 'apricot' },
  contract: { classic: null, soft: 'lavender' },
  sales: { classic: 'blue', soft: 'lavender' },
  profit: { classic: 'stone', soft: 'lavender' },
  late: { classic: 'rose', soft: 'rose' },
  // Named, but says nothing about money or a stage ("Jobs", "New this week"): the faint tint it always had, plain when switched on.
  other: { classic: 'blue', soft: 'stone' },
}

/** Words only the category colors read (walked against the app's real labels, 2026-12-31); the faint tints read them as before. */
function softMeaning(label: string): Meaning | null {
  // Hours someone was paid for are not money in.
  if (/\bpaid (hours|time)\b/i.test(label)) return 'other'
  if (/\bowes\b/i.test(label)) return 'owed'
  // Owed or late outranks "done" and "drafts": the ordinary rules decide those.
  if (/\b(unpaid|overdue|late|stuck|past due)\b/i.test(label)) return null
  if (/\b(needs (scheduling|booking|feedback|a look|a date)|no crew|unassigned|not (yet )?(contacted|scheduled|signed|in payroll)|drafts?|awaiting|due soon)\b/i.test(label)) return 'waiting'
  if (/\bneeds attention\b/i.test(label)) return 'late'
  if (/\boutstanding\b/i.test(label)) return 'owed'
  // A comparison ("Won vs lost") is neither.
  if (!/\bvs\b/i.test(label) && /\b(won|accepted|approved(?!, not)|completed?|finished|signed)\b/i.test(label) && !/\b(not|profit|margin)\b/i.test(label)) return 'done'
  return null
}

/** A box's meaning, read from its name. null = none. Whole words only. `soft` = category colors are on. */
export function meaningFor(label: string, soft = false): Meaning | null {
  const own = soft ? softMeaning(label) : null
  if (own) return own
  // A total that only PARTLY may be late ("Unpaid and overdue") is money waiting: the late part is marked inside (LateWords).
  if (/\bunpaid\b/i.test(label)) return 'owed'
  if (/\b(overdue|late|stuck|needs you|missed|skipped|failed|at risk|past due)\b/i.test(label)) return 'late'
  if (/\b(not (yet )?(billed|paid|collected)|unbilled|balance|owed?|to bill|to schedule|to collect|waiting|pending|not contacted|on hold(?! or)|not assigned|no date)\b/i.test(label)) {
    return /\b(balance|owed?|to collect|not (yet )?(paid|collected))\b/i.test(label) ? 'owed' : 'waiting'
  }
  if (/\b(in progress|production progress)\b/i.test(label)) return 'progress'
  // Not money received and not a finished thing: never green.
  if (/\b(profit|margin)\b/i.test(label)) return 'profit'
  if (/\b(collected|paid|done)\b/i.test(label)) return 'done'
  if (/\b(sold|sales|revenue|billed)\b/i.test(label)) return 'sales'
  if (/\btoday\b/i.test(label)) return 'today'
  if (/\b(schedul\w*|booked|visits?|appointments?|installations?)\b/i.test(label)) return 'booked'
  if (/\b(jobs?|projects?|crews?|week(ly)?|active)\b/i.test(label)) return 'other'
  if (/\bcontract\b/i.test(label)) return 'contract'
  return null
}

/** A color's steady meaning, read from a box's name. null = none (the box takes its turn in `TINT_ORDER`). */
export function tintFor(label: string, soft = false): TintName | null {
  const meaning = meaningFor(label, soft)
  return meaning ? MEANING_TINT[meaning][soft ? 'soft' : 'classic'] : null
}

/**
 * A box's meaning from its name, its tone and its number together. A warning tone beats the name; a negative profit is wrong.
 * null = none, or a number that could not be read.
 */
export function boxMeaning(label: string, value?: unknown, tone?: 'neutral' | 'good' | 'warn' | 'bad', soft = false): Meaning | null {
  if (value === null) return null
  const named = meaningFor(label, soft)
  const unpaid = /\bunpaid\b/i.test(label)
  if (/\b(profit|margin)\b/i.test(label) && /^\s*[-−(]/.test(String(value))) return 'late'
  if (!unpaid && tone === 'bad') return 'late'
  if (!unpaid && tone === 'warn') return named === 'owed' ? 'owed' : 'waiting'
  return (named === 'other' && soft && tone === 'good' ? 'done' : named) ?? (tone === 'good' ? 'done' : null)
}

/** A box's color: a number that could not be read is stone; nothing late or wrong (zero) is never pink. */
export function boxTint(label: string, value?: unknown, tone?: 'neutral' | 'good' | 'warn' | 'bad', soft = false): TintName | null {
  if (value === null) return 'stone'
  const meaning = boxMeaning(label, value, tone, soft)
  let tint = meaning ? MEANING_TINT[meaning][soft ? 'soft' : 'classic'] : null
  // The faint tints have no contract color: a good number there is still green.
  if (!tint && tone === 'good') tint = 'sage'
  return tint === 'rose' && /^\$?0(\.0+)?%?$/.test(String(value)) ? 'stone' : tint
}

/** Accent and red as text where a look names none (Plain's own, and the two dark reds in lib/theme-tokens.ts). */
const ACCENT_TEXT = { light: '#6a6119', dark: '#e5bb78' }
const RED_TEXT = '#b42318'
const DARK_RED_TEXT = ['#fca5a5', '#f09e9a']

/**
 * `--tint-<name>-a|b|line` and their `-dark` twins. Every surface is held to 4.5:1 against the look's small gray, accent and red
 * text. `soft` (category colors on) draws those colors instead, adds `--tint-<name>-big-*`, and is passed the dark ink as `muted`
 * (small gray words are drawn in ink there, see `tintRules`).
 */
export function tintVars(muted: string, accent = ACCENT_TEXT, red = RED_TEXT, soft = false): Record<string, string> {
  const lightText = [muted, accent.light, red]
  const darkText = [DARK_MUTED, accent.dark, ...DARK_RED_TEXT]
  const reads = (inks: string[], surface: string) => inks.every((ink) => contrast(ink, surface) >= MIN_CHIP_CONTRAST)
  const out: Record<string, string> = {}
  const add = (key: string, light: Stops, dark: Stops) => {
    ;(['a', 'b', 'line'] as const).forEach((part, i) => {
      let l: string = light[i]
      let d: string = dark[i]
      if (part !== 'line') {
        for (let n = 0; n < 40 && !reads(lightText, l); n++) l = mix(l, WHITE, 0.1)
        for (let n = 0; n < 40 && !reads(darkText, d); n++) d = mix(d, DARK_PANEL, 0.1)
      }
      out[`--tint-${key}-${part}`] = l
      out[`--tint-${key}-${part}-dark`] = d
    })
  }
  for (const [name, row] of tintRows()) {
    if (soft && row.soft) {
      add(name, row.soft.light, row.soft.dark)
      add(`${name}-big`, row.soft.big, row.soft.bigDark)
    } else if (row.light && row.dark) add(name, row.light, row.dark)
  }
  return out
}

/**
 * The CSS. A box with `data-tint="<name>"` takes that tint; `data-tint="none"` stays the card color. A box nobody named (the shared
 * Card, or a hand-made white card, matched by its shape) takes its turn in `TINT_ORDER`, unless it is a reading surface: a table, a
 * form, a list of seven or more, one of seven or more boxes side by side, a menu, a dialog, or a box inside another tinted box.
 */
export function tintRules(): Record<string, unknown> {
  const root = ':root[data-look="themed"]:not(:has([data-light-only], .crew-skin))'
  const shape = ':is(div, section, article, details):is(.bg-white, .bg-surface):is(.rounded-xl, .rounded-2xl, .rounded-ui, .rounded-card).border:is(.border-gray-100, .border-surface-line)'
  const skip = [
    '[data-tint]', '[data-tint] *', 'details', '[role="tablist"]', '[data-look="plain"] *', '.look-plain:not(.home-card)', '.home-band', '.look-stat-accent', '.keep-light', '.keep-light *',
    // A white box inside a box that takes a color stays white.
    `:is(.look-card, .look-stat, .home-card, ${shape}) *`,
    '.animate-pulse', '.border-dashed', '.fixed', '.sticky', '.absolute', '.shadow-lg', '[role="menu"]', '[role="listbox"]', '[role="dialog"]',
    '[role="dialog"] *', '.side-panel *', 'ul *', 'ol *', 'table *', 'form *', '[class*="bg-red-"]', '[class*="bg-amber-"]', '[class*="bg-green-"]', '[class*="bg-blue-"]',
  ].join(', ')
  const reading = 'table, input:not([type="checkbox"], [type="radio"]), textarea, select, [role="table"], canvas, li:nth-of-type(7)'
  const auto = `${root} :is(.look-card, .look-stat, .home-card, ${shape}):not(${skip}):not(:has(${reading})):not(:nth-child(n+7)):not(:has(~ :nth-child(7)))`
  const use = (name: TintName) => ({ '--tint-a': `var(--tint-${name}-a)`, '--tint-b': `var(--tint-${name}-b)`, '--tint-line': `var(--tint-${name}-line)` })
  const names = Object.keys(TINTS) as TintName[]
  const rules: Record<string, Record<string, string>> = {}
  TINT_ORDER.forEach((name, i) => { rules[i === 0 ? auto : `${auto}:nth-child(${TINT_ORDER.length}n+${i + 1})`] = use(name) })
  for (const name of names) rules[`${root} [data-tint="${name}"]`] = use(name)
  // Category colors on (<html data-box-colors="soft">): a big box takes the half-strength color, a box with no meaning of its
  // own stays neutral (sky means booked there), and small gray words inside a colored box are drawn in the app's dark text.
  const soft = `${root}[data-box-colors="soft"]`
  for (const name of names) rules[`${root} [data-tint="${name}"][data-tint-big]`] = { '--tint-a': `var(--tint-${name}-big-a, var(--tint-${name}-a))`, '--tint-b': `var(--tint-${name}-big-b, var(--tint-${name}-b))`, '--tint-line': `var(--tint-${name}-big-line, var(--tint-${name}-line))` }
  TINT_ORDER.forEach((_, i) => { rules[`${i === 0 ? auto : `${auto}:nth-child(${TINT_ORDER.length}n+${i + 1})`}`.replace(root, soft)] = use('stone') })
  rules[`${soft} [data-tint]:not([data-tint="none"]) :is(.text-ink-muted, .text-gray-500, .text-gray-600, .text-gray-700)`] = { color: 'rgb(var(--p-t-ink, 44 44 42)) !important' }
  // Border without !important: a selected tile's accent edge (!border-accent) still wins.
  rules[`${root} [data-tint]:not([data-tint="none"]), ${auto}`] = { background: 'linear-gradient(135deg, var(--tint-a), var(--tint-b)) !important', 'border-color': 'var(--tint-line)' }
  const dark: Record<string, string> = {}
  for (const name of Object.keys(TINTS)) for (const part of ['a', 'b', 'line', 'big-a', 'big-b', 'big-line']) dark[`--tint-${name}-${part}`] = `var(--tint-${name}-${part}-dark) !important`
  rules[':root[data-theme="dark"][data-look="themed"]'] = dark
  // A `.keep-light` box stays light inside a dark page (lib/theme-tokens.ts), tints included.
  const light: Record<string, string> = {}
  const softLight: Record<string, string> = {}
  for (const [name, row] of tintRows()) {
    (['a', 'b', 'line'] as const).forEach((part, i) => {
      if (row.light) light[`--tint-${name}-${part}`] = `${row.light[i]} !important`
      if (row.soft) {
        softLight[`--tint-${name}-${part}`] = `${row.soft.light[i]} !important`
        softLight[`--tint-${name}-big-${part}`] = `${row.soft.big[i]} !important`
      }
    })
  }
  rules[':root[data-theme="dark"][data-look="themed"] .keep-light'] = light
  rules[':root[data-theme="dark"][data-look="themed"][data-box-colors="soft"] .keep-light'] = softLight
  return { '@media screen': rules }
}

/** Sisu with no company colors chosen: a neutral dark and a soft gold. */
export const SISU_DEFAULT_COLORS = { dark: '#23292c', accent: '#e6c877' } as const

/**
 * The two colors Sisu boards use: a dark for panels (white text on it) and an accent (text and ring accents on that dark).
 * Taken from the company's look; a pick that is too light (or too dim as an accent) is adjusted until it reads. Plain and the
 * default look (nothing chosen) get the neutral pair.
 */
export function sisuColors(look: CompanyLook): { dark: string; accent: string } {
  const chosen = look.preset === 'plain' || look.preset === DEFAULT_LOOK_PRESET ? null : themeVars(look)
  if (!chosen) return { ...SISU_DEFAULT_COLORS }
  let dark = chosen.primary
  for (let i = 0; i < 40 && contrast(WHITE, dark) < MIN_TEXT_CONTRAST; i++) dark = mix(dark, '#000000', 0.08)
  let accent = chosen.accent
  for (let i = 0; i < 40 && contrast(accent, dark) < MIN_CHIP_CONTRAST; i++) accent = mix(accent, WHITE, 0.08)
  return { dark, accent }
}

/** Sisu's two colors as CSS variables. Set by the Sisu layouts only, so no other screen's style changes. */
export function sisuStyle(look: CompanyLook): Record<string, string> {
  const { dark, accent } = sisuColors(look)
  return { '--theme-sisu-dark': dark, '--theme-sisu-accent': accent }
}

/** The style to put on <html> (or a preview box): CSS variable → color. Empty for Plain. */
export function lookStyle(look: CompanyLook): Record<string, string> {
  const v = themeVars(look)
  if (!v) return {}
  // Small gray text on a tint: Pearl & Sage's own muted, else Tailwind's gray-500, the palest the app writes with.
  const muted = look.preset === 'pearl_sage' ? PEARL_SAGE.muted : '#6b7280'
  const soft = softColorsOn(look)
  return { ...Object.fromEntries((Object.keys(VAR_NAMES) as Array<keyof ThemeVars>).map((k) => [VAR_NAMES[k], v[k]])), ...tintVars(soft ? INK : muted, { light: v.accentInk, dark: v.accentInkDark }, look.preset === 'pearl_sage' ? PEARL_SAGE.red : RED_TEXT, soft), ...lookColors(look)?.palette }
}

/** The hex colors the iPhone app draws with (GET /api/mobile/capabilities `look`). Straight from themeVars (the one mapping); gradients are built in the app from these stops. */
export const MOBILE_LOOK_KEYS = ['page', 'cardTop', 'card', 'cardDeep', 'edge', 'primary', 'primaryTo', 'onPrimary', 'heading', 'accentFill', 'accentFillMid', 'accentFillTo', 'onAccent'] as const
export type MobileLook = { preset: LookPreset; colors: Record<(typeof MOBILE_LOOK_KEYS)[number], string> | null }

/** Plain (or anything unreadable) = colors null: the app keeps its own look exactly. */
export function mobileLook(settings: unknown): MobileLook {
  const look = readCompanyLook(settings)
  const v = themeVars(look)
  if (!v) return { preset: 'plain', colors: null }
  return { preset: look.preset, colors: Object.fromEntries(MOBILE_LOOK_KEYS.map((k) => [k, v[k]])) as MobileLook['colors'] }
}

/** Every variable at its Plain value: a preview of Plain inside a themed page sets these so it does not inherit the page's look. */
export function plainLookStyle(): Record<string, string> {
  // Palette variables go back to their fallbacks too (a Plain preview inside a page whose look sets them).
  const palette = Object.fromEntries(Object.keys(PEARL_PALETTE).map((k) => [k, 'initial']))
  const tints = Object.fromEntries(Object.keys(tintVars(INK)).map((k) => [k, 'initial']))
  return { ...palette, ...tints, ...Object.fromEntries((Object.keys(VAR_NAMES) as Array<keyof ThemeVars>).map((k) => [VAR_NAMES[k], PLAIN_VARS[k]])) }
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
    edge: themeVar('edge'),
    'on-accent': themeVar('onAccent'),
  },
  backgroundImage: {
    'theme-card': `linear-gradient(180deg, ${themeVar('cardTop')}, ${themeVar('card')})`,
    'theme-bar': `linear-gradient(180deg, ${themeVar('cardTop')} 0%, ${themeVar('card')} 62%, ${themeVar('cardDeep')} 100%)`,
    /** Navy panel (step bar): 120deg, main color → its darker end. */
    'theme-panel': `linear-gradient(120deg, ${themeVar('primary')}, ${themeVar('primaryTo')})`,
    /** Gold button / selected chip / current step: 115deg, gold → bright gold → gold. */
    'theme-gold': `linear-gradient(115deg, ${themeVar('accentFill')} 0%, ${themeVar('accentFillMid')} 48%, ${themeVar('accentFillTo')} 100%)`,
  },
} as const

/** The class sets a themed screen uses (plain screens keep their own classes). */
export const LOOK_CLASS = {
  page: 'bg-theme-page',
  /** Cream card with a gold edge and a thicker gold top edge (the colored dimension). */
  card: 'border-theme-edge border-t-4 border-t-theme-accent bg-theme-card',
  /** A section heading in the main color (dark on light). */
  heading: 'text-theme-heading',
  /** The builder's step bar: a main-color (navy) header with a gold edge; its text is `on-primary` (checked at 4.5:1). */
  stickyBar: 'border-b-2 border-theme-accent bg-theme-primary bg-theme-panel text-theme-on-primary',
  onBar: 'text-theme-on-primary',
  activeStep: 'bg-theme-accent-fill bg-theme-gold text-theme-on-accent',
  /** A selected chip / gold button. */
  goldButton: 'border-theme-accent bg-theme-accent-fill bg-theme-gold text-theme-on-accent',
  bottomBar: 'border-theme-accent bg-theme-bar',
} as const

/** The themed class set, or `plain` when the company is on Plain. */
export function toneClass(tone: UiTone, key: keyof typeof LOOK_CLASS, plain: string): string {
  return tone === 'themed' ? LOOK_CLASS[key] : plain
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Customer pages (quote, signing, change order, portal, pay): never the staff look. Near-black ink, or the one button color the
// company picks at orgs.settings.look.customerButton. The pay page alone takes the invoice's color (paperColorOf), like the email's Pay button.
// ---------------------------------------------------------------------------------------------------------------------------------

/** Buttons and accents on customer pages when the company picked nothing: goes with any logo. */
export const CUSTOMER_INK = '#211f1d'
export const CUSTOMER_BUTTON_KEY = 'customerButton'

/** A button paler than this against the white page cannot be seen as a button. Gold passes; white, cream and pale yellow do not. */
const MIN_BUTTON_ON_PAGE = 1.5

/** The button fill and the words on it: white or ink, whichever reads at 4.5:1. Neither, too pale, a bad value or none = ink. */
export function customerButton(color: unknown): { fill: string; text: string } {
  if (isHexColor(color)) {
    const fill = color.toLowerCase()
    if (contrast(fill, WHITE) >= MIN_BUTTON_ON_PAGE) for (const text of [WHITE, CUSTOMER_INK]) if (contrast(text, fill) >= MIN_CHIP_CONTRAST) return { fill, text }
  }
  return { fill: CUSTOMER_INK, text: WHITE }
}

/** The company's stored customer button color, or ''. */
export function readCustomerButton(settings: unknown): string {
  const look = (settings as Record<string, unknown> | null | undefined)?.[LOOK_SETTINGS_KEY]
  const v = (look as Record<string, unknown> | null | undefined)?.[CUSTOMER_BUTTON_KEY]
  return isHexColor(v) ? v.toLowerCase() : ''
}

/** The ONE style every customer page puts on its root. */
export function customerPageVars(color?: string | null): Record<string, string> {
  const b = customerButton(color)
  return { '--cust-btn': b.fill, '--cust-btn-text': b.text, '--theme-accent-ink': CUSTOMER_INK }
}

/**
 * The color a quote starts in (staff preview and quote page): the company's customer button color, as its customer pages show it;
 * none picked = the look's main color, or its accent when the main color is too pale to see (Pearl & Sage); a plain or unread look = ink.
 */
export function quoteColor(settings: unknown): string {
  const picked = readCustomerButton(settings)
  if (picked) return customerButton(picked).fill
  const vars = themeVars(readCompanyLook(settings))
  return [vars?.primary, vars?.accentFill].map((c) => c?.toLowerCase()).find((c) => c && customerButton(c).fill === c) ?? CUSTOMER_INK
}

/**
 * The color on the company's invoices (paper and email): the one it chose (its customer button color, or a look), as a quote starts in.
 * Its pay page uses this too, so the email's Pay button and the page it opens match. Nothing chosen = near-black, never the default look's gold.
 */
export function paperColorOf(settings: unknown): string {
  const look = (settings as Record<string, unknown> | null | undefined)?.[LOOK_SETTINGS_KEY] as Record<string, unknown> | null | undefined
  return readCustomerButton(settings) || typeof look?.preset === 'string' ? quoteColor(settings) : CUSTOMER_INK
}

/** The quote's header: its own stored color exactly as it is (none = the company's), and words that read on it at 4.5:1. */
export function quoteHeaderStyle(stored: unknown, companyColor?: string | null): { backgroundColor: string; color: string } {
  const backgroundColor = isHexColor(stored) ? stored : isHexColor(companyColor) ? companyColor : CUSTOMER_INK
  return { backgroundColor, color: [WHITE, CUSTOMER_INK].find((t) => contrast(t, backgroundColor) >= MIN_CHIP_CONTRAST) ?? '#000000' }
}

/** A save from the customer color card: `{ color }` ('' = back to ink) → the key to merge at ['look'], or why not. */
export function parseCustomerButtonPatch(body: unknown): { set: Record<string, string> } | { error: string } {
  const color = (body as { color?: unknown } | null)?.color
  if (color === '') return { set: { [CUSTOMER_BUTTON_KEY]: '' } }
  if (!isHexColor(color)) return { error: 'The color must be like #1a2b3c' }
  return { set: { [CUSTOMER_BUTTON_KEY]: color.toLowerCase() } }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Stored setting
// ---------------------------------------------------------------------------------------------------------------------------------

/** What a company that has chosen no look gets (2026-12-26). */
export const DEFAULT_LOOK_PRESET: LookPreset = 'pearl_sage'

/**
 * A known stored preset wins (a stored `plain` stays Plain). A settings object with no `look`, `look: null`, or a `look`
 * holding only the customer button color has chosen nothing = DEFAULT_LOOK_PRESET. No settings object (signed out, failed
 * read) and unknown or broken values read as Plain. A row read with NULL settings is passed through `settingsOfRow`.
 */
export function readCompanyLook(settings: unknown): CompanyLook {
  const read = !!settings && typeof settings === 'object' && !Array.isArray(settings)
  const raw = read ? (settings as Record<string, unknown>)[LOOK_SETTINGS_KEY] : undefined
  const isLook = !!raw && typeof raw === 'object' && !Array.isArray(raw)
  const l = isLook ? (raw as Record<string, unknown>) : {}
  const unchosen = read && (raw == null || (isLook && !('preset' in l)))
  const preset = unchosen ? DEFAULT_LOOK_PRESET : (LOOK_PRESETS as readonly string[]).includes(String(l.preset)) ? (l.preset as LookPreset) : 'plain'
  const out: CompanyLook = { preset }
  for (const k of ['primary', 'accent', 'card'] as const) if (isHexColor(l[k])) out[k] = (l[k] as string).toLowerCase()
  if (l.softColors === true) out.softColors = true
  return out
}

/** An `orgs` row's settings for the look readers: a row that was read with NULL settings has chosen nothing ({}); no row = null. */
export function settingsOfRow(row: unknown): unknown {
  return row ? ((row as { settings?: unknown }).settings ?? {}) : null
}

export function uiToneOf(settings: unknown): UiTone {
  return readCompanyLook(settings).preset === 'plain' ? 'plain' : 'themed'
}

/** A save from the Look card: `{ preset, primary?, accent?, card?, softColors? }` → the keys to merge at ['look'], or why not. */
export function parseLookPatch(body: unknown): { set: Record<string, string | boolean> } | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  if (!(LOOK_PRESETS as readonly string[]).includes(String(b.preset))) return { error: 'Pick a look' }
  const set: Record<string, string | boolean> = { preset: b.preset as string }
  for (const k of ['primary', 'accent', 'card'] as const) {
    if (b[k] === undefined) continue
    if (!isHexColor(b[k])) return { error: `${k} must be a color like #1a2b3c` }
    set[k] = (b[k] as string).toLowerCase()
  }
  if (b.softColors !== undefined) {
    if (typeof b.softColors !== 'boolean') return { error: 'softColors must be on or off' }
    set.softColors = b.softColors
  }
  return { set }
}
