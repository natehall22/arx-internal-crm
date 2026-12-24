/**
 * Is there a real price to show on the builder's bar yet? A roofing quote pre-fills lines from the roof measurement before anyone
 * picks a roof type, so those do not count until a type is picked (or the rep is past that step, or is editing a saved quote).
 */
export function hasRealPrice(q: { lines: ReadonlyArray<{ id: string }>; simple: boolean; editing: boolean; step: number }): boolean {
  if (q.lines.length === 0) return false
  return q.simple || q.editing || q.step >= 4 || q.lines.some((l) => l.id.startsWith('roofing-'))
}
