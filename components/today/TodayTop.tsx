import type { ReactNode } from 'react'

import { HomeShortcuts } from '@/components/home/HomeShortcuts'
import { QuickCreate } from '@/components/home/QuickCreate'
import { TeamList } from '@/components/team/TeamList'
import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'
import { FinancialPerformance } from '@/components/today/FinancialPerformance'
import { OperationsPulse } from '@/components/today/OperationsPulse'
import { TodaysCrews } from '@/components/today/TodaysCrews'
import type { PerformanceData, PulseData } from '@/lib/dashboard-cards'
import type { TodayCrewRow } from '@/lib/today-crews-view'
import { PageHeader } from '@/components/ui/page-header'
import { cn } from '@/lib/cn'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import type { NeedsYouList } from '@/lib/needs-you-strip'
import type { TeamPerson } from '@/lib/team-status-server'
import { withStarts, type HomeShortcut, type QuickCreateData } from '@/lib/home-actions'

/**
 * The top of Today (2026-12-22, approved layouts Main / PhoneToday): the company's date and a greeting with a one-line summary, the
 * role's number cards, the "Needs you" strip, Financial performance, the Operations pulse (or "Today's crews") and "Team right now". Pure markup: the page decides every number and who sees what (lib/today-cards-server.ts, lib/team-status-server.ts).
 */
export function TodayTop({ eyebrow, greeting, summary, actions, actionsBelowOnPhone = false, tiles, tilesFolded = false, tilesLabel, needs, needsEmpty, team, crews, performance, pulse, quickCreate, shortcuts, logoHref, setup }: {
  eyebrow: string
  greeting: string
  summary?: string
  actions?: ReactNode
  /** Phone: draw the secondary actions under the numbers, so the numbers start on the first screen (role cards only). */
  actionsBelowOnPhone?: boolean
  tiles: StatTile[]
  /** Role cards: the numbers are closed until asked for. */
  tilesFolded?: boolean
  tilesLabel: string
  needs: NeedsYouList | null
  needsEmpty?: ReactNode
  team: TeamPerson[] | null
  crews?: { rows: TodayCrewRow[]; total: number } | null
  /** Today's panels (on the viewer's card list, cut on the server). The pulse takes the place of Today's crews. */
  performance?: PerformanceData | null
  pulse?: PulseData | null
  quickCreate?: QuickCreateData | null
  shortcuts?: HomeShortcut[]
  /** The company's own logo for the greeting band (none = no mark). */
  logoHref?: string | null
  /** A new company's "Get set up" card: right under the greeting, above the empty numbers. */
  setup?: ReactNode
}) {
  const below = !!actions && actionsBelowOnPhone
  return (
    <>
      <div className="home-band home-card px-4 pt-3 sm:px-6 sm:pt-5">
        <PageHeader
          eyebrow={eyebrow}
          // eslint-disable-next-line @next/next/no-img-element -- the company's own uploaded logo, any size
          mark={logoHref ? <img src={logoHref} alt="" data-testid="home-logo" className="home-logo h-10 w-auto max-w-[150px] object-contain object-left sm:h-12 sm:max-w-[260px]" /> : undefined}
          title={greeting}
          subtitle={summary || undefined}
          actions={below ? <div className="hidden sm:contents">{actions}</div> : actions}
          primary={quickCreate ? <QuickCreate data={quickCreate} /> : undefined}
          // Phone, with nothing but Quick create: the button sits beside the summary line instead of on a row of its own.
          className={cn('look-header-flat home-band-header', (!actions || below) && 'home-band-compact')}
        />
      </div>
      {setup}
      {/* What needs you comes first; numbers that are nowhere else sit folded under it. */}
      {needs ? <NeedsYouStrip list={needs} empty={needsEmpty} /> : null}
      {tiles.length > 0 && tilesFolded ? (
        <details>
          <summary className="min-h-tap cursor-pointer py-2 font-semibold text-ink">{tilesLabel}</summary>
          <section aria-label={tilesLabel} className="mt-2"><StatTiles tiles={withStarts(tiles, quickCreate)} /></section>
        </details>
      ) : tiles.length > 0 ? <section aria-label={tilesLabel}><StatTiles tiles={withStarts(tiles, quickCreate)} /></section> : null}
      {below ? <div className="flex flex-wrap gap-2 sm:hidden">{actions}</div> : null}
      {shortcuts ? <HomeShortcuts items={shortcuts} /> : null}
      {performance ? <FinancialPerformance data={performance} /> : null}
      {pulse || crews || team ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {pulse ? <OperationsPulse data={pulse} /> : crews ? <TodaysCrews rows={crews.rows} total={crews.total} /> : null}
          {team ? <TeamList people={team} limit={6} everyoneHref="/team" /> : null}
        </div>
      ) : null}
    </>
  )
}
