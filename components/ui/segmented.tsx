'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'

import { cn } from '@/lib/cn'

/** One set of data seen another way (Week / Month / Year, Board / List). Two to five items; the one picked sits on a raised card. Not a button: solid color means "press me". An item with `href` is a view that lives on its own page (Calendar). */
export function Segmented<T extends string>({ label, value, items, onChange, className }: { label: string; value: T; items: ReadonlyArray<{ value: T; label: ReactNode; href?: string }>; onChange: (v: T) => void; className?: string }) {
  const cls = (on: boolean) => cn('inline-flex min-h-tap min-w-0 flex-1 sm:flex-auto items-center justify-center whitespace-nowrap rounded-ui px-3 text-ui-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-4', on ? 'border border-surface-line bg-surface font-semibold shadow-card' : 'border border-transparent font-medium')
  return (
    <div role="group" aria-label={label} className={cn('inline-flex max-w-full gap-1 rounded-ui border border-surface-line bg-inset p-1', className)}>
      {items.map((i) =>
        i.href ? (
          <Link key={i.value} href={i.href} aria-current={i.value === value ? 'page' : undefined} className={cls(i.value === value)}>{i.label}</Link>
        ) : (
          <button key={i.value} type="button" aria-pressed={i.value === value} onClick={() => onChange(i.value)} className={cls(i.value === value)}>{i.label}</button>
        )
      )}
    </div>
  )
}
