'use client'

import { Eye, SlidersHorizontal, X } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { DATE_RANGES, DATE_RANGE_LABELS, filtersToQuery, hasActiveFilters, type DashboardFilters, type DateRangeKey } from '@/lib/dashboard-filters'

/**
 * The dashboard's top (2026-12-23, from Evan's "Live analytics cockpit"): a big calm title and one line, Focus mode and Customize
 * dashboard on the page, then the page-wide filters — Division (the company's trades) and the dates — with Reset filters. Every
 * filter lives in the URL (lib/dashboard-filters.ts): picking one loads the page again with it, so the server draws every number.
 * In Focus mode there is no menu and only the cards; "Exit focus" brings the menu back.
 */
export type CockpitProps = {
  title: string
  subtitle: string
  filters: DashboardFilters
  /** The company's active trades, in their own order. Fewer than two = no Division picker (there is nothing to pick). */
  divisions: Array<{ slug: string; label: string }>
  /** What the dates cover now ("Dec 1 – 31"), when a date filter is on. */
  spanLabel?: string | null
  /** Shown only when some card on the page can take them. */
  showFilters: boolean
  /** The Customize dashboard button (each dashboard opens its own editor); absent = this person cannot customize. */
  onCustomize?: () => void
  customizing?: boolean
  /** No editor on the page for this person's dashboard: where it is set up instead (Settings). */
  customizeHref?: string | null
  /** Extra line under the header (saved / reset notes). */
  children?: ReactNode
}

const SELECT = 'min-h-tap w-full min-w-0 rounded-ui border border-surface-line bg-surface px-3 text-ui-base text-ink sm:w-auto'
const DATE = 'min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 text-ui-base text-ink'

export default function DashboardCockpit({ title, subtitle, filters, divisions, spanLabel, showFilters, onCustomize, customizing, customizeHref, children }: CockpitProps) {
  const router = useRouter()
  const [from, setFrom] = useState(filters.from ?? '')
  const [to, setTo] = useState(filters.to ?? '')
  const [custom, setCustom] = useState(filters.dates === 'custom')
  const href = (next: DashboardFilters) => {
    const q = filtersToQuery(next)
    return `/dashboard${q ? `?${q}` : ''}`
  }
  const go = (next: DashboardFilters) => router.push(href(next), { scroll: false })
  const focusHref = href({ ...filters, focus: !filters.focus })
  const division = divisions.find((d) => d.slug === filters.division)?.label ?? null

  if (filters.focus) {
    return (
      <div className="mb-4 sm:mb-6" data-cockpit="focus">
        <PageHeader
          title={title}
          subtitle={[division, spanLabel].filter(Boolean).join(' · ') || subtitle}
          actions={<Button asChild variant="secondary"><Link href={focusHref} data-focus-exit><X aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />Exit focus</Link></Button>}
        />
      </div>
    )
  }

  const customize = <><SlidersHorizontal aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />Customize dashboard</>
  return (
    <div data-cockpit>
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          <>
            <Button asChild variant="secondary"><Link href={focusHref} data-focus-enter><Eye aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />Focus mode</Link></Button>
            {onCustomize && !customizing ? <Button variant="secondary" onClick={onCustomize} data-customize-open>{customize}</Button> : null}
            {!onCustomize && customizeHref ? <Button asChild variant="secondary"><Link href={customizeHref} data-customize-open>{customize}</Link></Button> : null}
          </>
        }
      />
      {children}
      {showFilters ? (
        <div role="group" aria-label="Filters" className="mb-4 grid grid-cols-2 items-center gap-2 sm:mb-6 sm:flex sm:flex-wrap" data-filter-bar>
          {divisions.length >= 2 ? (
            <select aria-label="Division" className={SELECT} value={filters.division ?? ''} onChange={(e) => go({ ...filters, division: e.target.value || null })} data-filter="division">
              <option value="">All divisions</option>
              {divisions.map((d) => <option key={d.slug} value={d.slug}>{d.label}</option>)}
            </select>
          ) : null}
          <select
            aria-label="Dates"
            className={SELECT}
            value={custom ? 'custom' : filters.dates ?? ''}
            data-filter="dates"
            onChange={(e) => {
              const v = e.target.value as DateRangeKey | ''
              if (v === 'custom') { setCustom(true); return }
              setCustom(false)
              go({ ...filters, dates: v || null, from: null, to: null })
            }}
          >
            <option value="">Each card's own dates</option>
            {DATE_RANGES.map((r) => <option key={r} value={r}>{DATE_RANGE_LABELS[r]}</option>)}
          </select>
          {custom ? (
            <form
              className="col-span-2 grid grid-cols-2 items-end gap-2 sm:flex"
              onSubmit={(e) => { e.preventDefault(); if (from && to) go({ ...filters, dates: 'custom', from: from <= to ? from : to, to: from <= to ? to : from }) }}
              data-filter="custom"
            >
              <input type="date" aria-label="From" required value={from} onChange={(e) => setFrom(e.target.value)} className={DATE} />
              <input type="date" aria-label="To" required value={to} onChange={(e) => setTo(e.target.value)} className={DATE} />
              <Button type="submit" variant="secondary" className="col-span-2">Apply</Button>
            </form>
          ) : null}
          {spanLabel && !custom ? <p className="text-ui-sm font-medium text-ink" data-span>{spanLabel}</p> : null}
          {hasActiveFilters(filters) || custom ? (
            <Button variant="ghost" className="justify-self-end sm:justify-self-auto" onClick={() => { setCustom(false); setFrom(''); setTo(''); go({ ...filters, division: null, dates: null, from: null, to: null }) }} data-filter-reset>
              <X aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />Reset filters
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
