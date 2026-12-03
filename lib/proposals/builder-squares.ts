/**
 * The squares the proposal builder prices from (client-safe, pure). An EXISTING quote keeps the squares it was saved with
 * (`proposals.measured_squares`): opening and re-saving a quote never changes its numbers because a newer measurement
 * exists on the deal (review 2026-12-02). A new quote (or an old one saved without squares) reads the measurement, then
 * the `squares` the link carried, as before.
 */
export function builderBaseSquares(input: {
  savedMeasuredSquares: unknown
  measurementSquares: unknown
  urlSquares: string | null | undefined
}): number {
  const saved = Number(input.savedMeasuredSquares)
  if (input.savedMeasuredSquares != null && Number.isFinite(saved) && saved > 0) return saved
  const measured = Number(input.measurementSquares)
  if (Number.isFinite(measured) && measured > 0) return measured
  const fromUrl = parseFloat(input.urlSquares || '0')
  return Number.isFinite(fromUrl) ? fromUrl : 0
}

/** The ridge / hip cap line text: THE one wording (the builder's auto line and a re-base both use it). */
export function capLineDescription(capSq: number, lf: number, lfPerBundle: number): string {
  const bundles = lf > 0 ? Math.ceil(lf / lfPerBundle) : 0
  return `${capSq.toFixed(2)} sq cap order (${lf} LF measured · ${bundles} bundles @ ${lfPerBundle} LF)`
}

type CapLine = { id: string; name?: string; is_adder?: boolean; quantity: number; unit_price: number; line_total: number; description?: string }

/**
 * "Use it" on a newer measurement: the quote's ridge / hip cap lines take the new drawing's cap order (quantity, total and
 * text); every other line is left alone (the per-square lines are flagged stale by the builder and fixed by the rep).
 * `cap` = ridgeHipCapOrderSummary of the new drawing (null = it has no ridge / hip lengths: cap lines are left as they are).
 */
export function rebaseCapLines<T extends CapLine>(
  lines: readonly T[],
  input: {
    cap: { ridgeCapSq: number; hipCapSq: number } | null
    ridgesLf: number
    hipsLf: number
    ridgeName: string
    hipName: string
    ridgeLfPerBundle: number
    hipLfPerBundle: number
  }
): T[] {
  const { cap } = input
  if (!cap) return [...lines]
  return lines.map((li) => {
    if (li.is_adder) return li
    const ridge = li.id === 'ridge-cap-auto' || li.name === input.ridgeName
    const hip = li.id === 'hip-cap-auto' || li.name === input.hipName
    if (ridge && cap.ridgeCapSq > 0) {
      return { ...li, quantity: cap.ridgeCapSq, line_total: cap.ridgeCapSq * li.unit_price, description: capLineDescription(cap.ridgeCapSq, input.ridgesLf, input.ridgeLfPerBundle) }
    }
    if (hip && cap.hipCapSq > 0) {
      return { ...li, quantity: cap.hipCapSq, line_total: cap.hipCapSq * li.unit_price, description: capLineDescription(cap.hipCapSq, input.hipsLf, input.hipLfPerBundle) }
    }
    return li
  })
}

export const DEFAULT_NEW_QUOTE_WASTE_PERCENT = 10

export function toHalfPercent(value: number): number {
  return Math.round(value * 2) / 2
}

/**
 * Waste to use when reopening a saved proposal. A saved percent wins; a null
 * (0% is saved as null, or an older quote) is derived from saved sold squares
 * over the measured base when both are > 0, else 0. Never the new-quote default.
 */
export function savedProposalWaste(input: {
  soldWastePercent: unknown
  soldSquares: unknown
  measuredSquares: unknown
}): number {
  const pct = Number(input.soldWastePercent)
  if (input.soldWastePercent != null && Number.isFinite(pct) && pct > 0) return toHalfPercent(pct)
  const sold = Number(input.soldSquares)
  const measured = Number(input.measuredSquares)
  if (input.soldSquares != null && input.measuredSquares != null && sold > 0 && measured > 0 && sold > measured) {
    return toHalfPercent((sold / measured - 1) * 100)
  }
  return 0
}

/**
 * Display-only: what the measurement banner shows as its big squares number.
 * Uses the same base squares + waste percent the waste step and pricing use
 * (no waste rule of its own). Not chosen yet / 0 waste = the measured squares.
 */
export function bannerSquaresDisplay(
  baseSquares: number,
  wastePercent: number,
  wasteKnown = true,
): { value: string; withWaste: boolean; detail: string | null } {
  const base = Number.isFinite(baseSquares) ? baseSquares : 0
  const pct = Number.isFinite(wastePercent) ? wastePercent : 0
  if (base <= 0 || pct <= 0 || !wasteKnown) {
    return { value: base > 0 ? base.toFixed(1) : '', withWaste: false, detail: null }
  }
  const total = base * (1 + pct / 100)
  return {
    value: total.toFixed(1),
    withWaste: true,
    detail: `${base.toFixed(2).endsWith('0') ? base.toFixed(1) : base.toFixed(2)} measured + ${pct}% waste`,
  }
}
