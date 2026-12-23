'use client'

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
  /** Extra line under the header (saved / reset notes). */
  children?: ReactNode
}

const SELECT = 'min-h-tap w-full rounded-ui border border-gray-400 bg-white px-3 text-ui-base text-ink sm:w-auto'

export default function DashboardCockpit({ title, subtitle, filters, divisions, spanLabel, showFilters, onCustomize, customizing, children }: CockpitProps) {
  const router = useRouter()
  const [from, setFrom] = useState(filters.from ?? '')
  const [to, setTo] = useState(filters.to ?? '')
  const [custom, setCustom] = useState(filters.dates === 'custom')
  const go = (next: DashboardFilters) => {
    const q = filtersToQuery(next)
    router.push(`/dashboard${q ? `?${q}` : ''}`, { scroll: false })
  }
  const focusHref = `/dashboard?${filtersToQuery({ ...filters, focus: !filters.focus })}`.replace(/\?$/, '')

  if (filters.focus) {
    return (
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3" data-cockpit="focus">
        <div className="min-w-0">
          {/* eslint-disable-next-line no-restricted-syntax -- the one page title */}
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink">{title}</h1>
          {spanLabel || filters.division ? <p className="text-ui-base text-ink-muted">{[filters.division ? divisions.find((d) => d.slug === filters.division)?.label : null, spanLabel].filter(Boolean).join(' · ')}</p> : null}
        </div>
        <Link href={focusHref} className="inline-flex min-h-tap items-center rounded-ui border border-surface-line bg-surface px-4 text-ui-sm font-semibold text-ink" data-focus-exit>Exit focus</Link>
      </header>
    )
  }

  const dateValue = custom ? 'custom' : filters.dates ?? ''
  return (
    <div data-cockpit>
      <PageHeader
        title={title}
        subtitle={subtitle}
        size="lg"
        className="mb-1"
        actions={
          <>
            <Link href={focusHref} className="inline-flex min-h-tap items-center gap-2 rounded-ui border border-surface-line bg-surface px-4 text-ui-sm font-semibold text-ink hover:bg-surface-subtle" data-focus-enter>
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
              Focus mode
            </Link>
            {onCustomize && !customizing ? (
              <Button variant="secondary" onClick={onCustomize} data-customize-open>
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
                Customize dashboard
              </Button>
            ) : null}
          </>
        }
      />
      {children}
      {showFilters ? (
        <div role="group" aria-label="Filters" className="mb-4 flex flex-col gap-3 border-b border-surface-line py-3 sm:mb-6 sm:flex-row sm:flex-wrap sm:items-end" data-filter-bar>
          {divisions.length >= 2 ? (
            <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink sm:min-w-[12rem]">
              Division
              <select className={SELECT} value={filters.division ?? ''} onChange={(e) => go({ ...filters, division: e.target.value || null })} data-filter="division">
                <option value="">All divisions</option>
                {divisions.map((d) => <option key={d.slug} value={d.slug}>{d.label}</option>)}
              </select>
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink sm:min-w-[12rem]">
            Dates
            <select
              className={SELECT}
              value={dateValue}
              data-filter="dates"
              onChange={(e) => {
                const v = e.target.value as DateRangeKey | ''
                if (v === 'custom') { setCustom(true); return }
                setCustom(false)
                go({ ...filters, dates: v || null, from: null, to: null })
              }}
            >
              <option value="">Each card’s own dates</option>
              {DATE_RANGES.map((r) => <option key={r} value={r}>{DATE_RANGE_LABELS[r]}</option>)}
            </select>
          </label>
          {custom ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => { e.preventDefault(); if (from && to) go({ ...filters, dates: 'custom', from: from <= to ? from : to, to: from <= to ? to : from }) }}
              data-filter="custom"
            >
              <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">From<input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} className="min-h-tap rounded-ui border border-gray-400 bg-white px-3 text-ui-base text-ink" /></label>
              <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">To<input type="date" required value={to} onChange={(e) => setTo(e.target.value)} className="min-h-tap rounded-ui border border-gray-400 bg-white px-3 text-ui-base text-ink" /></label>
              <Button type="submit" variant="secondary">Apply</Button>
            </form>
          ) : null}
          {spanLabel && !custom ? <p className="text-ui-sm font-semibold text-ink sm:pb-3" data-span>{spanLabel}</p> : null}
          {hasActiveFilters(filters) || custom ? (
            <Button variant="ghost" className="self-start sm:ml-auto sm:self-end" onClick={() => { setCustom(false); setFrom(''); setTo(''); go({ ...filters, division: null, dates: null, from: null, to: null }) }} data-filter-reset>
              <span aria-hidden="true" className="text-ui-lg leading-none">×</span> Reset filters
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
