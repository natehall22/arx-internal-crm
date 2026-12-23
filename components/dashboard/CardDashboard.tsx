import Link from 'next/link'

import CardGrid, { MoreNumbers, TileNumber } from '@/components/dashboard/CardGrid'
import CompanyCockpit, { type CompanyEditor } from '@/components/dashboard/CompanyCockpit'
import { Button } from '@/components/ui/button'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { emptyFor } from '@/lib/home-actions'
import type { HomeShortcut } from '@/lib/home-shortcuts'
import { DashboardShortcuts } from '@/components/dashboard/DashboardShortcuts'
import { SHORT_LABELS, TILE_ICON, TODAY_CARD_HREF } from '@/lib/today-cards'
import { foldEmptyCards, formatCardValue, splitPlainNumbers, splitTickers, type CardData, type TileData } from '@/lib/dashboard-cards'
import { NO_FILTERS, hasActiveFilters, type DashboardFilters } from '@/lib/dashboard-filters'

/**
 * The card dashboard (lib/dashboard-cards.ts): the owner's order, each person's role cards. Presentational only — every number
 * was read from an existing source on the server; the cards themselves are drawn by CardGrid (also used by Today's My day).
 */

/** What a brand-new company sees instead of rows of zeros: the next steps, not numbers. */
export function EmptyStart() {
  return (
    <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-5 sm:p-6" data-empty-start>
      <h2 className="text-lg font-semibold text-ink">Nothing to report yet — let’s get you started</h2>
      <p className="text-ink mt-1">Your numbers show up here as soon as there is work to count. The quickest way to get there:</p>
      <ol className="list-decimal pl-5 mt-3 space-y-1 text-ink">
        <li>Finish setup (logo, price book, your first customer).</li>
        <li>Add a customer and a quote or a plan.</li>
        <li>Schedule the first visit or job.</li>
      </ol>
      <Button asChild className="mt-4"><Link href="/today">Finish setup</Link></Button>
    </div>
  )
}

/** A number card as a ticker tile: the card's own value (never a false 0), its note, and green once a set goal is reached. */
export function tickerTile(t: TileData): StatTile {
  // A filter this number cannot take is said first ("All divisions"), then its own note.
  const hint = [t.filterNote, t.unavailable && t.value === null ? t.unavailable : t.sub].filter(Boolean).join(' · ') || undefined
  return {
    key: t.key,
    label: t.label,
    ...(TODAY_CARD_HREF[t.key] ? { href: TODAY_CARD_HREF[t.key] } : {}),
    value: t.value === null ? null : formatCardValue(t.display, t.value),
    // The number counts up from 0 on every open (the text above is what it ends on).
    ...(t.value !== null ? { valueNode: <TileNumber t={t} /> } : {}),
    icon: TILE_ICON[t.key] ?? (t.display === 'money' ? 'money' : 'count'),
    // The same short names as Today, so half a phone never cuts a label off.
    // Not the ones that name a period ("Sold · mo") once the page's dates replaced it (the label then has no period words).
    ...(SHORT_LABELS[t.key] && (!SHORT_LABELS[t.key].includes(' · ') || /this (week|month)|7 days/i.test(t.label)) ? { shortLabel: SHORT_LABELS[t.key] } : {}),
    ...(t.spark ? { spark: t.spark } : {}),
    ...(t.previous !== undefined && t.value !== null ? { compare: { current: t.value, previous: t.previous, vs: t.vs ?? '' } } : {}),
    // "Nothing to measure yet" is said in words, never a lone dash (a failed read has no `unavailable` and stays a dash).
    ...(t.value === null && t.unavailable ? { empty: { text: t.unavailable } } : !t.filtered && emptyFor(t.key, t.value, t.previous) ? { empty: emptyFor(t.key, t.value, t.previous) } : {}),
    hint: t.goal !== null && t.value !== null ? `${hint ? `${hint} · ` : ''}Goal ${formatCardValue(t.display, t.goal)}` : hint,
    tone: t.goal !== null && t.value !== null && t.value >= t.goal ? 'good' : undefined,
  }
}

export default function CardDashboard({ cards, canEdit, emptyStart = false, filters = NO_FILTERS, divisions = [], spanLabel = null, showFilters = false, editor = null, shortcuts = [] }: {
  firstName: string
  cards: CardData[]
  canEdit: boolean
  emptyStart?: boolean
  /** The page filters (URL), the company's divisions (its trades) and what the dates cover. */
  filters?: DashboardFilters
  divisions?: Array<{ slug: string; label: string }>
  spanLabel?: string | null
  showFilters?: boolean
  /** Customize dashboard on the page: the company's whole card list (owners and admins; null = no button). */
  editor?: CompanyEditor | null
  /** The person's daily places (moved from Today). */
  shortcuts?: HomeShortcut[]
}) {
  const { shown, empty } = foldEmptyCards(cards, hasActiveFilters(filters))
  const { tickers, rest: afterTop } = splitTickers(shown)
  const { numbers, rest } = splitPlainNumbers(afterTop)
  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8" data-focus={filters.focus || undefined}>
      <CompanyCockpit
        title="Dashboard"
        subtitle="How the work and the money are going."
        filters={filters}
        divisions={divisions}
        spanLabel={spanLabel}
        showFilters={showFilters && !emptyStart}
        editor={canEdit ? editor : null}
      />
      {emptyStart ? (
        <EmptyStart />
      ) : cards.length === 0 ? (
        <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-6 text-ink">
          There are no dashboard cards for your role yet.{canEdit ? ' Tap Customize dashboard to add some.' : ''}
        </div>
      ) : (
        <>
          {tickers.length > 0 ? <section aria-label="Your numbers" className="mb-4 sm:mb-6"><StatTiles tiles={tickers.map((t) => tickerTile(t))} /></section> : null}
          {rest.length > 0 ? <div className="mb-4 sm:mb-6"><CardGrid cards={rest} /></div> : null}
          <MoreNumbers numbers={numbers} empty={empty} />
        </>
      )}
      {filters.focus ? null : <DashboardShortcuts items={shortcuts} />}
    </div>
  )
}
