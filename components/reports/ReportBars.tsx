'use client'

import { cn } from '@/lib/cn'
import { hueColor, seriesColor } from '@/lib/color-code'

/**
 * The ONE report bar chart (Reports cards and the open report). One or two series on one scale, every bar labelled with its
 * number. Values below zero grow left of a zero line in the warning red (and carry their minus sign).
 */
export type BarSeries = { label: string }
export type BarRow = {
  key: string; label: string; values: number[]; texts: string[]; note?: string
  /** Up or down against the earlier period, under the amount. */
  change?: { text: string; good: boolean | null }
  /** Stands out as a problem (money more than 90 days old). */
  alert?: boolean
}

export const barColor = (i: number) => seriesColor([0, 3, 2][i] ?? 3)
export const NEGATIVE_COLOR = hueColor('red')

export function ChartLegend({ series }: { series: BarSeries[] }) {
  if (series.length < 2) return null
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-ui-sm text-ink" aria-label="Legend">
      {series.map((s, i) => (
        <li key={s.label} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 rounded-[3px]" style={{ background: barColor(i) }} />
          {s.label}
        </li>
      ))}
    </ul>
  )
}

export function ReportBars({ rows, series, onPick, stacked = false, limit, showAll = false, wideNames = false }: {
  rows: BarRow[]
  series: BarSeries[]
  onPick?: (key: string) => void
  /** Label over the bar at every width (narrow cards); else one line per row from 640px. */
  stacked?: boolean
  /** Rows past this are left off the screen until `showAll` (they still print). */
  limit?: number
  showAll?: boolean
  /** Long names (builders): a 240px name column. */
  wideNames?: boolean
}) {
  const all = rows.flatMap((r) => r.values)
  const max = Math.max(0, ...all)
  const min = Math.min(0, ...all)
  const span = max - min || 1
  const zero = (-min / span) * 100
  const paired = series.length > 1
  return (
    <div className="flex flex-col">
      {rows.map((r, at) => {
        const body = rows.length === 1 ? (
          // One category has nothing to be compared with: the number and its name, no bar.
          <span className="flex w-full flex-col py-1">
            <span className={cn('break-words text-ui-sm', r.alert ? 'font-bold text-red-800' : 'font-medium text-ink')}>{r.label}</span>
            <span className="flex flex-wrap gap-x-6 gap-y-1">
              {r.texts.map((t, i) => t === '' ? null : (
                <span key={i} className="flex flex-col">
                  <span className={cn('text-[1.75rem] font-semibold leading-9 tabular-nums', r.alert || r.values[i] < 0 ? 'text-red-800' : 'text-ink')}>{t}</span>
                  {paired ? <span className="text-ui-sm text-ink-muted">{series[i].label}</span> : null}
                </span>
              ))}
            </span>
            {r.change ? <span className={cn('text-ui-sm font-semibold', r.change.good === null ? 'text-ink' : r.change.good ? 'text-green-800' : 'text-red-800')}>{r.change.text}</span> : null}
            {r.note ? <span className="text-ui-sm text-ink-muted">{r.note}</span> : null}
          </span>
        ) : (
          <span className={cn('grid w-full items-center gap-x-3 gap-y-1', stacked ? 'grid-cols-[minmax(0,1fr)_auto]' : cn('grid-cols-[minmax(0,1fr)_auto]', wideNames ? 'sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto]' : 'sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]'))}>
            <span className={cn('min-w-0 break-words text-ui-sm', r.alert ? 'font-bold text-red-800' : 'font-medium text-ink')}>{r.label}</span>
            <span className={cn('text-right text-ui-sm tabular-nums', r.alert ? 'font-bold text-red-800' : 'text-ink', stacked ? '' : 'sm:order-3 sm:min-w-[7rem]')}>
              {r.texts.map((t, i) => t === '' ? null : (
                <span key={i} className={cn('block whitespace-nowrap', i === 0 && 'font-semibold')}>{paired ? <span className="sr-only">{series[i].label} </span> : null}{t}</span>
              ))}
              {r.change ? <span className={cn('block whitespace-nowrap font-semibold', r.change.good === null ? 'text-ink' : r.change.good ? 'text-green-800' : 'text-red-800')}>{r.change.text}</span> : null}
            </span>
            <span aria-hidden="true" className={cn('relative col-span-2 flex flex-col gap-0.5', !stacked && 'sm:order-2 sm:col-span-1')}>
              {r.values.map((v, i) => (
                <span key={i} className={cn('relative block', paired ? 'h-2' : 'h-2.5')}>
                  {v !== 0 ? (
                    <span
                      className={cn('absolute inset-y-0 block', v < 0 ? 'rounded-l' : 'rounded-r')}
                      style={{ left: `${v < 0 ? zero - (-v / span) * 100 : zero}%`, width: `max(3px, ${(Math.abs(v) / span) * 100}%)`, background: v < 0 || r.alert ? NEGATIVE_COLOR : barColor(i) }}
                    />
                  ) : null}
                </span>
              ))}
              <span className="absolute -bottom-0.5 -top-0.5 w-px bg-gray-400" style={{ left: `${zero}%` }} />
            </span>
            {r.note ? <span className="col-span-full text-ui-sm text-ink-muted sm:order-4">{r.note}</span> : null}
          </span>
        )
        const hidden = limit !== undefined && !showAll && at >= limit
        const cls = cn('min-h-[44px] w-full items-center border-0 border-b border-surface-line bg-transparent px-1 py-1.5 text-left last:border-b-0 break-inside-avoid', hidden ? 'hidden print:flex' : 'flex')
        return onPick ? (
          <button key={r.key} type="button" onClick={() => onPick(r.key)} className={cn(cls, 'hover:bg-inset focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent')}>{body}</button>
        ) : (
          <div key={r.key} className={cls}>{body}</div>
        )
      })}
    </div>
  )
}
