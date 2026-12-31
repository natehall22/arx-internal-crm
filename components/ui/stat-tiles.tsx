'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'
import { CountTo } from '@/components/ui/count-to'
import { HomeIcon } from '@/components/home/HomeIcon'
import { Sparkline } from '@/components/ui/sparkline'
import { computeStatChange } from '@/lib/stat-change'
import { hueColor } from '@/lib/color-code'
import { openInPanel } from '@/components/ui/side-panel'
import { LateWords } from '@/components/ui/late-words'
import { TINT_ORDER, boxMeaning, boxTint, type Meaning, type TintName } from '@/lib/company-look'
import { Named, useBoxColors } from '@/components/ui/box-symbol'

export type StatTone = 'neutral' | 'good' | 'warn' | 'bad'
type StatTileBase = {
  /** Stable React key when two tiles could share a label (defaults to position + label). */
  key?: string
  label: string
  /** Drawn in place of `value` when given (a counting number, components/ui/count-to.tsx); `value` still decides "—" and the change line. */
  valueNode?: ReactNode
  /** Makes the whole tile a tap target to the list behind the number. */
  href?: string
  /** Makes the tile a filter of the list on the same page; `selected` = that filter is on. A row with one of these is a filter row. */
  onClick?: () => void
  selected?: boolean
  /** Filter tiles, phone: place in the swiping row when it differs from the computer's. */
  phoneOrder?: number
  /** Filter tiles, computer only: a small graph beside the number (MiniBars); the tile gets twice the width. */
  extra?: ReactNode
  hint?: string
  /** Plain tiles: drawn in place of `hint` when part of it needs its own style. */
  hintNode?: ReactNode
  /** Filter tiles: the hint is a number people need, so a phone shows it too. */
  keepHint?: boolean
  /** The hint in fewer words for a phone (home tiles). */
  shortHint?: string
  tone?: StatTone
  /** The box's color when its name and tone do not say it (lib/company-look.ts `tintFor`). */
  tint?: TintName
  /** Home screens: a tinted icon chip beside the label (components/home/HomeIcon.tsx). */
  icon?: string
  /** Home screens: the running total this period, one point per day. */
  spark?: number[]
  /** A name short enough for a small phone (home tiles under 640px, filter tiles under 1024px) in place of `label`. */
  shortLabel?: string
  /** Home screens: the number against its target, both shares of 1 (Gross margin). */
  bullet?: { share: number; target: number }
  /** Home screens: nothing to count yet — this line (and the action that starts it) replaces the "$0". `value` stays the true number. */
  empty?: { text: string; cta?: string; start?: 'lead' | 'quote' | 'visit' }
  trend?: { dir: 'up' | 'down'; text: string }
  /** The ticker: this period's number against the previous equal period (same loader, earlier window). Needs a numeric `current`. previous null/undefined = no arrow. */
  compare?: { current: number | null; previous: number | null | undefined; vs: string; lowerIsBetter?: boolean; /** "Up 12% vs …" in words, no arrow. */ words?: boolean; /** Neither good nor bad: plain ink. */ neutral?: boolean; /** "10 more than last week" (`vs` = "last week"): a count, not a percentage, in plain ink. */ count?: boolean }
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
/** Home tiles say the comparison in one short line. */
const shortVs = (vs: string) => vs.replace('vs same days last week', 'vs last wk')

/** The number against its target: a bar to the number, a tick at the target. */
function Bullet({ share, target }: { share: number; target: number }) {
  const top = Math.max(0.5, share, target * 1.25)
  const at = (v: number) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`
  return (
    <div aria-hidden="true" data-testid="bullet" className="home-track relative mt-2 h-3 w-full">
      <div className={cn('h-full', share >= target ? 'home-fill-good' : 'home-fill-warn')} style={{ width: at(share) }} />
      <div className="home-target absolute -bottom-1 -top-1 w-0.5" style={{ left: at(target) }} />
    </div>
  )
}

const VALUE_TONE: Record<StatTone, string> = { neutral: 'text-ink', good: 'text-green-800', warn: 'text-amber-900', bad: 'text-red-800' }

/** A tile's box color: said, else what it means, else its turn. */
const tileTint = (t: StatTile, i: number, soft: boolean): TintName => t.tint ?? boxTint(t.label, t.value, t.tone, soft) ?? (soft ? 'stone' : TINT_ORDER[i % TINT_ORDER.length])

/** The symbol before a tile's name (category colors on). Zero late is calm: the same symbol, no red. */
const tileMeaning = (t: StatTile): Meaning | null => boxMeaning(t.label, t.value, t.tone, true)
const calmTile = (t: StatTile) => /^\$?0(\.0+)?%?$/.test(String(t.value))

/** A filter tile is a button; one with an `href` is also a real link (open in a new tab, copy), and a plain click filters in place. */
function TileControl({ tile: t, className, children }: { tile: StatTile; className: string; children: ReactNode }) {
  if (t.href) {
    return (
      <Link href={t.href} onClick={t.onClick ? openInPanel(t.onClick) : undefined} aria-current={t.selected ? 'true' : undefined} title={t.hint} className={className}>
        {children}
      </Link>
    )
  }
  return <button type="button" onClick={t.onClick} aria-pressed={t.selected === true} title={t.hint} className={className}>{children}</button>
}

/** A filter tile's change against last week, on its own short line. */
function TileChange({ tile: t }: { tile: StatTile }) {
  const change = t.compare && t.value !== null ? computeStatChange(t.compare.current, t.compare.previous, { vs: t.compare.count ? t.compare.vs : shortVs(t.compare.vs), lowerIsBetter: t.compare.lowerIsBetter, count: t.compare.count }) : null
  if (!change) return null
  return (
    <span data-testid="ticker-change" className={cn('block text-ui-sm font-semibold', !t.compare?.count && 'whitespace-nowrap', CHANGE_TONE[change.good === null ? 'none' : change.good ? 'good' : 'bad'])}>
      {t.compare?.count ? '' : ARROW[change.dir]}{change.dir === 'flat' || t.compare?.count ? '' : ' '}{change.text}
      {change.good !== null ? <span className="sr-only">{change.good ? ' (better)' : ' (worse)'}</span> : null}
    </span>
  )
}

/**
 * A row has ONE number size. If any amount in it is as long as "$1,230,684", the whole row steps down together where tiles are
 * narrow, so no amount breaks across two lines and no tile reads bigger than its neighbour.
 */
const isAmount = (v: StatTile['value']) => typeof v === 'string' && /^[-$\d,.]+\+?$/.test(v)
/** The longest amount in the row, in characters; 0 = no amounts. `.tile-fit` (globals.css) sizes the whole row to it. */
const amountChars = (tiles: StatTile[]) => Math.max(0, ...tiles.map((t) => (isAmount(t.value) ? String(t.value).length : 0)))
/** The one row size for amounts where tiles are narrow: a tile can be about 106px for its number. Used by the small laptop row and by phones. */
const rowSizeVar = (chars: number): Record<string, string> => (chars ? { '--row-size': `${Math.min(28, Math.floor(106 / (chars * 0.62)))}px` } : {})
const hasLongValue = (tiles: StatTile[]) => tiles.some((t) => isAmount(t.value) && String(t.value).length > 8)

/**
 * Both rows fit the width they HAVE, not the window's: a side menu and the record panel take most of a computer screen. `.stat-wrap`
 * is the measured box; the narrow layouts are in app/globals.css.
 *
 * The filter form of the row (Jobs): the home card look, one row across on a computer with a hint and icon; on a phone one row of
 * small name-over-number tiles that swipes sideways, so the list below starts high up. The tile that is on has a gold edge and fill.
 */
function FilterTiles({ tiles, className, fill, phoneGrid }: { tiles: StatTile[]; className?: string; fill?: boolean; phoneGrid?: boolean }) {
  const soft = useBoxColors()
  const long = hasLongValue(tiles)
  // Under 1400px a tile can be 8rem: the row takes the size at which its longest amount fits.
  const chars = amountChars(tiles)
  const rowSize = rowSizeVar(chars)
  return (
    <div className="stat-wrap">
    <div data-testid="filter-tiles" data-extra={tiles.some((t) => t.extra) || undefined} data-count={tiles.length} className={cn('filter-row -mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-3 pt-0.5 -mb-2.5 sm:-mx-6 sm:scroll-px-6 sm:px-6 lg:mx-0 lg:gap-3 lg:overflow-visible lg:px-0', phoneGrid && 'max-sm:mx-0 max-sm:mb-0 max-sm:grid max-sm:grid-cols-2 max-sm:overflow-visible max-sm:px-0 max-sm:pb-0 max-sm:[&>*]:min-w-0 max-sm:[&_button]:px-2.5 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2', className)}>
      {tiles.map((t, i) => (
        <div key={t.key ?? `${i}-${t.label}`} data-tint={tileTint(t, i, soft)} style={{ '--phone-order': t.phoneOrder ?? i, ...rowSize } as React.CSSProperties} className={cn('look-stat look-plain home-card flex min-w-[7.5rem] shrink-0 grow snap-start max-lg:!shadow-none max-lg:[order:var(--phone-order)] lg:min-w-[8rem] lg:flex-1 lg:shrink', tiles.length < 4 && !fill && 'lg:max-w-[16rem]', t.extra && 'filter-extra lg:min-w-0 lg:max-w-[36rem] lg:flex-[2.6]', t.selected && '!border-accent ring-2 ring-accent')}>
          <TileControl tile={t} className={cn('relative flex min-h-tap min-w-0 flex-1 flex-col justify-start rounded-[inherit] px-3 py-1 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none lg:min-h-28 lg:justify-start lg:p-4 lg:max-[1399px]:px-2.5', t.extra && 'lg:flex-none lg:pr-2', t.selected ? 'bg-accent-soft' : 'hover:bg-inset')}>
            {t.icon && !t.extra && !soft ? <span className="absolute right-3 top-3 hidden min-[1400px]:block [&>span]:h-8 [&>span]:w-8"><HomeIcon name={t.icon} /></span> : null}
            <span className={cn('home-label min-w-0 line-clamp-2 lg:max-[1399px]:tracking-tight', t.icon && !t.extra && !soft && 'min-[1400px]:pr-7')}><Named meaning={tileMeaning(t)} calm={calmTile(t)}>{t.shortLabel ? <><span className="lg:hidden">{t.shortLabel}</span><span className="max-lg:hidden">{t.label}</span></> : t.label}</Named></span>
            <span className={cn('home-value whitespace-nowrap', 'max-lg:!text-[1.25rem] max-lg:!leading-7', phoneGrid && chars > 0 && 'max-sm:!text-[length:min(1.25rem,var(--row-size))]', long && 'min-[1400px]:max-2xl:!text-[1.375rem]', chars > 0 && 'lg:max-[1399px]:!text-[length:var(--row-size)]', (t.tone ?? 'neutral') !== 'neutral' && VALUE_TONE[t.tone!])} style={t.tone === 'warn' ? { color: hueColor('amber') } : undefined}>{t.value === null ? '—' : t.valueNode ?? (typeof t.value === 'number' && !t.money ? <CountTo value={t.value} /> : t.value)}</span>
            <TileChange tile={t} />
            {t.hint || t.selected ? <span className={cn('w-full text-ui-sm lg:block', t.keepHint ? 'block break-words' : 'hidden truncate', t.selected ? 'font-semibold text-ink' : 'text-ink-muted')}>{t.selected && !t.keepHint ? 'Showing these' : t.hint}</span> : null}
          </TileControl>
          {t.extra ? <div className="hidden min-w-0 flex-[2.8] items-end py-2 pr-3 lg:flex lg:max-[1399px]:pr-1.5">{t.extra}</div> : null}
        </div>
      ))}
    </div>
    </div>
  )
}


/** `phoneRow`: the same tiles under 640px as one swiping row (in `phoneOrder`), a smaller number that always fits, no extra top margin. */
const PHONE_ROW = 'max-sm:relative max-sm:[&>*]:relative max-sm:-mx-4 max-sm:flex max-sm:gap-2 max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:[&>*]:w-36 max-sm:[&>*]:shrink-0 max-sm:[&_.look-stat]:h-full max-sm:[&_.look-stat]:px-3 max-sm:[&_.look-stat]:py-2 max-sm:[&_.tabular-nums]:!mt-0 max-sm:[&_.tabular-nums]:!text-[length:min(1.25rem,var(--row-size,1.25rem))] max-sm:[&_.tabular-nums]:!leading-7'

/**
 * The ONE number-tile row (Today, Dashboard, Billing, the Customer File overview): 2 across on a phone, at most 4 across from sm up.
 * Every tile is a real number from an existing loader; give it an `href` and it is a tap target to the list behind it.
 * A tile whose `value` is a plain NUMBER (a count) moves: it counts up from 0 every time the page opens, and from the old number to the
 * new one when it changes while the page is open. Money and text arrive as formatted strings, so they are drawn as written, never counted on open.
 * (Promoted from Today's KpiTiles; the old per-screen Tile/Kpi/Stat copies move onto this as their screens are restyled.)
 */
export function StatTiles({ tiles, className, compact = false, fill = false, phoneGrid = false, phoneRow = false, big = false }: { /** With `compact`: a report's totals, in taller tiles with a big number. */ big?: boolean; /** Plain tiles, phone: one row of small tiles that swipes, so the list under them starts high up. */ phoneRow?: boolean; /** Filter tiles: two by two on a phone instead of a row that swipes. */ phoneGrid?: boolean; tiles: StatTile[]; className?: string; /** Tighter padding and a smaller number; every line (change, hint) is kept. */ compact?: boolean; /** Filter tiles: three or fewer share the whole row. */ fill?: boolean }) {
  const soft = useBoxColors()
  // Four filter boxes are a full two by two on a phone, never a row cut at the edge.
  if (tiles.some((t) => t.onClick)) return <FilterTiles tiles={tiles} className={className} fill={fill} phoneGrid={phoneGrid || (tiles.length === 4 && !tiles.some((t) => t.extra))} />
  // The home screens' tiles carry an icon: bigger numbers, one-line changes, up to four across on a wide screen.
  const home = tiles.some((t) => !!t.icon)
  // Three home tiles make one row of three (none left alone); with real numbers a phone is too narrow for that, so it keeps two.
  const trio = home && tiles.length === 3
  const tight = trio && tiles.every((t) => !!t.empty)
  const long = hasLongValue(tiles)
  const dense = compact && !big
  const chars = dense ? 0 : amountChars(tiles)
  /** One number line. With amounts in the row it takes the size at which the longest one fits its tile, at every width. */
  const fitted = (line: React.ReactNode) => (chars ? <div className="tile-fit" style={{ '--fit-chars': chars } as React.CSSProperties}>{line}</div> : line)
  const grid = tight
    ? 'grid grid-cols-3 gap-2 sm:gap-3'
    : home
    ? `grid grid-cols-2 gap-3 ${trio ? 'lg:grid-cols-3' : tiles.length === 2 ? 'lg:grid-cols-2' : 'lg:grid-cols-4'} max-lg:[&>*:last-child:nth-child(odd)]:col-span-2`
    : compact ? 'grid grid-cols-2 gap-2 sm:grid-cols-4'
    // Five are one row only where the longest amount fits in each, three and two below that: never four and a lone one.
    : cn('grid grid-cols-2 gap-3 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2 sm:gap-4', tiles.length === 5 ? 'sm:grid-cols-3 min-[1400px]:grid-cols-5' : long ? 'lg:grid-cols-4' : 'sm:grid-cols-4')
  return (
    <div className="stat-wrap">
    <div data-testid="stat-grid" data-count={tiles.length} className={cn(grid, !tight && 'stat-grid', phoneRow && PHONE_ROW, className)} style={phoneRow ? (rowSizeVar(amountChars(tiles)) as React.CSSProperties) : undefined}>
      {tiles.map((t, i) => {
        const key = t.key ?? `${i}-${t.label}`
        // A number that could not load shows no change line either (an arrow beside "—" would be a made-up claim).
        const change = t.compare && t.value !== null ? computeStatChange(t.compare.current, t.compare.previous, { vs: home ? shortVs(t.compare.vs) : t.compare.vs, lowerIsBetter: t.compare.lowerIsBetter, words: t.compare.words, neutral: t.compare.neutral, count: t.compare.count }) : null
        const label = t.shortLabel ? <><span className="sm:hidden">{t.shortLabel}</span><span className="hidden sm:inline">{t.label}</span></> : t.label
        const changeLine = change ? (
          <p data-testid="ticker-change" className={cn('font-semibold', home && !t.compare?.count && 'whitespace-nowrap', 'text-ui-sm', CHANGE_TONE[change.good === null ? 'none' : change.good ? 'good' : 'bad'])}>
            {t.compare?.words || t.compare?.count ? '' : ARROW[change.dir]}{change.dir === 'flat' || t.compare?.words || t.compare?.count ? '' : ' '}{change.text}
            {change.good !== null ? <span className="sr-only">{change.good ? ' (better)' : ' (worse)'}</span> : null}
          </p>
        ) : null
        const extras = (
          <>
            {t.trend ? <p className="text-ui-sm font-semibold text-ink">{t.trend.dir === 'up' ? '▲' : '▼'} {t.trend.text}</p> : null}
            {t.hint ? <p className="text-ui-sm text-ink-muted">{home && t.shortHint ? <><span className="sm:hidden"><LateWords text={t.shortHint} mark /></span><span className="hidden sm:inline"><LateWords text={t.hint} mark /></span></> : t.hintNode ?? <LateWords text={t.hint} mark />}</p> : null}
          </>
        )
        const body = home ? (
          <div data-tint={tileTint(t, i, soft)} className={cn('look-stat look-plain home-card flex h-full flex-col sm:p-4', tight ? 'p-2' : 'p-3', t.href && 'home-card-link')} title={t.value === null ? t.empty?.text ?? 'Couldn’t load' : undefined}>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-start sm:justify-between">
              <p className="home-label min-w-0"><Named meaning={tileMeaning(t)} calm={calmTile(t)}>{label}</Named></p>
              {t.icon && !soft ? <HomeIcon name={t.icon} /> : null}
            </div>
            {t.empty ? (
              <>
                {fitted(<p className="home-value mt-1">—</p>)}
                <div aria-hidden="true" className="mt-1 border-t-2 border-dashed border-surface-line" />
                {t.empty.cta ? <p className="mt-2 text-ui-sm font-bold text-brand-800 underline">{t.empty.cta}</p> : <p className="mt-2 text-ui-sm font-semibold text-ink">{t.empty.text}</p>}
              </>
            ) : (
              <>
                {fitted(<p className={cn('home-value mt-1', isAmount(t.value) ? 'whitespace-nowrap' : 'break-words', (t.tone ?? 'neutral') !== 'neutral' && VALUE_TONE[t.tone!])}>{t.value === null ? '—' : t.valueNode ?? (typeof t.value === 'number' && !t.money ? <CountTo value={t.value} /> : t.value)}</p>)}
                {changeLine}
                {extras}
                <div className="mt-auto">
                  {t.bullet && t.value !== null ? <Bullet {...t.bullet} /> : null}
                  {t.spark && t.value !== null ? <Sparkline values={t.spark} /> : null}
                </div>
              </>
            )}
          </div>
        ) : (
          <div data-tint={tileTint(t, i, soft)} className={cn('look-stat', dense ? 'h-full rounded-card border border-surface-line bg-surface px-3 py-2' : big ? 'h-full min-h-24 rounded-card border border-surface-line bg-surface px-4 py-3' : 'h-full rounded-card border border-surface-line bg-surface p-4 shadow-card', t.href && 'hover:bg-inset')} style={big ? ({ '--ui-value-size': '2rem' } as React.CSSProperties) : undefined} title={t.value === null ? t.empty?.text ?? 'Couldn’t load' : undefined}>
            <p className="look-stat-label text-ui-sm font-medium text-ink"><Named meaning={tileMeaning(t)} calm={calmTile(t)}>{t.label}</Named></p>
            {t.empty ? <p className={cn('mt-1 text-pretty font-medium text-ink', big ? 'text-ui-lg' : 'text-ui-base')}>{t.empty.text}</p> : fitted(<p className={cn(dense ? 'break-words text-ui-lg font-semibold tabular-nums' : cn('mt-1 text-ui-value tabular-nums', isAmount(t.value) ? 'whitespace-nowrap' : 'break-words'), VALUE_TONE[t.tone ?? 'neutral'], (t.tone ?? 'neutral') === 'neutral' && 'look-stat-value')}>{t.value === null ? '—' : t.valueNode ?? (typeof t.value === 'number' && !t.money ? <CountTo value={t.value} /> : t.value)}</p>)}
            {changeLine}
            {extras}
          </div>
        )
        const order = phoneRow ? ({ '--phone-order': t.phoneOrder ?? i } as React.CSSProperties) : undefined
        return t.href ? (
          <Link key={key} href={t.href} style={order} className={cn('block min-h-tap rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600', phoneRow && 'max-sm:[order:var(--phone-order)]')}>{body}</Link>
        ) : (
          <div key={key} style={order} className={phoneRow ? 'max-sm:[order:var(--phone-order)]' : undefined}>{body}</div>
        )
      })}
    </div>
    </div>
  )
}
