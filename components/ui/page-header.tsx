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
  inline = false,
  className,
}: {
  title: React.ReactNode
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
  /** The actions are small enough (icon buttons) to stay on the title's row on a phone, with `meta` on a full-width row under it. */
  inline?: boolean
  className?: string
}) {
  const hasActions = actions || more || primary
  // A lone overflow menu stays beside the title on a phone instead of taking a row of its own.
  const onlyMore = inline || (Boolean(more) && !actions && !primary)
  return (
    <header className={cn('look-header flex gap-3 pb-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between', onlyMore ? 'flex-row items-start justify-between' : 'flex-col', inline && 'max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-0', className)}>
      <div className={cn('min-w-0 flex-1 sm:min-w-[14rem]', inline && 'max-sm:contents')}>
        {back ? <BackLink href={back.href} label={back.label} /> : null}
        {mark ? (
          <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            {mark}
            {eyebrow ? <p className="text-ui-sm font-medium text-ink-muted">{eyebrow}</p> : null}
          </div>
        ) : eyebrow ? <p className="text-ui-sm font-medium text-ink-muted">{eyebrow}</p> : null}
        {/* eslint-disable-next-line no-restricted-syntax -- the one page title */}
        <h1 className={cn('look-h1 text-balance break-words text-ui-title text-ink', inline && 'max-sm:self-center')}>{title}</h1>
        {subtitle ? <p className="text-ui-base text-ink-muted">{subtitle}</p> : null}
        {meta ? <div className={cn('text-ui-sm text-ink-muted', inline && 'max-sm:col-span-2 max-sm:row-start-2 max-sm:-mt-1')}>{meta}</div> : null}
      </div>
      {hasActions ? (
        <div className={cn('flex flex-wrap items-center gap-2 sm:justify-end', inline && 'max-sm:col-start-2 max-sm:row-start-1')}>
          {actions}
          {more}
          {primary}
        </div>
      ) : null}
    </header>
  )
}
