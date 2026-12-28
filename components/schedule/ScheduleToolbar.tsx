'use client'

/**
 * THE toolbar of Jobs → Schedule, in every view (All work, Visits, Day, Week, Month): view tabs, date arrows + Today, Filters,
 * Send schedule with its count, the view's main action. A computer shows it in one row (shorter words under 1400px). A phone
 * shows two: the tabs, then the dates, the main action and ⋯, which opens a third row with whatever is marked `data-secondary`
 * (Today, Filters, Send schedule, less-used actions); chips for filters that are on always show. The server page wraps the view in `ScheduleShell` (tabs + whether this
 * person may edit); each view draws one `ScheduleToolbar` with its own dates, filters and actions. Without a shell (tests, the
 * harness's bare screens) the toolbar simply has no tabs and no Send schedule.
 */
import * as React from 'react'
import Link from 'next/link'
import { MoreHorizontal } from 'lucide-react'

import SendSchedule from '@/components/schedule/SendSchedule'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import type { ScheduleTab } from '@/lib/schedule-view'

type Shell = { tabs: ScheduleTab[]; current: string; canEdit: boolean }
const ShellContext = React.createContext<Shell | null>(null)
export const useScheduleShell = () => React.useContext(ShellContext)

export function ScheduleShell({ children, ...shell }: Shell & { children: React.ReactNode }) {
  return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>
}

/**
 * The button for the Not assigned list. A phone or tablet names the list and its count (it opens the sheet); a computer, where
 * the list is already on screen, says "+ Schedule work". A read-only person gets only the phone button.
 */
export function ScheduleWorkButton({ count, canEdit, onOpen }: { count: number; canEdit: boolean; onOpen: () => void }) {
  return (
    <Button className={`relative px-3 max-sm:w-24 max-[359px]:w-[88px] max-sm:whitespace-normal max-sm:px-0 max-sm:py-1 max-sm:leading-4 ${canEdit ? '' : 'lg:hidden'}`} variant={canEdit ? 'primary' : 'secondary'} onClick={onOpen}>
      <span className="sched-num lg:hidden">Not assigned ({count})</span>
      {canEdit ? <span className="hidden lg:inline">+ Schedule<span className="max-[1399px]:sr-only"> work</span></span> : null}
    </Button>
  )
}

const shortDay = (ymd: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`))
/** A week on screen: "Nov 9 – Nov 15, 2026"; a narrower screen leaves the year off (a phone also the second month) so it fits. */
export function RangeLabel({ from, to }: { from: string; to: string }) {
  return (
    <>
      {shortDay(from)} –{' '}
      {from.slice(0, 7) === to.slice(0, 7) ? (
        <>
          <span className="max-sm:hidden">{shortDay(to).slice(0, 4)}</span>
          {shortDay(to).slice(4)}
        </>
      ) : (
        shortDay(to)
      )}
      <span className="hidden min-[1400px]:inline">, {to.slice(0, 4)}</span>
    </>
  )
}

/** "Tue, Nov 10"; the smallest phones leave the weekday off, so it never wraps between the arrows. */
export function DayLabel({ text }: { text: string }) {
  const [weekday, ...rest] = text.split(', ')
  return (
    <>
      <span className="max-[359px]:hidden">{weekday}, </span>
      {rest.join(', ')}
    </>
  )
}

/** "December 2026"; a phone reads "Dec 2026". */
export function MonthLabel({ text }: { text: string }) {
  const [month, year] = text.split(' ')
  return (
    <>
      {month.slice(0, 3)}
      {month.length > 3 ? <span className="max-sm:hidden">{month.slice(3)}</span> : null} {year}
    </>
  )
}

/**
 * A phone's week is a long list of days (`data-phone-day`): it opens on `openOn` (today), once, and the function it returns
 * brings a day back up (the Today button). A wider screen shows the week at once. Opening leaves a link to one card
 * (`?fix=` / `?at=`) where it lands, and the first day where it is.
 */
export function usePhoneDay(openOn: string | null | undefined, skipOpen = false): (day: string) => void {
  const opened = React.useRef(false)
  const asked = React.useRef<string | null>(null)
  const [, redraw] = React.useState(0)
  React.useEffect(() => {
    const day = asked.current ?? (opened.current ? null : openOn)
    if (!day) return
    const el = document.querySelector<HTMLElement>(`[data-phone-day="${day}"]`)
    if (!el) return
    const opening = !asked.current
    opened.current = true
    asked.current = null
    if (window.innerWidth >= 1024) return
    if (opening && (skipOpen || el === document.querySelector('[data-phone-day]') || /[?&](fix|at)=/.test(window.location.search))) return
    el.scrollIntoView?.({ block: 'start' })
  })
  return React.useCallback((day: string) => {
    asked.current = day
    redraw((n) => n + 1)
  }, [])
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

export function ScheduleToolbar({ dates, range, filters, actions }: { dates: ScheduleDates; /** A second switch beside the view tabs (All work: Month / Week / Day). */ range?: React.ReactNode; filters?: React.ReactNode; actions?: React.ReactNode }) {
  const shell = useScheduleShell()
  const tabs = React.useRef<HTMLElement>(null)
  const [more, setMore] = React.useState(false)
  const [toSend, setToSend] = React.useState(0)
  const bar = React.useRef<HTMLDivElement>(null)
  const title = React.useRef<HTMLHeadingElement>(null)
  // The title shows only where it costs no extra row (tabs, filters and the menu's width differ by company and screen).
  const fitTitle = React.useCallback(() => {
    const box = bar.current
    const h = title.current
    if (!box || !h) return
    h.classList.add('sr-only')
    const without = box.offsetHeight
    h.classList.remove('sr-only')
    if (box.offsetHeight > without) h.classList.add('sr-only')
  }, [])
  React.useLayoutEffect(fitTitle)
  React.useEffect(() => {
    if (!bar.current || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(fitTitle)
    watch.observe(bar.current)
    // A web font arriving changes every width without changing the bar's.
    document.fonts?.ready.then(fitTitle)
    return () => watch.disconnect()
  }, [fitTitle])
  // Phone: the tab strip scrolls sideways; the open view is always in sight.
  React.useEffect(() => {
    const strip = tabs.current
    const on = strip?.querySelector<HTMLElement>('[aria-current="page"]')
    if (strip && on) strip.scrollLeft = Math.max(0, on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2)
  }, [shell?.current])

  return (
    <div ref={bar} data-schedule-toolbar className={`flex flex-wrap items-center gap-2 text-ink max-[1399px]:gap-1.5 max-sm:gap-x-1 max-sm:[&_[data-secondary]]:order-2 ${more ? '' : 'max-sm:[&_[data-secondary]]:!hidden'}`}>
      {/* The page's title, on the controls' own row where it fits (fitTitle); a phone never has room, and its tab bar says Schedule. */}
      {shell ? <h1 ref={title} className="look-h1 text-ui-title text-ink max-sm:sr-only sm:mr-1">Schedule</h1> : null}
      {shell ? (
        <nav ref={tabs} aria-label="Schedule views" className="relative flex max-w-full overflow-x-auto [scrollbar-width:none] max-sm:order-[-3] max-sm:w-full">
          <Segmented<string>
            label="View"
            className="w-max min-w-full max-w-none gap-0 p-0 [&>*]:shrink-0 [&>*]:grow [&>*]:basis-auto [&>*]:px-2.5 sm:max-[1399px]:[&>*]:px-2 2xl:[&>*]:px-3"
            value={shell.current}
            onChange={() => {}}
            items={shell.tabs.map((v) => ({ value: v.key, href: v.href, label: v.more ? <>{v.label}<span className="whitespace-pre max-[1399px]:sr-only">{v.more}</span></> : v.label }))}
          />
        </nav>
      ) : null}
      {range}
      <div className="flex items-center gap-1 max-sm:contents">
        <Button variant="secondary" size="icon" className="max-sm:order-[-2]" aria-label={`Previous ${dates.unit}`} onClick={dates.onPrev}>‹</Button>
        <Button variant="secondary" data-secondary className="px-3" onClick={dates.onToday} aria-current={dates.current ? 'date' : undefined}>Today</Button>
        <Button variant="secondary" size="icon" aria-label={`Next ${dates.unit}`} onClick={dates.onNext}>›</Button>
        <h2 className="sched-num min-w-0 text-ui-base font-semibold text-ink max-sm:order-[-1] max-sm:basis-0 max-sm:grow max-sm:text-center max-sm:leading-tight max-[359px]:text-ui-sm sm:whitespace-nowrap sm:pl-1.5 min-[1400px]:text-ui-section">{dates.label}</h2>
      </div>
      {/* Pushes what follows to the right edge; on a phone, ends the second row before the ⋯ row. */}
      <span aria-hidden="true" className="grow max-sm:hidden" />
      {filters}
      {shell?.canEdit ? <SendSchedule onCount={setToSend} /> : null}
      {actions}
      <Button variant="secondary" size="icon" className="relative sm:hidden" aria-label={toSend ? `Schedule tools, ${toSend} to send` : 'Schedule tools'} aria-expanded={more} onClick={() => setMore((o) => !o)}>
        <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
        {toSend ? <span aria-hidden="true" /* ui-ok: count badge */ className="sched-num absolute -right-1 -top-1 rounded-full bg-brand-200 px-1.5 text-ui-sm font-bold leading-5 text-brand-900">{toSend}</span> : null}
      </Button>
      {more ? <span aria-hidden="true" className="-mb-2 basis-full max-sm:order-1 sm:hidden" /> : null}
    </div>
  )
}
