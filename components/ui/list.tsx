import * as React from 'react'
import { ChevronRight } from 'lucide-react'

import { cn } from '@/lib/cn'

/** A list is ONE card of divided rows, never a stack of boxes. Put `ListRow`s inside. */
export function ListCard({ className, ...props }: React.HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn('look-card divide-y divide-surface-line rounded-card border border-surface-line bg-surface text-ink shadow-card', className)} {...props} />
}

/**
 * One row: [leading]  title ........ value  [actions]  >
 *                     second lines
 * Phone: the value and the actions drop under the text so a long name keeps the full width; the chevron is hidden. Make the whole row open the record from the
 * caller (`onClick` on the row plus a real link in `title`); `chevron` shows that it does.
 */
export function ListRow({ leading, title, value, actions, chevron, children, className, ...props }: Omit<React.LiHTMLAttributes<HTMLLIElement>, 'title' | 'value'> & {
  leading?: React.ReactNode
  title: React.ReactNode
  value?: React.ReactNode
  actions?: React.ReactNode
  chevron?: boolean
  [data: `data-${string}`]: string | undefined
}) {
  return (
    <li className={cn('flex min-h-16 items-start gap-3 px-4 py-2.5 first:rounded-t-card last:rounded-b-card hover:bg-inset sm:items-center sm:px-5 sm:py-3', props.onClick && 'cursor-pointer', className)} {...props}>
      {leading ? <div className="shrink-0">{leading}</div> : null}
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-x-4">
        <div className="min-w-0 break-words text-ui-base font-semibold text-ink sm:col-start-1">{title}</div>
        <div className="text-ui-base font-medium tabular-nums text-ink empty:hidden sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:text-right sm:empty:block">{value}</div>
        {children ? <div className="flex min-w-0 flex-col gap-0.5 text-ui-sm text-ink sm:col-start-1">{children}</div> : null}
        {actions ? <div className="flex flex-wrap items-center gap-2 pt-1 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:flex-nowrap sm:justify-end sm:pt-0">{actions}</div> : null}
      </div>
      {chevron ? <ChevronRight aria-hidden="true" className="hidden h-5 w-5 shrink-0 self-center text-ink-muted sm:block" strokeWidth={1.75} /> : null}
    </li>
  )
}
