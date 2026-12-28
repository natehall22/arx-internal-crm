'use client'

import { useState } from 'react'

import { cn } from '@/lib/cn'
import { compact } from '@/components/reports/format'
import { NEGATIVE_COLOR, ReportBars, barColor, type BarRow, type BarSeries } from '@/components/reports/ReportBars'

/** A clean step for about four gridlines: 1, 2, 2.5 or 5 times a power of ten. */
export function niceStep(range: number, whole = false): number {
  const raw = (range || 1) / 4
  const pow = Math.pow(10, Math.max(whole ? 0 : -9, Math.floor(Math.log10(raw))))
  return ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw && (!whole || Number.isInteger(m * pow))) ?? 10) * pow
}

/**
 * Change over time: one column (or a pair) per month or week, read left to right. The line above the chart reads out the column
 * pointed at, tapped or tabbed to (the latest one until then). A click on the column being read out (or "See records") opens it.
 */
export function ReportColumns({ rows, series, axis, short, onPick, whole = false, target }: {
  rows: BarRow[]
  series: BarSeries[]
  axis: (n: number) => string
  /** The label under a column; a "\n" makes a second line. */
  short: (key: string) => string
  onPick?: (key: string) => void
  /** Counts: the axis steps are whole numbers. */
  whole?: boolean
  /** A line across the chart with its name (the goal): the scale always reaches it. */
  target?: { value: number; label: string }
}) {
  const [at, setAt] = useState<string | null>(null)
  const all = [...rows.flatMap((r) => r.values), ...(target ? [target.value] : [])]
  const step = niceStep(Math.max(0, ...all) - Math.min(0, ...all), whole)
  const top = Math.ceil(Math.max(0, ...all) / step) * step
  const bottom = Math.floor(Math.min(0, ...all) / step) * step
  const span = top - bottom || step
  const ticks = Array.from({ length: Math.round(span / step) + 1 }, (_, i) => bottom + i * step)
  const pos = (v: number) => ((v - bottom) / span) * 100
  const shown = rows.find((r) => r.key === at) ?? rows[rows.length - 1]
  // Every column is named from 640px up (to 13 of them); a phone names fewer, and fewer still of the wider week labels.
  const phoneEvery = rows.length > 8 ? Math.ceil(rows.length / (short(rows[0].key).split('\n')[0].length > 4 ? 4 : 6)) : 1
  const wideEvery = rows.length > 13 ? Math.ceil(rows.length / 12) : 1
  const tall = rows.some((r) => short(r.key).includes('\n'))
  return (
    <div>
      <p className="m-0 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-ui-base text-ink print:hidden" aria-live="polite">
        <strong>{shown.label}</strong>
        {shown.texts.map((t, i) => (
          <span key={i} className="flex items-center gap-1.5 tabular-nums">
            {series.length > 1 ? <><span aria-hidden="true" className="h-3 w-3 rounded-[3px]" style={{ background: barColor(i) }} />{series[i].label}</> : null} {t}
          </span>
        ))}
        {onPick ? <button type="button" onClick={() => onPick(shown.key)} className="ml-auto min-h-[44px] border-0 bg-transparent px-0 text-ui-sm font-semibold text-ink underline">See records</button> : null}
      </p>
      <div className="mt-3 flex gap-2">
        <div aria-hidden="true" className="relative h-48 w-12 shrink-0 text-right text-xs tabular-nums text-ink-muted sm:h-60">
          {ticks.map((t) => <span key={t} className="absolute right-0 translate-y-1/2 whitespace-nowrap" style={{ bottom: `${pos(t)}%` }}>{axis(t)}</span>)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-48 sm:h-60" role="group" aria-label={`Column chart, ${rows.length} periods. The same numbers are in the table below.`}>
            {ticks.map((t) => <span key={t} className={cn('absolute inset-x-0 h-px', t === 0 ? 'bg-gray-400' : 'bg-surface-line')} style={{ bottom: `${pos(t)}%` }} />)}
            {target ? <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-dashed border-ink" style={{ bottom: `${pos(target.value)}%` }}><span className="absolute left-0 bottom-0.5 whitespace-nowrap rounded bg-surface px-1 text-sm font-semibold leading-tight text-ink">{target.label}</span></span> : null}
            <div className="absolute inset-0 flex">
              {rows.map((r) => (
                <button
                  key={r.key} type="button" title={`${r.label}: ${r.texts.join(', ')}`} aria-label={`${r.label}: ${r.texts.join(', ')}`}
                  // A finger has no hover: the first tap reads the column out, the second (or "See records") opens it.
                  onPointerEnter={(e) => { if (e.pointerType === 'mouse') setAt(r.key) }} onKeyUp={() => setAt(r.key)}
                  onClick={() => (at === r.key && onPick ? onPick(r.key) : setAt(r.key))}
                  className={cn('flex h-full min-w-0 flex-1 items-stretch justify-center gap-0.5 rounded border-0 px-px py-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', at === r.key ? 'bg-accent-soft' : 'bg-transparent')}
                >
                  {r.values.map((v, i) => (
                    <span key={i} className="relative block h-full w-full max-w-[24px]">
                      {v !== 0 ? (
                        <span className={cn('absolute inset-x-0 block', v < 0 ? 'rounded-b' : 'rounded-t')} style={{ bottom: `${pos(Math.min(0, v))}%`, height: `max(2px, ${(Math.abs(v) / span) * 100}%)`, background: v < 0 ? NEGATIVE_COLOR : barColor(i) }} />
                      ) : null}
                    </span>
                  ))}
                </button>
              ))}
            </div>
          </div>
          <div aria-hidden="true" className="mt-1.5 flex text-xs text-ink-muted">
            {rows.map((r, i) => (
              <span key={r.key} className={cn('relative min-w-0 flex-1', tall ? 'h-8' : 'h-4')}>
                {(rows.length - 1 - i) % phoneEvery === 0 || (rows.length - 1 - i) % wideEvery === 0 ? (
                  <span className={cn('absolute left-1/2 -translate-x-1/2 whitespace-pre text-center', (rows.length - 1 - i) % phoneEvery === 0 ? 'block' : 'hidden', (rows.length - 1 - i) % wideEvery === 0 ? 'sm:block' : 'sm:hidden')}>{short(r.key)}</span>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The small form for a Reports card: upright columns in time order, each with its amount over it. No buttons (the whole card
 * is the link). Below the zero line grows the warning red.
 */
export function CardColumns({ rows, series, short, money }: { rows: BarRow[]; series: BarSeries[]; short: (key: string) => string; money: boolean }) {
  const all = rows.flatMap((r) => r.values)
  const top = Math.max(0, ...all)
  const bottom = Math.min(0, ...all)
  const span = top - bottom || 1
  if (rows.length === 1) return <ReportBars stacked rows={rows} series={series} />
  return (
    <ul className="m-0 mt-2 flex list-none gap-1 p-0">
      {rows.map((r) => (
        <li key={r.key} className="flex min-w-0 flex-1 flex-col items-center text-center">
          <span className="sr-only">{r.label}: {r.texts.map((t, i) => (series.length > 1 ? `${series[i].label} ${t}` : t)).join(', ')}</span>
          <span aria-hidden="true" className="flex w-full flex-col text-xs tabular-nums leading-tight text-ink sm:text-ui-sm">
            {r.values.map((v, i) => <span key={i} className={cn('whitespace-nowrap', i === 0 ? 'font-semibold' : '')}>{compact(v, money)}</span>)}
          </span>
          <span aria-hidden="true" className="relative mt-1 flex h-24 w-full items-stretch justify-center gap-0.5 border-b border-surface-line">
            {r.values.map((v, i) => (
              <span key={i} className="relative block h-full w-full max-w-[24px]">
                {v !== 0 ? <span className={cn('absolute inset-x-0 block', v < 0 ? 'rounded-b' : 'rounded-t')} style={{ bottom: `${((Math.min(0, v) - bottom) / span) * 100}%`, height: `max(3px, ${(Math.abs(v) / span) * 100}%)`, background: v < 0 ? NEGATIVE_COLOR : barColor(i) }} /> : null}
              </span>
            ))}
          </span>
          <span aria-hidden="true" className="mt-1 whitespace-pre text-xs text-ink-muted">{short(r.key)}</span>
        </li>
      ))}
    </ul>
  )
}
