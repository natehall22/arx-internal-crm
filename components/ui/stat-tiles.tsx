import Link from 'next/link'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'
import { CountTo } from '@/components/ui/count-to'
import { HomeIcon } from '@/components/home/HomeIcon'
import { Sparkline } from '@/components/ui/sparkline'
import { computeStatChange } from '@/lib/stat-change'

export type StatTone = 'neutral' | 'good' | 'warn' | 'bad'
type StatTileBase = {
  /** Stable React key when two tiles could share a label (defaults to position + label). */
  key?: string
  label: string
  /** Drawn in place of `value` when given (a counting number, components/ui/count-to.tsx); `value` still decides "—" and the change line. */
  valueNode?: ReactNode
  /** Makes the whole tile a tap target to the list behind the number. */
  href?: string
  hint?: string
  tone?: StatTone
  /** Home screens: a tinted icon chip beside the label (components/home/HomeIcon.tsx). */
  icon?: string
  /** Home screens: the running total this period, one point per day. */
  spark?: number[]
  /** Home screens: nothing to count yet — this line (and the action that starts it) replaces the "$0". `value` stays the true number. */
  empty?: { text: string; cta?: string; start?: 'lead' | 'quote' | 'visit' }
  trend?: { dir: 'up' | 'down'; text: string }
  /** The ticker: this period's number against the previous equal period (same loader, earlier window). Needs a numeric `current`. previous null/undefined = no arrow. */
  compare?: { current: number | null; previous: number | null | undefined; vs: string; lowerIsBetter?: boolean }
}
/**
 * `money: true` = dollars: `value` MUST be the formatted text (a raw number is a type error), and the tile is never counted or
 * counted on open. Any other number is a plain count that moves. null = the number could not be loaded: "—" (never a false 0).
 */
export type StatTile = StatTileBase &
  (
    | { money: true; value: string | null }
    | { money?: false; value: string | number | null }
  )

const CHANGE_TONE = { good: 'text-green-800', bad: 'text-red-800', none: 'text-ink' } as const
const ARROW = { up: '▲', down: '▼', flat: '' } as const

const VALUE_TONE: Record<StatTone, string> = { neutral: 'text-ink', good: 'text-green-800', warn: 'text-amber-900', bad: 'text-red-800' }

/**
 * The ONE number-tile row (Today, Dashboard, Billing, the Customer File overview): 2 across on a phone, at most 4 across from sm up.
 * Every tile is a real number from an existing loader; give it an `href` and it is a tap target to the list behind it.
 * A tile whose `value` is a plain NUMBER (a count) moves: it counts up from 0 every time the page opens, and from the old number to the
 * new one when it changes while the page is open. Money and text arrive as formatted strings, so they are drawn as written, never counted on open.
 * (Promoted from Today's KpiTiles; the old per-screen Tile/Kpi/Stat copies move onto this as their screens are restyled.)
 */
export function StatTiles({ tiles, className, compact = false }: { tiles: StatTile[]; className?: string; /** Tighter padding and a smaller number; every line (change, hint) is kept. */ compact?: boolean; }) {
  return (
    <div className={cn(compact ? 'grid grid-cols-2 gap-2 sm:grid-cols-4' : 'grid grid-cols-2 gap-3 sm:grid-cols-4', className)}>
      {tiles.map((t, i) => {
        const key = t.key ?? `${i}-${t.label}`
        // A number that could not load shows no change line either (an arrow beside "—" would be a made-up claim).
        const change = t.compare && t.value !== null ? computeStatChange(t.compare.current, t.compare.previous, { vs: t.compare.vs, lowerIsBetter: t.compare.lowerIsBetter }) : null
        const body = (
          <div className={cn('look-stat', compact ? 'h-full rounded-ui border border-surface-line bg-surface px-3 py-2' : 'h-full rounded-ui border border-surface-line bg-surface p-3', t.href && 'hover:bg-surface-subtle')} title={t.value === null ? 'Couldn’t load' : undefined}>
            {t.icon ? (
              <div className="flex items-start justify-between gap-2">
                <p className="look-stat-label text-ui-sm text-ink-muted">{t.label}</p>
                <HomeIcon name={t.icon} small />
              </div>
            ) : (
              <p className="look-stat-label text-ui-sm text-ink-muted">{t.label}</p>
            )}
            {t.empty ? (
              <>
                <p className="mt-1 text-ui-base font-semibold text-ink">{t.empty.text}</p>
                {t.empty.cta ? <p className="mt-1 text-ui-sm font-bold text-brand-800 underline">{t.empty.cta}</p> : null}
              </>
            ) : (
              <>
                <p className={cn(compact ? 'break-words text-ui-lg font-bold tabular-nums' : 'break-words text-ui-xl font-bold tabular-nums', VALUE_TONE[t.tone ?? 'neutral'], (t.tone ?? 'neutral') === 'neutral' && 'look-stat-value')}>{t.value === null ? '—' : t.valueNode ?? (typeof t.value === 'number' && !t.money ? <CountTo value={t.value} /> : t.value)}</p>
                {change ? (
                  <p data-testid="ticker-change" className={cn('text-ui-sm font-semibold', CHANGE_TONE[change.good === null ? 'none' : change.good ? 'good' : 'bad'])}>
                    {ARROW[change.dir]}{change.dir === 'flat' ? '' : ' '}{change.text}
                    {change.dir !== 'flat' ? <span className="sr-only">{change.good ? ' (better)' : ' (worse)'}</span> : null}
                  </p>
                ) : null}
                {t.trend ? <p className="text-ui-sm font-semibold text-ink">{t.trend.dir === 'up' ? '▲' : '▼'} {t.trend.text}</p> : null}
                {t.hint ? <p className="text-ui-sm text-ink-muted">{t.hint}</p> : null}
                {t.spark && t.value !== null ? <Sparkline values={t.spark} /> : null}
              </>
            )}
          </div>
        )
        return t.href ? (
          <Link key={key} href={t.href} className="block min-h-tap rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600">{body}</Link>
        ) : (
          <div key={key}>{body}</div>
        )
      })}
    </div>
  )
}
