import { isPercentageLineItem } from '@/lib/proposal-pricing-visibility'

/**
 * Is there a real price to show on the builder's bar yet? A roofing quote pre-fills lines from the roof measurement before anyone
 * picks a roof type, so those do not count until a type is picked (or the rep is past that step, or is editing a saved quote).
 */
export function hasRealPrice(q: { lines: ReadonlyArray<{ id: string }>; simple: boolean; editing: boolean; step: number }): boolean {
  if (q.lines.length === 0) return false
  return q.simple || q.editing || q.step >= 4 || q.lines.some((l) => l.id.startsWith('roofing-'))
}

/** Is there something to sell on the quote: a line with an amount and a price (a percent of nothing is not one), or a priced recurring service? */
export function hasValidItems(lines: ReadonlyArray<{ quantity: number; unit_price: number; unit: string; price_type?: string | null; auto_kind?: string | null }>, recurring: ReadonlyArray<{ unit_price: number }>): boolean {
  return recurring.some((l) => l.unit_price > 0) || lines.some((l) => !l.auto_kind && !isPercentageLineItem(l) && l.quantity > 0 && l.unit_price > 0)
}

export type StepState = 'current' | 'done' | 'not done'

/** A step is done when the rep has been there and it holds what it needs. Review (6) is never "done": saving leaves the page. */
export function stepState(num: number, q: { step: number; reached: number; customer: boolean; type: boolean; items: boolean }): StepState {
  if (num === q.step) return 'current'
  if (num > q.reached || num === 6) return 'not done'
  const holds = num === 1 ? q.customer : num === 3 ? q.type : num >= 4 ? q.items : true
  return holds ? 'done' : 'not done'
}
