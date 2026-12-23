'use client'

import * as React from 'react'
import { Search } from 'lucide-react'

import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/** Search box + filter controls, on the page with no box. Wraps on a phone; the search box always takes a full row there. */
export function FilterBar({ search, onSearch, searchPlaceholder = 'Search', searchId, children, className, searchClassName }: { search: string; onSearch: (v: string) => void; searchPlaceholder?: string; searchId?: string; children?: React.ReactNode; className?: string; searchClassName?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)} role="search">
      <div className={cn('w-full sm:max-w-xs', searchClassName)}>
        <Input id={searchId} name={searchId} type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} icon={<Search className="h-[18px] w-[18px]" strokeWidth={1.75} />} />
      </div>
      {children}
    </div>
  )
}

/** A quick on/off filter. On = a soft accent wash, never a solid fill (solid means "press me to do something"). */
export function Chip({ on, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { on: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={cn(
        'min-h-tap rounded-ui border px-4 text-ui-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        on ? 'border-accent bg-accent-soft font-semibold text-accent' : 'border-[var(--ui-line-strong,#cfccc4)] bg-surface font-medium text-ink hover:bg-inset',
        className
      )}
      {...props}
    />
  )
}
