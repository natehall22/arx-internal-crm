/**
 * The Customer File's Sales section: a part with nothing in it yet is one row (title, "None yet", one button), not an empty card.
 * With `open`, the button unfolds the control (a file picker) under the row; otherwise `action` is the button.
 */
export default function EmptyRow({ id, title, note = 'None yet', action, open, children }: { id?: string; title: string; note?: string; action?: React.ReactNode; open?: string; children?: React.ReactNode }) {
  const head = (
    <span className="min-w-0 flex-1">
      <span className="font-semibold text-ink">{title}</span>
      <span className="ml-2 text-ui-sm text-ink-muted">{note}</span>
    </span>
  )
  const box = 'mb-3 scroll-mt-20 rounded-ui border border-surface-line bg-surface px-3 py-1'
  if (!open) return <div id={id} className={`${box} flex flex-wrap items-center gap-x-3 gap-y-1`}>{head}{action}</div>
  return (
    <details id={id} className={box}>
      <summary className="flex min-h-tap cursor-pointer list-none flex-wrap items-center gap-x-3 [&::-webkit-details-marker]:hidden">
        {head}
        <span className="inline-flex min-h-tap items-center rounded-ui border border-surface-line px-3 text-ui-sm font-semibold text-ink">{open}</span>
      </summary>
      <div className="py-2">{children}</div>
    </details>
  )
}
