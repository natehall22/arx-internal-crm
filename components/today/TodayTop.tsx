import Link from 'next/link'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

import { QuickCreate } from '@/components/home/QuickCreate'
import { NeedsYouStrip, type QuietDay } from '@/components/today/NeedsYouStrip'
import { PageHeader } from '@/components/ui/page-header'
import type { NeedsYouList } from '@/lib/needs-you-strip'
import type { QuickCreateData } from '@/lib/home-actions'

/**
 * Today (2026-12-23, Nathan: "what do I do today?"): one calm band (greeting, date, Dashboard, Quick create), the day clock
 * (only for people who clock in), the one "Needs you" list, the viewer's own day and, for owners and office, the team.
 * The company's logo is not repeated here: the menu carries it. Pure markup: the page decides what each person gets.
 */
export function TodayTop({ eyebrow, greeting, quickCreate, dashboardHref, setup, setupBelow, clock, needs, quiet, needsFooter, schedule, weather, team, teamBeside, actions, progressKey }: {
  eyebrow: string
  greeting: string
  quickCreate?: QuickCreateData | null
  /** Only for someone who has a Dashboard: the quiet way to the numbers. */
  dashboardHref?: string | null
  /** A new company's "Get set up" card. */
  setup?: ReactNode
  /** The same checklist folded to one line, under the day's work. */
  setupBelow?: ReactNode
  /** The day clock, or My day's stops when that card carries the clock. Renders nothing for anyone who does not clock in. */
  clock?: ReactNode
  needs: NeedsYouList | null
  quiet?: QuietDay | null
  needsFooter?: ReactNode
  schedule?: ReactNode
  /** Weather and work (a short strip): a phone reads it before the day's list; a computer has it under the schedule. */
  weather?: ReactNode
  /** Who is where (owners and office). */
  team?: ReactNode
  /** A short list leaves room under it on a computer: the team goes there (`todayTeamBeside`), else under the schedule and weather. */
  teamBeside?: boolean
  /** A crew lead's "My day" button. */
  actions?: ReactNode
  progressKey?: string
}) {
  // A new company with nothing to list draws no card on the left: the weather stays there rather than leave it empty.
  const weatherLeft = !quiet && needs?.total === 0
  const sky = weather ? <div className={cn('order-2 min-w-0 empty:hidden', !weatherLeft && 'lg:order-3')}>{weather}</div> : null
  const dateLine = (
    <p className="flex flex-wrap items-center gap-x-3 text-ink">
      <span>{eyebrow}</span>
      {dashboardHref ? <Link prefetch={false} href={dashboardHref} className="-my-3 inline-flex min-h-tap items-center font-semibold underline underline-offset-4">Dashboard</Link> : null}
    </p>
  )
  return (
    <div className="today-top flex flex-col gap-4">
      <div className="home-band home-card px-3 py-3 min-[390px]:px-4 sm:px-6">
        <PageHeader
          title={greeting}
          meta={<div className="today-date">{dateLine}</div>}
          actions={actions}
          primary={quickCreate ? <QuickCreate data={quickCreate} quiet={!!needs?.rows.some((r) => r.action)} /> : undefined}
          // One row on every size: the button never drops to a line of its own.
          className="look-header-flat home-band-header !flex-row !items-center !justify-between !pb-0 [&>div:first-child]:!min-w-0 sm:[&>div:first-child]:flex sm:[&>div:first-child]:flex-wrap sm:[&>div:first-child]:items-baseline sm:[&>div:first-child]:gap-x-4 [&>div:last-child]:shrink-0 max-sm:[&_h1]:!text-ui-lg max-[389px]:!gap-2 max-[389px]:[&_h1]:!text-ui-base max-[389px]:[&_p]:!gap-x-2 max-[389px]:[&_p]:text-ui-sm max-[389px]:[&>div:last-child_button]:!px-2.5 max-[389px]:[&>div:last-child_button]:!text-ui-sm"
        />
      </div>
      {/* Someone who clocks in: on a phone Start day comes straight under the title, and the date moves below the clock. */}
      {clock ? <div className="today-clock empty:hidden">{clock}</div> : null}
      {clock ? <div className="today-date-after px-1 text-ui-sm">{dateLine}</div> : null}
      {setup}
      {/* A computer uses its width: the list on the left, the day and its weather on the right. A phone reads list, weather, day, team.
          On a phone the two columns dissolve (`contents`) and `order-*` sets that reading order. */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-x-6">
        <div className="contents lg:col-start-1 lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
          <div className="order-1 min-w-0">{needs ? <NeedsYouStrip list={needs} quiet={quiet} footer={needsFooter} progressKey={progressKey} /> : null}</div>
          {weatherLeft ? sky : null}
          {teamBeside && team ? <div className="order-4 min-w-0">{team}</div> : null}
        </div>
        <div className="contents lg:col-start-2 lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
          <div className="order-3 flex min-w-0 flex-col gap-4 empty:hidden">{schedule}</div>
          {weatherLeft ? null : sky}
          {!teamBeside && team ? <div className="order-4 min-w-0">{team}</div> : null}
        </div>
      </div>
      {setupBelow}
    </div>
  )
}
