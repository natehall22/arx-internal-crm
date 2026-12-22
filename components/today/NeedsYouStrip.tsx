import Link from 'next/link'

import { cn } from '@/lib/cn'
import { needsYouTotal, type NeedsYouStripItem } from '@/lib/needs-you-strip'

/**
 * Today's "Needs you" strip: counts that open the list behind them (lib/needs-you-strip.ts; every count is loaded and gated on the
 * server). Phone: one row per count (thumb-sized); wider screens: the counts sit side by side. Nothing to show = nothing drawn.
 */
export function NeedsYouStrip({ items }: { items: NeedsYouStripItem[] }) {
  if (items.length === 0) return null
  const total = needsYouTotal(items)
  return (
    <section aria-label="Needs you" className="rounded-ui border border-amber-200 bg-amber-50 px-4 py-3">
      <h2 className="text-ui-lg font-bold text-ink">{total} {total === 1 ? 'thing needs' : 'things need'} you</h2>
      <ul className="mt-2 flex flex-col sm:flex-row sm:flex-wrap sm:gap-2">
        {items.map((i) => {
          const body = (
            <>
              <span className={cn('inline-flex h-7 min-w-[1.75rem] items-center justify-center rounded-full px-2 text-ui-sm font-bold tabular-nums', i.tone === 'bad' ? 'bg-red-700 text-white' : 'bg-amber-800 text-white')}>{i.count}</span>
              <span className="flex-1 font-medium text-ink">{i.label}</span>
              {i.href ? <span aria-hidden="true" className="text-ink-muted sm:hidden">›</span> : null}
            </>
          )
          const cls = 'flex min-h-tap items-center gap-3 border-t border-amber-200 py-1 sm:rounded-ui sm:border sm:bg-surface sm:px-3'
          return (
            <li key={i.key}>
              {i.href ? <Link href={i.href} className={cn(cls, 'hover:underline')}>{body}</Link> : <div className={cls}>{body}</div>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
