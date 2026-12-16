import Link from 'next/link'

import CardGrid, { TileNumber } from '@/components/dashboard/CardGrid'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { cardShowsMoney, formatCardValue, splitTickers, type CardData, type TileData } from '@/lib/dashboard-cards'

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
export function tickerTile(t: TileData, memoryPrefix?: string): StatTile {
  const hint = t.unavailable && t.value === null ? t.unavailable : t.sub
  return {
    key: t.key,
    label: t.label,
    value: t.value === null ? null : formatCardValue(t.display, t.value),
    // The number counts from the value this person last saw (the text above is what it ends on).
    // A money tile is never remembered (cardShowsMoney): it counts from 0.
    ...(memoryPrefix && t.value !== null ? { valueNode: <TileNumber t={t} memoryPrefix={cardShowsMoney(t) ? undefined : memoryPrefix} /> } : {}),
    hint: t.goal !== null && t.value !== null ? `${hint ? `${hint} · ` : ''}Goal ${formatCardValue(t.display, t.goal)}` : hint,
    tone: t.goal !== null && t.value !== null && t.value >= t.goal ? 'good' : undefined,
  }
}

export default function CardDashboard({ firstName, cards, canEdit, emptyStart = false, userId }: { firstName: string; cards: CardData[]; canEdit: boolean; emptyStart?: boolean; /** The viewer: numbers count from what THEY last saw. */ userId?: string }) {
  // Counts remember per person through the motion cookie (MotionMemoryProvider on the page, tagged with the user); the key is the metric.
  const memoryPrefix = userId ? 'dash' : undefined
  const { tickers, rest } = splitTickers(cards)
  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Welcome back, {firstName || 'there'}!</h1>
          <p className="text-gray-700 text-sm sm:text-base mt-1">Here’s how the week is going.</p>
        </div>
        {canEdit ? (
          <Link href="/admin/dashboard-settings" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-900">
            Customize cards
          </Link>
        ) : null}
      </div>
      {emptyStart ? (
        <EmptyStart />
      ) : cards.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 text-gray-800">
          There are no dashboard cards for your role yet.{canEdit ? ' Add some in Settings → Dashboard settings.' : ''}
        </div>
      ) : (
        <>
          {tickers.length > 0 ? <section aria-label="This week" className="mb-4 sm:mb-6"><StatTiles memoryPrefix="card-tickers" tiles={tickers.map((t) => tickerTile(t, memoryPrefix))} /></section> : null}
          {rest.length > 0 ? <CardGrid cards={rest} memoryPrefix={memoryPrefix} /> : null}
        </>
      )}
    </div>
  )
}
