'use client'

import * as React from 'react'
import { X } from 'lucide-react'

import { ExportMenu, type ExportMenuProps } from '@/components/ui/export-menu'
import { FilterBar, type FilterCollapse } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { cn } from '@/lib/cn'

export type ReportChip = { key: string; text: string; remove: () => void }

/**
 * The top of EVERY report page, in one order: title and one short line, dates, one Filters button (with its count, the chips
 * under it), one Export menu. The page puts its totals, chart and records after it. A page with no filters or nothing to
 * export simply leaves them out.
 */
export function ReportHeader({ title, line, back, aside, tabs, crumbs, dates, wideDates = false, filters, chips = [], chipActions, exports }: {
  title: React.ReactNode
  /** One short line under the title. */
  line?: React.ReactNode
  back?: { href: string; label: string }
  /** The page's own button beside the title (All reports). */
  aside?: React.ReactNode
  tabs?: React.ReactNode
  /** The way down to where you are (builder > development), above the title. */
  crumbs?: { label: string; onClick: () => void }[]
  dates?: React.ReactNode
  /** Two date boxes: they take a phone's whole row, the buttons go under. */
  wideDates?: boolean
  filters?: Omit<FilterCollapse, 'always' | 'inline'> & { children: React.ReactNode }
  chips?: ReportChip[]
  chipActions?: React.ReactNode
  /** The one Export menu; left out on a page with nothing to take away. */
  exports?: ExportMenuProps
}) {
  const toolbar = dates || filters || exports
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {crumbs?.length ? (
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-x-2 text-ui-sm font-semibold text-ink print:hidden">
          {crumbs.map((c) => (
            <React.Fragment key={c.label}>
              <button type="button" onClick={c.onClick} className="min-h-[44px] min-w-0 truncate border-0 bg-transparent p-0 text-left font-semibold text-ink underline">{c.label}</button>
              <span aria-hidden="true">›</span>
            </React.Fragment>
          ))}
        </nav>
      ) : null}
      <div>
        <PageHeader title={title} back={back} inline={!!aside} primary={aside} className="!pb-0" />
        {line ? <div className="text-ui-base text-ink">{line}</div> : null}
      </div>
      {tabs}
      {toolbar ? (
        <div data-report-toolbar className={cn('items-end gap-2 print:hidden sm:flex sm:flex-wrap', wideDates ? 'flex flex-wrap' : 'grid grid-cols-[minmax(0,1fr)_auto_auto]')}>
          <div className={cn('min-w-0', wideDates && 'basis-full sm:basis-auto')}>{dates}</div>
          {filters ? <FilterBar collapse={{ ...filters, always: true }}>{filters.children}</FilterBar> : null}
          {exports ? <div className="justify-self-end"><ExportMenu {...exports} /></div> : null}
        </div>
      ) : null}
      {chips.length > 0 || chipActions ? (
        // One row that swipes on a phone, so long chips never push the results down.
        <ul aria-label="Active filters" className="m-0 flex list-none items-center gap-2 overflow-x-auto p-0 print:hidden sm:flex-wrap">
          {chips.map((c) => (
            <li key={c.key} className="shrink-0">
              <button type="button" onClick={c.remove} aria-label={`Remove filter ${c.text}`} className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-full border border-accent bg-accent-soft py-1 pl-4 pr-3 text-ui-sm font-semibold text-ink">
                {c.text}<X aria-hidden="true" className="h-4 w-4 shrink-0" />
              </button>
            </li>
          ))}
          {chipActions ? <li className="shrink-0">{chipActions}</li> : null}
        </ul>
      ) : null}
    </div>
  )
}
