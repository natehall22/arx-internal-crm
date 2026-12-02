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
