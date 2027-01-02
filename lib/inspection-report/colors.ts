/**
 * The colors of what leaves the building for a report (PDF, share page, email): the original company's charcoal and gold, else the
 * company's own color (the one on its invoices). Never one company's colors on another's report.
 */
import { contrast, mix, paperColorOf } from '@/lib/company-look'

export interface ReportColors {
  /** Cover and header bands. */
  dark: string
  /** The panel on the cover. */
  box: string
  /** Rules, bars and small words ON the dark band. */
  accent: string
  /** Big words on the dark band. */
  cream: string
  /** Pale fill behind a boxed note on a white page. */
  fill: string
  /** Small headings on a white or pale page. */
  accentInk: string
  /** The share page and email: the main button and its words. */
  button: string
  buttonInk: string
  /** The share page: what surrounds the card, and the small words on it and on the header. */
  frame: string
  onFrame: string
}

export const ORIGINAL_COLORS: ReportColors = { dark: '#2B2A28', box: '#34332F', accent: '#B0904E', cream: '#F4ECDC', fill: '#F1E9D7', accentInk: '#B0904E', button: '#B0904E', buttonInk: '#2B2A28', frame: '#1f1e1c', onFrame: '#cfc6b3' }

export function reportColors(settings: unknown, original: boolean | undefined): ReportColors {
  if (original) return ORIGINAL_COLORS
  let dark = paperColorOf(settings)
  for (let i = 0; i < 20 && contrast(dark, '#ffffff') < 7; i++) dark = mix(dark, '#000000', 0.12)
  const box = mix(dark, '#ffffff', 0.1)
  let accent = mix(dark, '#ffffff', 0.72)
  // lightened until it reads on the band and on the cover panel
  for (let lift = 0.76; lift <= 1 && contrast(accent, box) < 4.5; lift += 0.04) accent = mix(dark, '#ffffff', lift)
  return { dark, box, accent, cream: '#ffffff', fill: mix(dark, '#ffffff', 0.93), accentInk: dark, button: dark, buttonInk: '#ffffff', frame: mix(dark, '#000000', 0.35), onFrame: '#ffffff' }
}
