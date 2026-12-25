/**
 * "Second look" at a roof's squares and measuring notes (2026-12-24): advisory words only. Nothing here changes a measurement, a quote or
 * what is saved, and nothing blocks. The thresholds were replayed on the first company's saved roofs and quotes before building
 * (few cases: treat them as a starting point, not a measured accuracy).
 */
import { isCapLine, isPerSquareUnit } from '@/lib/proposal-line-squares'

/**
 * Quote: ask when more than this % over the measured squares is being sold. 30, not 25: at 25 the saved quotes gave two
 * known false alarms (28%, 29%, both measured right) and no extra real case.
 */
export const SOLD_OVER_MEASURED_PCT = 30

/** Sold at more than this many times the measurement is a typing slip (square feet in a squares box), not a missed section. */
const JUNK_SOLD_TIMES = 20

type QuoteLine = Parameters<typeof isCapLine>[0] & { is_adder?: boolean | null }

/**
 * How much more is sold than was measured, when that is worth asking about; null otherwise. "Sold" is the larger of the
 * waste % picked and the biggest by-the-square line (a quantity typed over counts). Cap lines and add-ons do not.
 */
export function soldOverMeasured(input: { measuredSquares: number | null | undefined; wastePercent: number; lines: QuoteLine[] }): { measured: number; sold: number; percent: number } | null {
  const measured = Number(input.measuredSquares)
  if (!Number.isFinite(measured) || measured <= 0) return null
  const biggestLine = input.lines
    .filter((l) => !l.is_adder && isPerSquareUnit(l.unit) && !isCapLine(l))
    .reduce((max, l) => Math.max(max, Number(l.quantity) || 0), 0)
  const waste = Number.isFinite(input.wastePercent) ? input.wastePercent : 0
  const sold = Math.max(measured * (1 + waste / 100), biggestLine)
  if (sold > measured * JUNK_SOLD_TIMES) return null
  const percent = (sold / measured - 1) * 100
  // Rounded to 0.1 so 26 sq on 20 sq is exactly 30, not 30.000000000000004.
  if (Math.round(percent * 10) / 10 <= SOLD_OVER_MEASURED_PCT) return null
  return { measured, sold, percent: Math.round(percent) }
}

/** Stays open beside whatever else is: on a complex roof with no ridge drawn the estimated ridge footage can be far short. */
const ALWAYS_OPEN = /^Complex roof detected: ridge lines are estimated/

/** Which note opens first: earlier rules win, so a real problem is never folded behind a weaker note. */
const NOTE_RANK: RegExp[] = [
  // overlap
  /^Polygon overlap detected/,
  /above Google Solar's reference/,
  // a section drawn twice
  /use the same Google Solar plane/,
  /20%\+ above estimated roof footprint/,
  // squares that may be missing or wrong
  /smaller than Google's footprint/,
  /newer than our 2016/,
  /^Solar bounding-box \/ whole-mask geometry/,
  /dormer sits less than 90%/,
  // could be drawn twice
  /^Sections \d+ and \d+ look (very )?similar/,
]

/** Plainer words on screen only: the saved note is the tool's own. */
export function measureNoteWords(note: string): string {
  const twice = note.match(/^Sections (\d+) and (\d+) look (?:very )?similar/)
  if (twice) return `Sections ${twice[1]} and ${twice[2]} look the same. Did you draw one twice?`
  const slope = note.match(/^(\d+) sections? may need manual downslope/)
  if (slope) return `Check the downslope arrow on ${slope[1]} section${slope[1] === '1' ? '' : 's'}. It should point to the gutter edge.` // roofing-ok: roof measuring tool only
  return note
}

/**
 * What is open and what waits behind "N more": the ridge warning (when there) plus ONE other note, the highest ranked.
 * `shownAbove` is a note already on screen elsewhere (the "newer than the survey" banner). The saved list is untouched.
 */
export function splitMeasureNotes(notes: string[], shownAbove: string | null = null): { open: string[]; rest: string[] } {
  const rank = (note: string) => {
    const at = NOTE_RANK.findIndex((rule) => rule.test(note))
    return at === -1 ? NOTE_RANK.length : at
  }
  const listed = notes.filter((n) => n !== shownAbove)
  const open = listed.filter((n) => ALWAYS_OPEN.test(n))
  const others = listed.filter((n) => !ALWAYS_OPEN.test(n)).sort((a, b) => rank(a) - rank(b))
  return { open: [...open, ...others.slice(0, 1)], rest: others.slice(1) }
}
