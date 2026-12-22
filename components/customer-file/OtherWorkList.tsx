/**
 * A closer's view of other reps' work on a customer: it exists, nothing more (no link, amount, status or date). Lines come from
 * `otherWorkLinesOn` (lib/closer-scope.ts). Nothing to show = nothing rendered.
 */
export default function OtherWorkList({ lines }: { lines?: readonly string[] | null }) {
  if (!lines?.length) return null
  return (
    <ul aria-label="Other work" className="flex flex-wrap gap-1" data-testid="other-work">
      {lines.map((line, i) => (
        <li key={i} className="inline-flex min-h-tap items-center rounded-ui border border-surface-line bg-surface-subtle px-3 text-ui-sm text-ink">
          {line}
        </li>
      ))}
    </ul>
  )
}
