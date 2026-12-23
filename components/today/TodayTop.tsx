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
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import type { NeedsYouStripItem } from '@/lib/needs-you-strip'
import type { TeamPerson } from '@/lib/team-status-server'
import { withStarts, type HomeShortcut, type QuickCreateData } from '@/lib/home-actions'

/**
 * The top of Today (2026-12-22, approved layouts Main / PhoneToday): the company's date and a greeting with a one-line summary, the
 * role's number cards, the "Needs you" strip, Financial performance, the Operations pulse (or "Today's crews") and "Team right now". Phone: Needs you before the numbers; wider screens: the numbers
 * first. Pure markup: the page decides every number and who sees what (lib/today-cards-server.ts, lib/team-status-server.ts).
 */
export function TodayTop({ eyebrow, greeting, summary, actions, tiles, tilesLabel, strip, team, crews, performance, pulse, quickCreate, shortcuts, logoHref, setup }: {
  eyebrow: string
  greeting: string
  summary?: string
  actions?: ReactNode
  tiles: StatTile[]
  tilesLabel: string
  strip: NeedsYouStripItem[]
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
  return (
    <>
      <div className="home-band home-card px-4 pt-4 sm:px-6 sm:pt-5">
        {/* eslint-disable-next-line @next/next/no-img-element -- the company's own uploaded logo, any size */}
        {logoHref ? <img src={logoHref} alt="" data-testid="home-logo" className="mb-2 h-12 w-auto max-w-[260px] object-contain object-left" /> : null}
        <PageHeader eyebrow={eyebrow} title={greeting} subtitle={summary || undefined} actions={actions} primary={quickCreate ? <QuickCreate data={quickCreate} /> : undefined} className="look-header-flat home-band-header" />
      </div>
      {setup}
      <div className="flex flex-col gap-4">
        {tiles.length > 0 ? <section aria-label={tilesLabel} className="order-2 sm:order-1"><StatTiles tiles={withStarts(tiles, quickCreate)} /></section> : null}
        {strip.length > 0 ? <div className="order-1 sm:order-2"><NeedsYouStrip items={strip} /></div> : null}
      </div>
      {shortcuts ? <HomeShortcuts items={shortcuts} /> : null}
      {performance ? <FinancialPerformance data={performance} /> : null}
      {pulse || crews || team ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {pulse ? <OperationsPulse data={pulse} /> : crews ? <TodaysCrews rows={crews.rows} total={crews.total} /> : null}
          {team ? <TeamList people={team} variant="compact" limit={6} everyoneHref="/team" /> : null}
        </div>
      ) : null}
    </>
  )
}
