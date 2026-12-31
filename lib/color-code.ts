/**
 * COLOR CODING: the ONE place a status, a trade, a work category, an alert or a chart series gets its color.
 * Never pick one of those colors anywhere else (docs/rules/ui-and-mobile.md, "Color coding").
 *
 * Three layers:
 *   1. {@link HUES}: a calm palette, each hue with a light AND a dark value for fill / ink (text) / line / solid (dots, stripes,
 *      bars). lib/theme-tokens.ts turns them into the company-look tokens `bg-cc-<hue>`, `text-cc-<hue>`, `border-cc-<hue>`
 *      (and `-solid`), which flip with the person's light / dark theme. Contrast of every pair: lib/__tests__/color-code.test.ts.
 *   2. {@link STATUSES} and {@link ALERTS}: one meaning each, everywhere.
 *   3. {@link categoryColor}: a company's own trades and work categories. Defaults come from the palette by list order; an owner
 *      or admin can pick another (orgs.settings.colorCoding, Settings → Company & features → Colors).
 *
 * Color is never the only signal: a pill keeps its word, a pin or event keeps a label or shape.
 *
 * Pure and client-safe. Relative imports only (tailwind.config.ts loads this through lib/theme-tokens.ts).
 */
import { tokenName } from './token-name'

export type Swatch = { fill: string; ink: string; line: string; solid: string }
export type Part = keyof Swatch

const hue = (name: string, light: [string, string, string, string], dark: [string, string, string, string]) => ({
  name,
  light: { fill: light[0], ink: light[1], line: light[2], solid: light[3] } as Swatch,
  dark: { fill: dark[0], ink: dark[1], line: dark[2], solid: dark[3] } as Swatch,
})

//                        fill       ink        line       solid        fill       ink        line       solid
export const HUES = {
  gold: hue('Gold', ['#f6edd6', '#5c4508', '#ddc78f', '#94721d'], ['#34301f', '#ecd5a6', '#75633e', '#d9b36e']),
  sage: hue('Sage', ['#e9f0e4', '#33492a', '#bfd0b3', '#5f7f55'], ['#252f27', '#cbdcc3', '#536650', '#a3c296']),
  blue: hue('Dusty blue', ['#e6eff7', '#1e4566', '#b5cde3', '#43739c'], ['#222f39', '#c2daee', '#466276', '#89badf']),
  lavender: hue('Lavender', ['#efebf7', '#43336b', '#c9bee4', '#7b68ad'], ['#2a2b3a', '#d5cdee', '#585478', '#b3a3de']),
  clay: hue('Clay', ['#f8e9df', '#6e3318', '#e4bfa7', '#a85e38'], ['#342b24', '#f0c9b0', '#755543', '#e0a079']),
  teal: hue('Teal', ['#e0f1ef', '#0f4742', '#a9d3cd', '#2f7f77'], ['#1e3232', '#b7e3dd', '#3f706c', '#74c8bd']),
  rose: hue('Rose', ['#faeaea', '#73293a', '#e6c0c4', '#a85865'], ['#34292d', '#f2c8ce', '#765860', '#e5a0ab']),
  slate: hue('Slate', ['#e8ebee', '#33414f', '#c2cbd4', '#5b6b7c'], ['#272f35', '#ced9e3', '#55626f', '#a3b4c6']),
  plum: hue('Plum', ['#f6e9f1', '#662650', '#ddbdd0', '#94497a'], ['#322a34', '#ecc3da', '#705468', '#d79bbd']),
  forest: hue('Deep green', ['#d5ebda', '#12432a', '#8cc29d', '#1f6b43'], ['#1d3229', '#b3e2c6', '#3d705a', '#72ba99']),
  amber: hue('Amber', ['#fdf0cf', '#654200', '#ecc865', '#9a6700'], ['#363220', '#f4dca2', '#7a6a3a', '#e6c067']),
  red: hue('Red', ['#fbe5e3', '#86190f', '#efb1ab', '#b42318'], ['#372a2a', '#ffc9c5', '#7e5351', '#f09e9a']),
  gray: hue('Gray', ['#eeede9', '#3a3935', '#d2cfc6', '#6f6c64'], ['#2a302f', '#d8d8d2', '#565c59', '#a9a79e']),
} as const

export type Hue = keyof typeof HUES
export const HUE_KEYS = Object.keys(HUES) as Hue[]

export function isHue(v: unknown): v is Hue {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(HUES, v)
}

/** Class names per hue (literal, so Tailwind sees them). `pill` = dark text on the tint with its edge. */
export const HUE_CLASS: Record<Hue, { pill: string; fill: string; ink: string; line: string; solid: string; stripe: string }> = {
  gold: { pill: 'bg-cc-gold text-cc-gold border-cc-gold', fill: 'bg-cc-gold', ink: 'text-cc-gold', line: 'border-cc-gold', solid: 'bg-cc-gold-solid', stripe: 'border-cc-gold-solid' },
  sage: { pill: 'bg-cc-sage text-cc-sage border-cc-sage', fill: 'bg-cc-sage', ink: 'text-cc-sage', line: 'border-cc-sage', solid: 'bg-cc-sage-solid', stripe: 'border-cc-sage-solid' },
  blue: { pill: 'bg-cc-blue text-cc-blue border-cc-blue', fill: 'bg-cc-blue', ink: 'text-cc-blue', line: 'border-cc-blue', solid: 'bg-cc-blue-solid', stripe: 'border-cc-blue-solid' },
  lavender: { pill: 'bg-cc-lavender text-cc-lavender border-cc-lavender', fill: 'bg-cc-lavender', ink: 'text-cc-lavender', line: 'border-cc-lavender', solid: 'bg-cc-lavender-solid', stripe: 'border-cc-lavender-solid' },
  clay: { pill: 'bg-cc-clay text-cc-clay border-cc-clay', fill: 'bg-cc-clay', ink: 'text-cc-clay', line: 'border-cc-clay', solid: 'bg-cc-clay-solid', stripe: 'border-cc-clay-solid' },
  teal: { pill: 'bg-cc-teal text-cc-teal border-cc-teal', fill: 'bg-cc-teal', ink: 'text-cc-teal', line: 'border-cc-teal', solid: 'bg-cc-teal-solid', stripe: 'border-cc-teal-solid' },
  rose: { pill: 'bg-cc-rose text-cc-rose border-cc-rose', fill: 'bg-cc-rose', ink: 'text-cc-rose', line: 'border-cc-rose', solid: 'bg-cc-rose-solid', stripe: 'border-cc-rose-solid' },
  slate: { pill: 'bg-cc-slate text-cc-slate border-cc-slate', fill: 'bg-cc-slate', ink: 'text-cc-slate', line: 'border-cc-slate', solid: 'bg-cc-slate-solid', stripe: 'border-cc-slate-solid' },
  plum: { pill: 'bg-cc-plum text-cc-plum border-cc-plum', fill: 'bg-cc-plum', ink: 'text-cc-plum', line: 'border-cc-plum', solid: 'bg-cc-plum-solid', stripe: 'border-cc-plum-solid' },
  forest: { pill: 'bg-cc-forest text-cc-forest border-cc-forest', fill: 'bg-cc-forest', ink: 'text-cc-forest', line: 'border-cc-forest', solid: 'bg-cc-forest-solid', stripe: 'border-cc-forest-solid' },
  amber: { pill: 'bg-cc-amber text-cc-amber border-cc-amber cc-warn', fill: 'bg-cc-amber', ink: 'text-cc-amber', line: 'border-cc-amber', solid: 'bg-cc-amber-solid', stripe: 'border-cc-amber-solid' },
  red: { pill: 'bg-cc-red text-cc-red border-cc-red', fill: 'bg-cc-red', ink: 'text-cc-red', line: 'border-cc-red', solid: 'bg-cc-red-solid', stripe: 'border-cc-red-solid' },
  gray: { pill: 'bg-cc-gray text-cc-gray border-cc-gray', fill: 'bg-cc-gray', ink: 'text-cc-gray', line: 'border-cc-gray', solid: 'bg-cc-gray-solid', stripe: 'border-cc-gray-solid' },
}

/* Statuses: one meaning each ------------------------------------------------------------------------------------------------ */

/** `mark` = a shape for pins, events and print, so color is never the only signal. */
export const STATUSES = {
  lead: { label: 'Lead', hue: 'lavender', mark: '○' },
  quote_sent: { label: 'Quote sent', hue: 'plum', mark: '➤' },
  sold: { label: 'Sold', hue: 'gold', mark: '◆' },
  materials: { label: 'Ordering materials', hue: 'slate', mark: '▤' },
  scheduled: { label: 'Scheduled', hue: 'blue', mark: '▣' },
  in_progress: { label: 'In progress', hue: 'teal', mark: '▶' },
  done: { label: 'Done', hue: 'sage', mark: '✓' },
  paid: { label: 'Collected / Paid', hue: 'forest', mark: '$' },
  on_hold: { label: 'On hold', hue: 'clay', mark: '‖' },
  cancelled: { label: 'Cancelled', hue: 'gray', mark: '✕' },
  /** Still time to act: needs a crew, a day or a bill. Red (`attention`) is only for overdue, stuck or a problem. */
  waiting: { label: 'Needs booking', hue: 'amber', mark: '?' },
  attention: { label: 'Needs you', hue: 'red', mark: '!' },
} as const satisfies Record<string, { label: string; hue: Hue; mark: string }>

export type StatusKey = keyof typeof STATUSES
export const STATUS_KEYS = Object.keys(STATUSES) as StatusKey[]

export const statusClass = (key: StatusKey) => HUE_CLASS[STATUSES[key].hue]

/* Alert levels -------------------------------------------------------------------------------------------------------------- */

export const ALERTS = { info: 'blue', success: 'sage', warning: 'amber', problem: 'red' } as const satisfies Record<string, Hue>
export type AlertLevel = keyof typeof ALERTS
export const alertClass = (level: AlertLevel) => HUE_CLASS[ALERTS[level]]

/* Inline styles (charts, SVG, `style={{…}}`) -------------------------------------------------------------------------------- */

const ROLE: Record<Part, { role: 't' | 'b' | 'l'; suffix: string }> = {
  fill: { role: 'b', suffix: '' },
  ink: { role: 't', suffix: '' },
  line: { role: 'l', suffix: '' },
  solid: { role: 'b', suffix: '-solid' },
}

function channels(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`
}

/** The hue's token as a CSS variable reference (channels), with the light value as the fallback. */
function ref(h: Hue, part: Part): string {
  const { role, suffix } = ROLE[part]
  return `var(${tokenName({ role, family: 'cc', shade: `${h}${suffix}` })}, ${channels(HUES[h].light[part])})`
}

/** A CSS color for inline styles; follows the person's light / dark theme. */
export const hueColor = (h: Hue, part: Part = 'solid') => `rgb(${ref(h, part)})`
export const statusColor = (key: StatusKey, part: Part = 'solid') => hueColor(STATUSES[key].hue, part)

/** Plain light hex, only for places CSS variables cannot reach (map marker images, PDFs, email). */
export const statusHex = (key: StatusKey, part: Part = 'solid') => HUES[STATUSES[key].hue].light[part]

/** With category colors on (lib/company-look.ts `softColorsOn`), the To collect stage is orange, as money owed is. */
export const COLLECT_STAGE_SOFT = '#c2742b'
export const COLLECT_STAGE_SOFT_CLASS = 'bg-[#c2742b]'

/* Chart series -------------------------------------------------------------------------------------------------------------- */

export const SERIES_HUES: readonly Hue[] = ['gold', 'blue', 'sage', 'lavender', 'clay', 'teal', 'rose', 'slate']
export const seriesColor = (i: number) => hueColor(SERIES_HUES[i % SERIES_HUES.length])

/** Age of unpaid money, on time → very late. */
export const AGING_COLORS: Record<'current' | 'd1' | 'd31' | 'd61' | 'd90', string> = {
  current: hueColor('sage'),
  d1: hueColor('gold'),
  d31: hueColor('amber'),
  d61: hueColor('clay'),
  d90: hueColor('red'),
}

/* Appointment types on the calendar (the block also carries the time, name and type word) ------------------------------------ */

export const APPOINTMENT_TYPES = {
  inspection: { label: 'Inspection', hue: 'gold' },
  close: { label: 'Close', hue: 'teal' },
  insurance_follow_up: { label: 'Follow-up', hue: 'clay' }, // roofing-ok: an existing appointment type
  insurance_call: { label: 'Insurance call', hue: 'lavender' }, // roofing-ok: an existing appointment type
  adjuster_meeting: { label: 'Adjuster meeting', hue: 'blue' }, // roofing-ok: an existing appointment type
} as const satisfies Record<string, { label: string; hue: Hue }>

/** A calendar block: a finished / cancelled / missed appointment wears its status, else its type. Unknown type = inspection. */
export function appointmentHue(type: string | null | undefined, status: string): Hue {
  if (status === 'cancelled') return STATUSES.cancelled.hue
  if (status === 'completed') return STATUSES.done.hue
  if (status === 'no_show') return STATUSES.attention.hue
  return (APPOINTMENT_TYPES[(type || 'inspection') as keyof typeof APPOINTMENT_TYPES] ?? APPOINTMENT_TYPES.inspection).hue
}

/* A company's own trades and work categories -------------------------------------------------------------------------------- */

export const CATEGORY_HUES: readonly Hue[] = SERIES_HUES
export type CategoryKind = 'trade' | 'category'

/** `orgs.settings.colorCoding`: one flat key per item ("trade:roofing": "sage"), so two saves never overwrite each other. */
export const COLOR_SETTINGS_KEY = 'colorCoding'
const SLUG_RE = /^[a-z][a-z0-9_]{0,39}$/
export type ColorOverrides = Record<CategoryKind, Record<string, Hue>>

export function readColorOverrides(settings: unknown): ColorOverrides {
  const out: ColorOverrides = { trade: {}, category: {} }
  const raw = (settings as Record<string, unknown> | null | undefined)?.[COLOR_SETTINGS_KEY]
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw)) {
    const [kind, slug] = key.split(':')
    if ((kind === 'trade' || kind === 'category') && slug && SLUG_RE.test(slug) && isHue(value)) out[kind][slug] = value
  }
  return out
}

/** A PATCH body `{ kind, slug, hue }` (hue null = back to the default) → the keys to write or remove. */
export function parseColorPatch(data: unknown): { set: Record<string, Hue>; remove: string[] } | { error: string } {
  const d = (data ?? {}) as { kind?: unknown; slug?: unknown; hue?: unknown }
  if (d.kind !== 'trade' && d.kind !== 'category') return { error: 'Pick a trade or a category' }
  if (typeof d.slug !== 'string' || !SLUG_RE.test(d.slug)) return { error: 'Pick a trade or a category' }
  const key = `${d.kind}:${d.slug}`
  if (d.hue === null || d.hue === '') return { set: {}, remove: [key] }
  if (!isHue(d.hue)) return { error: 'Pick a color from the list' }
  return { set: { [key]: d.hue }, remove: [] }
}

/** The palette color a trade / category gets until someone picks one: by its place in the company's list. */
export function defaultCategoryHue(slug: string | null | undefined, list: ReadonlyArray<{ slug: string }> = []): Hue {
  const i = slug ? list.findIndex((x) => x.slug === slug) : -1
  return i < 0 ? 'gray' : CATEGORY_HUES[i % CATEGORY_HUES.length]
}

export function categoryHue(kind: CategoryKind, slug: string | null | undefined, list: ReadonlyArray<{ slug: string }>, overrides?: ColorOverrides): Hue {
  return (slug ? overrides?.[kind][slug] : undefined) ?? defaultCategoryHue(slug, list)
}

const PARTS: readonly Part[] = ['fill', 'ink', 'line', 'solid']
const categoryVar = (kind: CategoryKind, slug: string, part: Part) => `--cc-${kind}-${slug}-${part}`

/**
 * A trade's or category's colors for inline styles. The company's own pick arrives as CSS variables on <html>
 * ({@link categoryColorVars}, set by the root layout), so no screen has to load or pass the setting.
 */
export function categoryColor(kind: CategoryKind, slug: string | null | undefined, list: ReadonlyArray<{ slug: string }> = []): Swatch {
  const fallback = defaultCategoryHue(slug, list)
  const listed = !!slug && SLUG_RE.test(slug) && list.some((x) => x.slug === slug)
  const part = (p: Part) => (listed ? `rgb(var(${categoryVar(kind, slug, p)}, ${ref(fallback, p)}))` : `rgb(${ref('gray', p)})`)
  return { fill: part('fill'), ink: part('ink'), line: part('line'), solid: part('solid') }
}

/** The CSS variables for a company's picked colors. Empty when nothing was picked. */
export function categoryColorVars(settings: unknown): Record<string, string> {
  const picked = readColorOverrides(settings)
  const vars: Record<string, string> = {}
  for (const kind of ['trade', 'category'] as const) {
    for (const [slug, h] of Object.entries(picked[kind])) for (const p of PARTS) vars[categoryVar(kind, slug, p)] = ref(h, p)
  }
  return vars
}
