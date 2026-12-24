import type { ReactNode } from 'react'

import { QuickCreate } from '@/components/home/QuickCreate'
import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'
import { PageHeader } from '@/components/ui/page-header'
import { cn } from '@/lib/cn'
import type { NeedsYouList } from '@/lib/needs-you-strip'
import type { QuickCreateData } from '@/lib/home-actions'

/**
 * Today (2026-12-23, Nathan: "what do I do today?"): greeting and date with Quick create, the day clock (only for people who
 * clock in), the one "Needs you" list, then the viewer's own day. Numbers, charts and team status live on Dashboard and Team.
 * Pure markup: the page decides what each person gets.
 */
export function TodayTop({ eyebrow, greeting, quickCreate, logoHref, setup, clock, needs, needsEmpty, needsFooter, schedule, actions, progressKey }: {
  eyebrow: string
  greeting: string
  quickCreate?: QuickCreateData | null
  /** The company's own logo for the greeting band (none = no mark). */
  logoHref?: string | null
  /** A new company's "Get set up" card. */
  setup?: ReactNode
  /** The day clock, or My day's stops when that card carries the clock. Renders nothing for anyone who does not clock in. */
  clock?: ReactNode
  needs: NeedsYouList | null
  needsEmpty?: ReactNode
  needsFooter?: ReactNode
  schedule?: ReactNode
  /** A crew lead's "My day" button. */
  actions?: ReactNode
  progressKey?: string
}) {
  return (
    <>
      <div className="home-band home-card px-4 pt-3 sm:px-6 sm:pt-5">
        <PageHeader
          eyebrow={eyebrow}
          // eslint-disable-next-line @next/next/no-img-element -- the company's own uploaded logo, any size
          mark={logoHref ? <img src={logoHref} alt="" data-testid="home-logo" className="home-logo h-10 w-auto max-w-[150px] object-contain object-left sm:h-12 sm:max-w-[260px]" /> : undefined}
          title={greeting}
          actions={actions}
          primary={quickCreate ? <QuickCreate data={quickCreate} quiet={!!needs?.rows.some((r) => r.action)} /> : undefined}
          className={cn('look-header-flat home-band-header', !actions && 'home-band-compact')}
        />
      </div>
      {setup}
      {clock}
      {/* A computer uses its width: the list on the left, the day on the right. A phone reads list, then day. */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-6">
        <div className="min-w-0">{needs ? <NeedsYouStrip list={needs} empty={needsEmpty} footer={needsFooter} progressKey={progressKey} /> : null}</div>
        <div className="flex min-w-0 flex-col gap-4">{schedule}</div>
      </div>
    </>
  )
}
