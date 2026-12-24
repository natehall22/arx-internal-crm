<<<<<<<< HEAD:components/dashboard/DashboardShortcuts.tsx
import Link from 'next/link'

import { HomeIcon } from '@/components/home/HomeIcon'
import { cn } from '@/lib/cn'
import type { HomeShortcut } from '@/lib/home-shortcuts'

/** The person's daily places (moved from Today, 2026-12-23) as tiles with live counts: 2 across on a phone, 3 from sm up. Each is one tap target. */
export function DashboardShortcuts({ items, className }: { items: HomeShortcut[]; className?: string }) {
  if (items.length === 0) return null
  return (
    <nav aria-label="Shortcuts" className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2', className)}>
      {items.map((s) => (
        <Link key={s.key} href={s.href} data-shortcut={s.key} className="block min-h-tap rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600">
          <div className="look-stat look-plain home-card home-card-link flex h-full flex-col gap-2 p-3 sm:flex-row sm:items-center sm:gap-3">
            <div className="flex items-center justify-between gap-2">
              <HomeIcon name={s.key} />
              {/* ui-ok: a count bubble */ s.count !== null ? <span className="home-count inline-flex h-6 min-w-[1.5rem] items-center justify-center px-2 text-ui-sm font-bold tabular-nums sm:hidden">{s.count}</span> : null}
            </div>
            <div className="min-w-0 flex-1">
              <p className="break-words text-ui-base font-bold text-ink">{s.label}</p>
              <p className="text-ui-sm text-ink">{s.line}</p>
            </div>
            {/* ui-ok: a count bubble */ s.count !== null ? <span aria-hidden="true" className="home-count hidden h-7 min-w-[1.75rem] shrink-0 items-center justify-center px-2 text-ui-sm font-bold tabular-nums sm:inline-flex">{s.count}</span> : null}
          </div>
        </Link>
      ))}
    </nav>
  )
}
========
export { DashboardShortcuts as HomeShortcuts } from '@/components/dashboard/DashboardShortcuts'
>>>>>>>> origin/main:components/home/HomeShortcuts.tsx
