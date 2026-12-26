'use client'

import { useState } from 'react'

import { cn } from '@/lib/cn'
import { NEGATIVE_COLOR, barColor, type BarRow, type BarSeries } from '@/components/reports/ReportBars'

/** A clean step for about four gridlines: 1, 2, 2.5 or 5 times a power of ten. */
export function niceStep(range: number): number {
  const raw = (range || 1) / 4
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  return ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow
}

/**
 * Change over time: one column (or a pair) per month or week, read left to right. The line above the chart reads out the column
 * pointed at or tapped (the latest one until then); every number is also in the table under the chart.
 */
export function ReportColumns({ rows, series, axis, short }: { rows: BarRow[]; series: BarSeries[]; axis: (n: number) => string; short: (key: string) => string }) {
  const [at, setAt] = useState<string | null>(null)
  const all = rows.flatMap((r) => r.values)
  const step = niceStep(Math.max(0, ...all) - Math.min(0, ...all))
  const top = Math.ceil(Math.max(0, ...all) / step) * step
  const bottom = Math.floor(Math.min(0, ...all) / step) * step
  const span = top - bottom || step
  const ticks = Array.from({ length: Math.round(span / step) + 1 }, (_, i) => bottom + i * step)
  const pos = (v: number) => ((v - bottom) / span) * 100
  const shown = rows.find((r) => r.key === at) ?? rows[rows.length - 1]
  const every = rows.length > 8 ? Math.ceil(rows.length / 6) : 1
  return (
    <div>
      <p className="m-0 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-ui-base text-ink print:hidden" aria-live="polite">
        <strong>{shown.label}</strong>
        {shown.texts.map((t, i) => (
          <span key={i} className="flex items-center gap-1.5 tabular-nums">
            {series.length > 1 ? <><span aria-hidden="true" className="h-3 w-3 rounded-[3px]" style={{ background: barColor(i) }} />{series[i].label}</> : null} {t}
          </span>
        ))}
      </p>
      <div className="mt-3 flex gap-2">
        <div aria-hidden="true" className="relative h-48 w-12 shrink-0 text-right text-xs tabular-nums text-ink-muted sm:h-60">
          {ticks.map((t) => <span key={t} className="absolute right-0 translate-y-1/2 whitespace-nowrap" style={{ bottom: `${pos(t)}%` }}>{axis(t)}</span>)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-48 sm:h-60" role="img" aria-label={`Column chart, ${rows.length} periods. The same numbers are in the table below.`}>
            {ticks.map((t) => <span key={t} className={cn('absolute inset-x-0 h-px', t === 0 ? 'bg-gray-400' : 'bg-surface-line')} style={{ bottom: `${pos(t)}%` }} />)}
            <div className="absolute inset-0 flex">
              {rows.map((r) => (
                <div key={r.key} onPointerEnter={() => setAt(r.key)} onClick={() => setAt(r.key)} title={`${r.label}: ${r.texts.join(', ')}`} className={cn('flex min-w-0 flex-1 justify-center gap-0.5 rounded px-px', at === r.key && 'bg-inset/60')}>
                  {r.values.map((v, i) => (
                    <span key={i} className="relative block h-full w-full max-w-[24px]">
                      {v !== 0 ? (
                        <span className={cn('absolute inset-x-0 block', v < 0 ? 'rounded-b' : 'rounded-t')} style={{ bottom: `${pos(Math.min(0, v))}%`, height: `max(2px, ${(Math.abs(v) / span) * 100}%)`, background: v < 0 ? NEGATIVE_COLOR : barColor(i) }} />
                      ) : null}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div aria-hidden="true" className="mt-1.5 flex text-xs text-ink-muted">
            {rows.map((r, i) => (
              <span key={r.key} className="relative h-4 min-w-0 flex-1">
                {(rows.length - 1 - i) % every === 0 ? <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{short(r.key)}</span> : null}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
