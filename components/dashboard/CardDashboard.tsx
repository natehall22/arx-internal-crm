import Link from 'next/link'

import CardGrid, { TileNumber } from '@/components/dashboard/CardGrid'
import { Button } from '@/components/ui/button'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { HomeHeader, type HomeTop } from '@/components/home/HomeHeader'
import { HomeShortcuts } from '@/components/home/HomeShortcuts'
import { emptyFor, withStarts } from '@/lib/home-actions'
import { formatCardValue, splitTickers, type CardData, type TileData } from '@/lib/dashboard-cards'
import type { UiTone } from '@/lib/company-look'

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
  const hint = t.unavailable && t.value === null ? t.unavailable : t.sub
  return {
    key: t.key,
    label: t.label,
    value: t.value === null ? null : formatCardValue(t.display, t.value),
    // The number counts up from 0 on every open (the text above is what it ends on).
    ...(t.value !== null ? { valueNode: <TileNumber t={t} /> } : {}),
    icon: t.display === 'money' ? 'money' : 'count',
    ...(t.spark ? { spark: t.spark } : {}),
    ...(t.previous !== undefined && t.value !== null ? { compare: { current: t.value, previous: t.previous, vs: t.vs ?? '' } } : {}),
    // "Nothing to measure yet" is said in words, never a lone dash (a failed read has no `unavailable` and stays a dash).
    ...(t.value === null && t.unavailable ? { empty: { text: t.unavailable } } : emptyFor(t.key, t.value, t.previous) ? { empty: emptyFor(t.key, t.value, t.previous) } : {}),
    hint: t.goal !== null && t.value !== null ? `${hint ? `${hint} · ` : ''}Goal ${formatCardValue(t.display, t.goal)}` : hint,
    tone: t.goal !== null && t.value !== null && t.value >= t.goal ? 'good' : undefined,
  }
}

export default function CardDashboard({ firstName, cards, canEdit, emptyStart = false, tone = 'plain', home }: { home?: HomeTop; firstName: string; cards: CardData[]; canEdit: boolean; emptyStart?: boolean; /** The company's look (lib/company-look.ts). */ tone?: UiTone }) {
  const { tickers, rest } = splitTickers(cards)
  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8">
      {home ? (
        <HomeHeader home={home} className="mb-4" actions={canEdit ? <Button asChild variant="secondary"><Link href="/admin/dashboard-settings">Customize cards</Link></Button> : null} />
      ) : (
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
      )}
      {emptyStart ? (
        <EmptyStart />
      ) : cards.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 text-gray-800">
          There are no dashboard cards for your role yet.{canEdit ? ' Add some in Settings → Dashboard settings.' : ''}
        </div>
      ) : (
        <>
          {tickers.length > 0 ? <section aria-label="This week" className="mb-4 sm:mb-6"><StatTiles tiles={withStarts(tickers.map((t) => tickerTile(t)), home?.quickCreate)} /></section> : null}
          {home ? <HomeShortcuts items={home.shortcuts} className="mb-4 sm:mb-6" /> : null}
          {rest.length > 0 ? <CardGrid cards={rest} tone={tone} /> : null}
        </>
      )}
    </div>
  )
}
