'use client'

import { useRouter } from 'next/navigation'
import { useState, type ReactNode } from 'react'

import { EmptyStart, tickerTile } from '@/components/dashboard/CardDashboard'
import CardGrid, { FilterNote, MoreNumbers, type ScoreboardContext } from '@/components/dashboard/CardGrid'
import OpsDashboard from '@/components/dashboard/OpsDashboard'
import { RoleFrameBottom, RoleFrameTop, type RoleFrameData } from '@/components/dashboard/RoleFrame'
import CustomizePanel from '@/components/dashboard/CustomizePanel'
import DashboardCockpit from '@/components/dashboard/DashboardCockpit'
import { DashboardShortcuts } from '@/components/dashboard/DashboardShortcuts'
import { Card } from '@/components/ui/card'
import { StatTiles } from '@/components/ui/stat-tiles'
import { dashboardIsEmpty, foldEmptyCards, splitPlainNumbers, splitTickers, type CardData } from '@/lib/dashboard-cards'
import { DASHBOARD_ROLE_LABELS, type DashboardRole } from '@/lib/dashboard-roles'
import type { HomeShortcut } from '@/lib/home-shortcuts'
import { NO_FILTERS, hasActiveFilters, type DashboardFilters, sayDates } from '@/lib/dashboard-filters'

export { moveKey } from '@/components/dashboard/CustomizePanel'

export type RoleDashboardProps = {
  firstName: string
  role: DashboardRole
  cards: CardData[]
  layout: string[]
  offered: Array<{ key: string; label: string; description: string }>
  custom: boolean
  userId: string
  scoreboard: Omit<ScoreboardContext, 'userId'>
  /** The classic dashboard (`embedded`) with the classic sections this person keeps, drawn where the first of them sits. */
  classicNode?: ReactNode
  /** What the operations dashboard card needs (the same props /dashboard gave it before). */
  ops?: { profile: Parameters<typeof OpsDashboard>[0]['profile']; canJobBoard: boolean }
  /** What the classic dashboard drew outside its sections (outcome prompts, referrals, partners, commission, badges): for everyone. */
  frame?: RoleFrameData
  /** The page filters (URL) and the company's divisions (its trades) for the cockpit's filter bar. */
  filters?: DashboardFilters
  divisions?: Array<{ slug: string; label: string }>
  spanLabel?: string | null
  /** Some card on this dashboard takes the filters (else the filter bar is not drawn). */
  showFilters?: boolean
  /** The person's daily places (moved from Today). */
  shortcuts?: HomeShortcut[]
  /** Role dashboards are off: no personal layout to customize; managers get the Settings link instead (null = no button). */
  settingsHref?: string | null
}

type Segment = { kind: 'grid'; cards: CardData[] } | { kind: 'classic'; note?: string } | { kind: 'widget'; key: string; note?: string }

/** The cards below the number strip, in order: runs of grid cards, the classic block (once), and whole screens. Pure. */
export function segmentCards(cards: readonly CardData[]): Segment[] {
  const out: Segment[] = []
  let classicDone = false
  for (const c of cards) {
    if (c.kind === 'classic') { if (!classicDone) { out.push({ kind: 'classic', ...(c.filterNote ? { note: c.filterNote } : {}) }); classicDone = true } continue }
    if (c.kind === 'widget') { out.push({ kind: 'widget', key: c.key, ...(c.filterNote ? { note: c.filterNote } : {}) }); continue }
    const last = out[out.length - 1]
    if (last && last.kind === 'grid') last.cards.push(c)
    else out.push({ kind: 'grid', cards: [c] })
  }
  return out
}

const SUBTITLE: Record<DashboardRole, string> = {
  owner: 'How the company is doing this month.',
  ops: 'The work, the crews and the jobs.',
  sales: 'Your own numbers this month.',
}

/**
 * The role dashboard (lib/dashboard-roles.ts): the person's own cards in their order, drawn by the SAME card grid as the card
 * dashboard, with a Customize mode — drag (or Up / Down) to reorder, Hide, Add from the ready-made cards, Reset to standard.
 * Saving goes to /api/dashboard/layout, which accepts only cards this person may see; the page then reloads its numbers.
 */
export default function RoleDashboard({ firstName: _firstName, role, cards, layout, offered, custom, userId, scoreboard, classicNode, ops, frame, filters = NO_FILTERS, divisions = [], spanLabel = null, showFilters = false, shortcuts = [], settingsHref }: RoleDashboardProps) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState<'saved' | 'reset' | null>(null)
  const label = new Map(offered.map((o) => [o.key, o.label]))
  // Numbers with nothing in them yet are said once, in one line, not as a dash on every tile.
  const filtering = hasActiveFilters(filters)
  // A new company (owner / office): what to do next, not a lone goal card. Whole screens and classic sections it keeps still follow.
  // A layout someone chose is never replaced: its zeros are their answer, not a missing setup.
  const emptyStart = !custom && role !== 'sales' && !filtering && dashboardIsEmpty(cards)
  const { shown: folded, empty } = foldEmptyCards(emptyStart ? cards.filter((c) => c.kind === 'classic' || c.kind === 'widget') : cards, filtering)
  const shown = folded.map(sayDates)
  const { tickers, rest: afterTop } = splitTickers(shown)
  const { numbers, rest } = splitPlainNumbers(afterTop)
  const segments = segmentCards(rest)
  // The other numbers follow the first run of cards (or the four on top), before whole screens.
  const numbersAt = segments[0]?.kind === 'grid' ? 1 : 0
  // Focus mode (a wall screen or a meeting): only the cards — no outcome prompts, referrals or commission around them.
  const focus = filters.focus

  const send = async (method: 'PUT' | 'DELETE', keys?: string[]): Promise<string | null> => {
    const r = await fetch('/api/dashboard/layout', { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'PUT' ? { body: JSON.stringify({ cards: keys }) } : {}) })
    const d = await r.json().catch(() => ({}))
    return r.ok ? null : typeof d.error === 'string' ? d.error : 'Could not save. Try again.'
  }

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8" data-role-dashboard={role} data-focus={focus || undefined}>
      <DashboardCockpit
        title="Dashboard"
        subtitle={SUBTITLE[role]}
        filters={filters}
        divisions={divisions}
        spanLabel={spanLabel}
        // With nothing to filter yet there is no filter bar; with a filter on it stays, so it can be taken off.
        showFilters={showFilters && (filtering || (!emptyStart && shown.some((c) => c.kind !== 'goal')))}
        customizing={editing}
        onCustomize={settingsHref === undefined ? () => { setSaved(null); setEditing(true) } : undefined}
        customizeHref={settingsHref}
      >
        {saved && !editing ? <p role="status" className="mb-3 text-sm font-semibold text-green-900">{saved === 'reset' ? 'Reset to standard.' : 'Saved. Your dashboard is updated.'}</p> : null}
      </DashboardCockpit>

      {frame && !focus ? <RoleFrameTop frame={frame} orgProfile={scoreboard.orgProfile} /> : null}

      {editing ? (
        <CustomizePanel
          layout={layout}
          offered={offered}
          labelOf={(k) => label.get(k) ?? k}
          intro={`Drag the handle or use Up and Down to arrange. Only your own dashboard changes. Standard for: ${DASHBOARD_ROLE_LABELS[role]}.`}
          canReset={custom}
          save={(keys) => send('PUT', keys)}
          reset={() => send('DELETE')}
          onCancel={() => setEditing(false)}
          onDone={(kind) => { setEditing(false); setSaved(kind); router.refresh() }}
        />
      ) : null}

      {cards.length === 0 ? (
        <Card className="p-6 text-ink">{settingsHref === undefined ? 'Every card is hidden. Tap Customize dashboard to add some back.' : 'There are no dashboard numbers for your account.'}</Card>
      ) : (
        <>
          {emptyStart ? <div className="mb-4 sm:mb-6"><EmptyStart /></div> : null}
          {tickers.length > 0 ? <section aria-label="Your numbers" className="mb-4 sm:mb-6"><StatTiles tiles={tickers.map((t) => tickerTile(t))} /></section> : null}
          {numbersAt === 0 ? <MoreNumbers numbers={numbers} empty={empty} /> : null}
          {segments.map((seg, i) =>
            seg.kind === 'grid' ? <div key={`g${i}`} className="mb-4 sm:mb-6"><CardGrid cards={seg.cards} scoreboard={{ ...scoreboard, userId }} />{i === 0 ? <div className="mt-4 sm:mt-6"><MoreNumbers numbers={numbers} empty={empty} /></div> : null}</div>
            : seg.kind === 'classic' ? <div key="classic" data-card="classic"><FilterNote note={seg.note} className="mb-2 px-1" />{classicNode ?? null}</div>
            : ops ? <div key={seg.key} className="mb-4 sm:mb-6" data-card={seg.key}>
              <h2 className="text-ui-lg font-semibold text-ink">Operations overview</h2>
              <FilterNote note={seg.note} />
              <div className="mt-3"><OpsDashboard profile={ops.profile} canJobBoard={ops.canJobBoard} /></div>
            </div> : null
          )}
        </>
      )}
      {/* My pay shows once: in the pay section when this dashboard has it, else down here. */}
      {frame && !focus && !cards.some((c) => c.kind === 'classic' && c.section === 'pay') ? <RoleFrameBottom frame={frame} /> : null}
      {focus ? null : <DashboardShortcuts items={shortcuts} className="mt-4 sm:mt-6" />}
    </div>
  )
}
