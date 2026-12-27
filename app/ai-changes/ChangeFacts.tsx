import { TriangleAlert } from 'lucide-react'

/** EVERY line and warning of a change, as text (React escapes it). Never shorten this: it is what the person is approving. */
export function ChangeFacts({ lines, warnings, tight = false }: { lines: Array<{ label: string; value: string }>; warnings: string[]; tight?: boolean }) {
  return (
    <>
      <dl className={tight ? 'flex flex-wrap gap-x-4 gap-y-1' : 'grid grid-cols-1 gap-3 sm:grid-cols-2'}>
        {lines.map((l, i) => (
          <div key={i} className={tight ? 'min-w-0 max-w-full text-ui-sm' : 'min-w-0 rounded-ui bg-surface-subtle px-4 py-3'}>
            <dt className={tight ? 'inline text-ink-muted' : 'text-ui-sm text-ink-muted'}>{l.label}{tight ? ': ' : ''}</dt>
            <dd className={tight ? 'inline whitespace-pre-wrap break-words font-medium text-ink' : 'mt-1 whitespace-pre-wrap break-words text-ui-base font-medium text-ink'}>{l.value}</dd>
          </div>
        ))}
      </dl>
      {warnings.map((w, i) => (
        <p key={i} className={`flex gap-2 text-ink ${tight ? 'mt-2 text-ui-sm' : 'mt-3 text-ui-base'}`}>
          <TriangleAlert aria-hidden strokeWidth={1.75} className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <span className="min-w-0 break-words">{w}</span>
        </p>
      ))}
    </>
  )
}

/** A problem and what to do about it (the spec's Callout, until the kit has one). */
export function Problem({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="flex gap-3 rounded-ui border border-red-300 bg-red-50 p-4 text-ui-base font-medium text-ink">
      <TriangleAlert aria-hidden strokeWidth={1.75} className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
      <p>{children}</p>
    </div>
  )
}
