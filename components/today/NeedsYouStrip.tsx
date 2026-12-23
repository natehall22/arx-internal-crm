'use client'

import Link from 'next/link'
import { useState } from 'react'

import { cn } from '@/lib/cn'
import { needsYouTotal, type NeedsYouStripItem } from '@/lib/needs-you-strip'

/**
 * Today's "Needs you" strip: counts that open the list behind them (lib/needs-you-strip.ts; every count is loaded and gated on the
 * server). Phone: one row per count (thumb-sized); wider screens: one row — two counts (three when wide), the rest behind "+N more".
 * Nothing to show = nothing drawn.
 */
export function NeedsYouStrip({ items }: { items: NeedsYouStripItem[] }) {
  const [all, setAll] = useState(false)
  if (items.length === 0) return null
  const total = needsYouTotal(items)
  return (
    <section aria-label="Needs you" className="rounded-ui border border-amber-200 bg-amber-50 px-4 py-3">
      <h2 className="text-ui-lg font-bold text-ink">{total} {total === 1 ? 'thing needs' : 'things need'} you</h2>
      <ul className={cn('mt-2 flex flex-col sm:flex-row sm:gap-2', all && 'sm:flex-wrap')}>
        {items.map((i, n) => {
          const body = (
            <>
              <span className={cn('inline-flex h-7 min-w-[1.75rem] items-center justify-center rounded-full px-2 text-ui-sm font-bold tabular-nums', i.tone === 'bad' ? 'bg-red-700 text-white' : 'bg-amber-800 text-white')}>{i.count}</span>
              <span className={cn('flex-1 font-medium text-ink', !all && 'sm:truncate')}>{i.label}</span>
              {i.href ? <span aria-hidden="true" className="text-ink-muted sm:hidden">›</span> : null}
            </>
          )
          const cls = 'flex min-h-tap items-center gap-3 border-t border-amber-200 py-1 sm:rounded-ui sm:border sm:bg-surface sm:px-3'
          return (
            <li key={i.key} className={cn('sm:min-w-0', !all && n >= 3 && 'sm:hidden', !all && n === 2 && 'sm:hidden lg:list-item')}>
              {i.href ? <Link href={i.href} className={cn(cls, 'hover:underline')}>{body}</Link> : <div className={cls}>{body}</div>}
            </li>
          )
        })}
        {!all && items.length > 2 ? <li className="hidden shrink-0 sm:block lg:hidden"><MorePill count={items.length - 2} onClick={() => setAll(true)} /></li> : null}
        {!all && items.length > 3 ? <li className="hidden shrink-0 lg:block"><MorePill count={items.length - 3} onClick={() => setAll(true)} /></li> : null}
      </ul>
    </section>
  )
}

function MorePill({ count, onClick }: { count: number; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="inline-flex min-h-tap items-center whitespace-nowrap rounded-full border border-amber-200 bg-surface px-3 font-semibold text-ink hover:underline">+{count} more</button>
}
