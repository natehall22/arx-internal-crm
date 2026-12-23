import Link from 'next/link'

import CardGrid, { MoreNumbers, TileNumber } from '@/components/dashboard/CardGrid'
import CompanyCockpit, { type CompanyEditor } from '@/components/dashboard/CompanyCockpit'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { emptyFor } from '@/lib/home-actions'
import type { HomeShortcut } from '@/lib/home-shortcuts'
import { DashboardShortcuts } from '@/components/dashboard/DashboardShortcuts'
import { SHORT_LABELS, TODAY_CARD_HREF } from '@/lib/today-cards'
import { foldEmptyCards, formatCardValue, splitPlainNumbers, splitTickers, type CardData, type TileData } from '@/lib/dashboard-cards'
import type { UiTone } from '@/lib/company-look'
import { NO_FILTERS, type DashboardFilters } from '@/lib/dashboard-filters'

/**
 * The card dashboard (lib/dashboard-cards.ts): the owner's order, each person's role cards. Presentational only — every number
 * was read from an existing source on the server; the cards themselves are drawn by CardGrid (also used by Today's My day).
 */

/** What a brand-new company sees instead of rows of zeros: the next steps, not numbers. */
function EmptyStart() {
  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5 sm:p-6" data-empty-start>
      <h2 className="text-lg font-semibold text-gray-900">Nothing to report yet — let’s get you started</h2>
      <p className="text-gray-800 mt-1">Your numbers show up here as soon as there is work to count. The quickest way to get there:</p>
      <ol className="list-decimal pl-5 mt-3 space-y-1 text-gray-900">
        <li>Finish setup (logo, price book, your first customer).</li>
        <li>Add a customer and a quote or a plan.</li>
        <li>Schedule the first visit or job.</li>
      </ol>
      <Link href="/today" className="mt-4 inline-flex items-center justify-center min-h-[44px] px-5 rounded-lg bg-brand-700 text-white text-sm font-semibold">Finish setup</Link>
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
    icon: t.display === 'money' ? 'money' : 'count',
    // The same short names as Today, so half a phone never cuts a label off.
    ...(SHORT_LABELS[t.key] ? { shortLabel: SHORT_LABELS[t.key] } : {}),
    ...(t.spark ? { spark: t.spark } : {}),
    ...(t.previous !== undefined && t.value !== null ? { compare: { current: t.value, previous: t.previous, vs: t.vs ?? '' } } : {}),
    // "Nothing to measure yet" is said in words, never a lone dash (a failed read has no `unavailable` and stays a dash).
    ...(t.value === null && t.unavailable ? { empty: { text: t.unavailable } } : emptyFor(t.key, t.value, t.previous) ? { empty: emptyFor(t.key, t.value, t.previous) } : {}),
    hint: t.goal !== null && t.value !== null ? `${hint ? `${hint} · ` : ''}Goal ${formatCardValue(t.display, t.goal)}` : hint,
    tone: t.goal !== null && t.value !== null && t.value >= t.goal ? 'good' : undefined,
  }
}

export default function CardDashboard({ cards, canEdit, emptyStart = false, tone = 'plain', filters = NO_FILTERS, divisions = [], spanLabel = null, showFilters = false, editor = null, shortcuts = [] }: {
  firstName: string
  cards: CardData[]
  canEdit: boolean
  emptyStart?: boolean
  /** The company's look (lib/company-look.ts). */
  tone?: UiTone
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
  const { shown, empty } = foldEmptyCards(cards)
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
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 text-gray-800">
          There are no dashboard cards for your role yet.{canEdit ? ' Tap Customize dashboard to add some.' : ''}
        </div>
      ) : (
        <>
          {tickers.length > 0 ? <section aria-label="Your numbers" className="mb-4 sm:mb-6"><StatTiles tiles={tickers.map((t) => tickerTile(t))} /></section> : null}
          {rest.length > 0 ? <div className="mb-4 sm:mb-6"><CardGrid cards={rest} tone={tone} /></div> : null}
          <MoreNumbers numbers={numbers} empty={empty} />
        </>
      )}
      {filters.focus ? null : <DashboardShortcuts items={shortcuts} />}
    </div>
  )
}
