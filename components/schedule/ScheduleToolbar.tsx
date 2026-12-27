'use client'

/**
 * THE toolbar of Jobs → Schedule, in every view (All work, Visits, Day, Week, Month): view tabs, date arrows + Today, Filters,
 * Send schedule with its count, the view's main action. The server page wraps the view in `ScheduleShell` (tabs + whether this
 * person may edit); each view draws one `ScheduleToolbar` with its own dates, filters and actions. Without a shell (tests, the
 * harness's bare screens) the toolbar simply has no tabs and no Send schedule.
 */
import * as React from 'react'
import Link from 'next/link'

import SendSchedule from '@/components/schedule/SendSchedule'
import { Button } from '@/components/ui/button'
import type { ScheduleTab } from '@/lib/schedule-view'

type Shell = { tabs: ScheduleTab[]; current: string; canEdit: boolean }
const ShellContext = React.createContext<Shell | null>(null)
export const useScheduleShell = () => React.useContext(ShellContext)

export function ScheduleShell({ children, ...shell }: Shell & { children: React.ReactNode }) {
  return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>
}

/**
 * "+ Schedule work": on a computer the cursor lands in the Not assigned search; on a phone or tablet (no panel beside the
 * calendar) the Not assigned sheet opens.
 */
export function scheduleWork(openSheet: () => void) {
  const search = window.matchMedia?.('(min-width: 1024px)').matches ? document.querySelector<HTMLInputElement>('aside[aria-label="Not assigned"] input[type=search]') : null
  if (search) search.focus()
  else openSheet()
}

/**
 * The button for the Not assigned list. A phone or tablet names the list and its count (it opens the sheet); a computer, where
 * the list is already on screen, says "+ Schedule work". A read-only person gets only the phone button.
 */
export function ScheduleWorkButton({ count, canEdit, onOpen }: { count: number; canEdit: boolean; onOpen: () => void }) {
  return (
    <Button className={`px-3 ${canEdit ? '' : 'lg:hidden'}`} variant={canEdit ? 'primary' : 'secondary'} onClick={() => scheduleWork(onOpen)}>
      <span className="sched-num lg:hidden">Not assigned ({count})</span>
      {canEdit ? <span className="hidden lg:inline">+ Schedule work</span> : null}
    </Button>
  )
}

const shortDay = (ymd: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`))
/** A week on screen: "Nov 9 – Nov 15, 2026"; a narrower screen leaves the year off so the toolbar stays one row. */
export function RangeLabel({ from, to }: { from: string; to: string }) {
  return (
    <>
      {shortDay(from)} – {shortDay(to)}
      <span className="hidden xl:inline">, {to.slice(0, 4)}</span>
    </>
  )
}

export type ScheduleDates = {
  /** 'week' | 'month' | 'day': names the arrows ("Previous week"). */
  unit: string
  /** The range on screen, the view's heading. */
  label: React.ReactNode
  onPrev: () => void
  onNext: () => void
  onToday: () => void
  /** Today is on screen. */
  current?: boolean
}

export function ScheduleToolbar({ dates, range, filters, actions }: { dates: ScheduleDates; /** A second switch beside the dates (All work: Month / Week / Day). */ range?: React.ReactNode; filters?: React.ReactNode; actions?: React.ReactNode }) {
  const shell = useScheduleShell()
  const tabs = React.useRef<HTMLElement>(null)
  // Phone: the tab strip scrolls sideways; the open view is always in sight.
  React.useEffect(() => {
    const strip = tabs.current
    const on = strip?.querySelector<HTMLElement>('[aria-current="page"]')
    if (strip && on) strip.scrollLeft = Math.max(0, on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2)
  }, [shell?.current])

  return (
    <div data-schedule-toolbar className="flex flex-wrap items-center gap-2 text-ink">
      {shell ? (
        <nav ref={tabs} aria-label="Schedule views" className="look-seg relative flex max-w-full overflow-x-auto rounded-ui border border-surface-line bg-surface [scrollbar-width:none] max-sm:w-full">
          {shell.tabs.map((v) => {
            const on = v.key === shell.current
            return (
              <Link key={v.key} href={v.href} aria-current={on ? 'page' : undefined} className={`look-chip ${on ? 'look-chip-on bg-brand-700 text-white' : 'text-ink hover:bg-surface-subtle'} inline-flex min-h-tap shrink-0 grow items-center justify-center whitespace-nowrap px-2.5 text-ui-sm font-semibold 2xl:px-3`}>
                {v.label}
                {v.more ? <span className="hidden whitespace-pre sm:inline">{v.more}</span> : null}
              </Link>
            )
          })}
        </nav>
      ) : null}
      <div className="flex items-center gap-1 max-sm:w-full">
        <Button variant="secondary" size="icon" aria-label={`Previous ${dates.unit}`} onClick={dates.onPrev}>‹</Button>
        <Button variant="secondary" className="px-3" onClick={dates.onToday} aria-current={dates.current ? 'date' : undefined}>Today</Button>
        <Button variant="secondary" size="icon" aria-label={`Next ${dates.unit}`} onClick={dates.onNext}>›</Button>
        <h2 className="sched-num min-w-0 pl-1.5 text-ui-base font-bold text-ink sm:whitespace-nowrap sm:text-ui-lg">{dates.label}</h2>
      </div>
      {range}
      {/* Pushes what follows to the right edge. */}
      <span aria-hidden="true" className="hidden grow sm:block" />
      {filters}
      {shell?.canEdit ? <SendSchedule /> : null}
      {actions}
    </div>
  )
}
