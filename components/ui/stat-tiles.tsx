import Link from 'next/link'

import { cn } from '@/lib/cn'

export type StatTone = 'neutral' | 'good' | 'warn' | 'bad'
export type StatTile = {
  label: string
  /** null = the number could not be loaded: shows "—" (never a false 0) with "Couldn't load" as its title. */
  value: string | number | null
  /** Makes the whole tile a tap target to the list behind the number. */
  href?: string
  hint?: string
  tone?: StatTone
  trend?: { dir: 'up' | 'down'; text: string }
}

const VALUE_TONE: Record<StatTone, string> = { neutral: 'text-ink', good: 'text-green-800', warn: 'text-amber-900', bad: 'text-red-800' }

/**
 * The ONE number-tile row (Today, Dashboard, Billing, the Customer File overview): 2 across on a phone, at most 4 across from sm up.
 * Every tile is a real number from an existing loader; give it an `href` and it is a tap target to the list behind it.
 * (Promoted from Today's KpiTiles; the old per-screen Tile/Kpi/Stat copies move onto this as their screens are restyled.)
 */
export function StatTiles({ tiles, className }: { tiles: StatTile[]; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-3 sm:grid-cols-4', className)}>
      {tiles.map((t) => {
        const body = (
          <div className={cn('h-full rounded-ui border border-surface-line bg-surface p-3', t.href && 'hover:bg-surface-subtle')} title={t.value === null ? 'Couldn’t load' : undefined}>
            <p className="text-ui-sm text-ink-muted">{t.label}</p>
            <p className={cn('break-words text-ui-xl font-bold tabular-nums', VALUE_TONE[t.tone ?? 'neutral'])}>{t.value === null ? '—' : t.value}</p>
            {t.trend ? <p className="text-ui-sm font-semibold text-ink">{t.trend.dir === 'up' ? '▲' : '▼'} {t.trend.text}</p> : null}
            {t.hint ? <p className="text-ui-sm text-ink-muted">{t.hint}</p> : null}
          </div>
        )
        return t.href ? (
          <Link key={t.label} href={t.href} className="block min-h-tap rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600">{body}</Link>
        ) : (
          <div key={t.label}>{body}</div>
        )
      })}
    </div>
  )
}
