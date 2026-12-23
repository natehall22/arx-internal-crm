import * as React from 'react'

import BackLink from '@/components/BackLink'
import { cn } from '@/lib/cn'

/**
 * Title + one line of context on the left, the page's actions on the right (below the title on a phone).
 * `back` = the ONE history-aware back link above the title. `meta` = one line under the subtitle (counts, last contact).
 * `actions` = secondary actions; `more` = the overflow menu (pass the kit's menu); `primary` = THE one solid action
 * (the next step), last in the row. Long titles wrap (customer names), they are never cut off.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  meta,
  more,
  primary,
  eyebrow,
  mark,
  size = 'md',
  className,
}: {
  title: string
  /** A short line above the title (Today: the company's date, "MONDAY, DEC 21"). */
  eyebrow?: string
  /** A small image on the eyebrow's line (Today: the company's logo). */
  mark?: React.ReactNode
  subtitle?: string
  actions?: React.ReactNode
  back?: { href: string; label: string }
  meta?: React.ReactNode
  more?: React.ReactNode
  primary?: React.ReactNode
  /** 'lg' = a big calm title (the Dashboard cockpit); 'md' = every other page. */
  size?: 'md' | 'lg'
  className?: string
}) {
  const hasActions = actions || more || primary
  return (
    <header className={cn('look-header flex flex-col gap-3 pb-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between', className)}>
      <div className="min-w-0 flex-1 sm:min-w-[14rem]">
        {back ? <BackLink href={back.href} label={back.label} /> : null}
        {mark ? (
          <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            {mark}
            {eyebrow ? <p className="text-ui-sm font-bold uppercase tracking-wide text-brand-800">{eyebrow}</p> : null}
          </div>
        ) : eyebrow ? <p className="text-ui-sm font-bold uppercase tracking-wide text-brand-800">{eyebrow}</p> : null}
        {/* eslint-disable-next-line no-restricted-syntax -- the one page title */}
        <h1 className={cn('look-h1 break-words text-ink', size === 'lg' ? 'text-[1.75rem] font-semibold leading-tight tracking-tight sm:text-[2.25rem]' : 'text-ui-xl font-bold')}>{title}</h1>
        {subtitle ? <p className="text-ui-base text-ink-muted">{subtitle}</p> : null}
        {meta ? <div className="text-ui-sm text-ink-muted">{meta}</div> : null}
      </div>
      {hasActions ? (
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {actions}
          {more}
          {primary}
        </div>
      ) : null}
    </header>
  )
}
