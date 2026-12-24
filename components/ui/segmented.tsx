'use client'

import { cn } from '@/lib/cn'

/** One set of data seen another way (Week / Month / Year, Dollars / Sales). Two to five items; the one picked sits on a raised card. Not a button: solid color means "press me". */
export function Segmented<T extends string>({ label, value, items, onChange, className }: { label: string; value: T; items: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn('inline-flex max-w-full gap-1 rounded-ui bg-inset p-1', className)}>
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          aria-pressed={i.value === value}
          onClick={() => onChange(i.value)}
          className={cn('min-h-tap min-w-0 flex-1 whitespace-nowrap rounded-ui px-3 text-ui-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-4', i.value === value ? 'border border-surface-line bg-surface font-semibold shadow-card' : 'border border-transparent font-medium')}
        >
          {i.label}
        </button>
      ))}
    </div>
  )
}
