import { HUES } from '@/lib/color-code'
import { contrast, CUSTOMER_INK, isHexColor, mix, readableSurface } from '@/lib/company-look'

/** The two things that take the company's color: the thin rules and the soft panel behind the balance. Words are always ink. */
export function paperColors(color: string | null | undefined): { rule: string; panel: string } {
  const c = isHexColor(color) ? color.toLowerCase() : CUSTOMER_INK
  // A near-black color turns to dull gray in the same share that makes gold or green look soft, so it gets less.
  const white = contrast(c, '#ffffff') > 8 ? 0.94 : 0.86
  return { rule: c, panel: c === CUSTOMER_INK ? '#f6f4ee' : readableSurface(mix(c, '#ffffff', white), 11) }
}

const GREEN = HUES.forest.light
/** Paid in full: the app's own green for paid, softer behind the words. */
export const PAID_COLORS = { panel: mix(GREEN.fill, '#ffffff', 0.4), line: GREEN.line, ink: GREEN.ink, solid: GREEN.solid } as const
