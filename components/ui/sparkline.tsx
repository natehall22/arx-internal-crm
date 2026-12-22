/** A small line of a running total (decoration beside the number that says it; hidden from screen readers). */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null
  const max = Math.max(...values)
  const min = Math.min(...values, 0)
  const y = (v: number) => 22 - ((v - min) / (max - min || 1)) * 20
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i * 100) / (values.length - 1)).toFixed(1)} ${y(v).toFixed(1)}`).join('')
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true" data-testid="sparkline" className="mt-1 h-6 w-full text-brand-700">
      <path d={`${d}L100 24L0 24Z`} fill="currentColor" fillOpacity={0.1} />
      <path d={d} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
