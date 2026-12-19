/**
 * The warm look (cream pages, gold-edged cards, a navy accent): a per-company switch, OFF unless an owner turns it on
 * (Settings → Company & features → Look). Off = the plain white/gray screens every company had before.
 *
 * ONE place for the colors: `WARM` feeds the Tailwind tokens (`warm-*` colors and `bg-warm-*` gradients in tailwind.config.ts)
 * and the dial's SVG paint (components/ui/goal-ring.tsx). Screens use `WARM_CLASS` / `toneClass`, never the hex values.
 *
 * Stored as ONE top-level `orgs.settings` key, written only by PATCH /api/admin/settings `type: 'warm_tone'` (owners) through
 * `mergeOrgSettings`. Client-safe: no server imports. No relative imports either: tailwind.config.ts loads this file.
 */

export const WARM = {
  page: '#F6F1E7',
  paper: '#F7F3E8',
  paperTop: '#FFFDF8',
  paperDeep: '#F3E6C4',
  gold: '#C4A35A',
  goldLight: '#E2BF73',
  navy: '#152238',
} as const

/** Tailwind `backgroundImage` tokens (bg-warm-card, bg-warm-bar, bg-warm-stripe). */
export const WARM_GRADIENTS = {
  'warm-card': `linear-gradient(180deg, ${WARM.paperTop}, ${WARM.paper})`,
  'warm-bar': `linear-gradient(180deg, ${WARM.paperTop} 0%, ${WARM.paper} 62%, ${WARM.paperDeep} 100%)`,
  'warm-stripe': `linear-gradient(90deg, ${WARM.navy} 0%, ${WARM.gold} 55%, ${WARM.goldLight} 100%)`,
} as const

export type UiTone = 'plain' | 'warm'

/** The class sets a toned screen uses. Plain screens keep their own classes; these are only added when the tone is warm. */
export const WARM_CLASS = {
  /** Page background. */
  page: 'bg-warm-page',
  /** A card or panel: cream gradient, gold edge. */
  card: 'border-warm-gold bg-warm-card',
  /** The sticky builder step bar. */
  stickyBar: 'border-warm-gold bg-warm-page',
  /** The fixed margin bar (bottom of the builder). */
  bottomBar: 'border-warm-gold bg-warm-bar',
} as const

/** `warm` class set when the tone is warm, else `plain`. */
export function toneClass(tone: UiTone, key: keyof typeof WARM_CLASS, plain: string): string {
  return tone === 'warm' ? WARM_CLASS[key] : plain
}

export const WARM_TONE_KEY = 'warm_tone_enabled'

/** OFF unless explicitly `true`. */
export function readWarmTone(settings: unknown): boolean {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {}
  return s[WARM_TONE_KEY] === true
}

export function uiToneOf(settings: unknown): UiTone {
  return readWarmTone(settings) ? 'warm' : 'plain'
}

/** A save from the Settings card: `{ enabled: boolean }` → the key to merge, or why not. */
export function parseWarmTonePatch(body: unknown): { set: Record<string, boolean> } | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as { enabled?: unknown }) : {}
  if (typeof b.enabled !== 'boolean') return { error: 'enabled must be true or false' }
  return { set: { [WARM_TONE_KEY]: b.enabled } }
}
