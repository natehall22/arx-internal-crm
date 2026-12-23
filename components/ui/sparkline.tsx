/** A small line of real period totals (decoration beside the number that says it; hidden from screen readers). Under three points there is no line. */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 3) return null
  const max = Math.max(...values)
  const min = Math.min(...values, 0)
  const y = (v: number) => 26 - ((v - min) / (max - min || 1)) * 24
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i * 100) / (values.length - 1)).toFixed(1)} ${y(v).toFixed(1)}`).join('')
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true" data-testid="sparkline" className="home-spark mt-2 h-7 w-full">
      <path d={`${d}L100 28L0 28Z`} fill="currentColor" fillOpacity={0.1} />
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
