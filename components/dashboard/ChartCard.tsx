'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useRef } from 'react'

import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { CountTo, countPre, useCountMotion } from '@/components/ui/count-to'
import { cn } from '@/lib/cn'
import { hueColor, seriesColor } from '@/lib/color-code'
import type { ChartData, ChartSegment } from '@/lib/dashboard-cards'

/**
 * The dashboard's chart cards (2026-12-23, Nathan, from Evan's analytics cockpit): Production progress (a thin ring with the share
 * finished, and one soft bar per stage of the job board) and Work distribution (a donut by division with a legend). Every count
 * comes from the server; this file only draws. Tap a stage, a slice or a legend row: the jobs (and visits) behind it open in a
 * sheet, each linking to its record. The open sheet is in the URL (`open=<card>.<segment>`), so Back from a job lands here with
 * it still open. Color follows meaning (lib/color-code.ts, set on the server): a stage wears its status color, a division its trade's
 * color, the ring the one chart gold (as the goal ring and the rep and price bars). Every word and number stays ink.
 */
const segmentColor = (s: ChartSegment, i: number) => s.color ?? seriesColor(i)
const RING_COLOR = hueColor('gold')
const TRACK_COLOR = 'var(--ui-inset, #f6f5f2)'

/** The donut's arcs in order, starting at 12 o'clock: one per segment with a count. Pure (tested). */
export function donutArcs(counts: readonly number[], circumference: number): Array<{ index: number; dash: number; offset: number }> {
  const total = counts.reduce((t, n) => t + Math.max(0, n), 0)
  if (total === 0) return []
  let at = 0
  const out: Array<{ index: number; dash: number; offset: number }> = []
  counts.forEach((n, index) => {
    if (n <= 0) return
    const dash = (n / total) * circumference
    out.push({ index, dash, offset: -at })
    at += dash
  })
  return out
}

/** `open=<card key>.<segment id>` read back; null when it names another card. Pure. */
export function openSegmentOf(param: string | null, cardKey: string): string | null {
  if (!param) return null
  const dot = param.indexOf('.')
  return dot > 0 && param.slice(0, dot) === cardKey ? param.slice(dot + 1) : null
}

const R = 64
const C = 2 * Math.PI * R
/** Evan's ring is ~8% of its width thick and his donut ~10%: thin, calm. */
const RING_STROKE = 11
const DONUT_STROKE = 15

function Ring({ share, value, text }: { share: number | null; value: number | null; text: string }) {
  const elRef = useRef<SVGSVGElement>(null)
  const target = share === null ? 0 : Math.max(0, Math.min(1, share))
  const { shown: moving, ready } = useCountMotion(target, { elRef })
  const shown = moving ?? target
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[150px] shrink-0">
      <svg ref={elRef} viewBox="0 0 150 150" className={cn('h-full w-full', countPre(ready))} aria-hidden="true">
        <circle cx="75" cy="75" r={R} fill="none" strokeWidth={RING_STROKE} style={{ stroke: TRACK_COLOR }} />
        {shown > 0 ? <circle cx="75" cy="75" r={R} fill="none" strokeWidth={RING_STROKE} strokeLinecap="round" style={{ stroke: RING_COLOR }} strokeDasharray={`${(C * shown).toFixed(1)} ${C.toFixed(1)}`} transform="rotate(-90 75 75)" /> : null}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-ui-value tabular-nums text-ink">{value === null ? '—' : <CountTo value={value} format="percent" />}</span>
        <span className="mt-1 text-ui-sm text-ink">{text}</span>
      </div>
    </div>
  )
}

function Donut({ segments, total, text, selected, onPick }: { segments: ChartSegment[]; total: number; text: string; selected?: string | null; onPick: (id: string) => void }) {
  const arcs = donutArcs(segments.map((s) => s.count), C)
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[160px] shrink-0">
      <svg viewBox="0 0 150 150" className="h-full w-full -rotate-90" role="img" aria-label={`${total} ${text}: ${segments.filter((s) => s.count > 0).map((s) => `${s.label} ${s.count}`).join(', ')}`}>
        <circle cx="75" cy="75" r={R} fill="none" strokeWidth={DONUT_STROKE} style={{ stroke: TRACK_COLOR }} />
        {arcs.map((a) => (
          <circle
            key={segments[a.index].id}
            cx="75" cy="75" r={R} fill="none" strokeWidth={selected === segments[a.index].id ? DONUT_STROKE + 5 : DONUT_STROKE}
            style={{ stroke: segmentColor(segments[a.index], a.index), cursor: 'pointer' }}
            strokeDasharray={`${a.dash} ${C - a.dash}`} strokeDashoffset={a.offset}
            onClick={() => onPick(segments[a.index].id)}
            data-slice={segments[a.index].id}
          />
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-ui-value tabular-nums text-ink"><CountTo value={total} /></span>
        <span className="mt-1 max-w-[6.5rem] text-ui-sm leading-tight text-ink">{text}</span>
      </div>
    </div>
  )
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function StageBars({ chart, onPick }: { chart: ChartData; onPick: (id: string) => void }) {
  const max = Math.max(1, ...chart.segments.map((s) => s.count))
  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {chart.segments.map((s, i) => (
        <li key={s.id}>
          <button type="button" onClick={() => onPick(s.id)} disabled={s.count === 0} data-segment={s.id}
            className="block min-h-tap w-full rounded-ui px-1 py-1.5 text-left text-ink hover:bg-inset disabled:cursor-default disabled:hover:bg-transparent">
            <span className="mb-1.5 flex items-center justify-between gap-2 text-ui-sm">
              <span className="min-w-0 font-semibold">{s.label}</span>
              <span className="whitespace-nowrap tabular-nums text-ink"><CountTo value={s.count} /> {s.count === 1 ? 'job' : 'jobs'}</span>
            </span>
            <span aria-hidden="true" className="chart-track block h-2 overflow-hidden">
              {s.count > 0 ? <span className="chart-fill block h-full" style={{ width: `${(s.count / max) * 100}%`, background: segmentColor(s, i) }} /> : null}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function Legend({ chart, onPick }: { chart: ChartData; onPick: (id: string) => void }) {
  return (
    <ul className="flex min-w-0 flex-col">
      {chart.segments.map((s, i) => {
        const picked = chart.selected === s.id
        return (
          <li key={s.id} className="border-b border-surface-line last:border-b-0">
            <button type="button" onClick={() => onPick(s.id)} disabled={s.count === 0} aria-current={picked || undefined} data-segment={s.id}
              className="grid min-h-tap w-full grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-3 rounded-ui px-1 py-2 text-left text-ink hover:bg-inset disabled:cursor-default disabled:hover:bg-transparent">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px]" style={{ background: segmentColor(s, i) }} />
              <span className={cn('min-w-0 text-ui-sm', picked ? 'font-bold' : 'font-medium')}>{s.label}{picked ? <span className="sr-only"> (the division picked above)</span> : null}</span>
              <span className="text-ui-sm font-semibold tabular-nums"><CountTo value={s.count} /></span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** The sheet with the records behind one stage or slice. Each row opens its record; the rest are counted, with a link to all. */
function DrillSheet({ chart, segment, onClose }: { chart: ChartData; segment: ChartSegment; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={`${segment.label} · ${plural(segment.count, chart.chart === 'progress' ? 'job' : 'item', chart.chart === 'progress' ? 'jobs' : 'items')}`} description={chart.label} showClose>
        <ul className="divide-y divide-surface-line border-y border-surface-line" data-drill={`${chart.key}.${segment.id}`}>
          {segment.rows.map((r) => (
            <li key={r.id}>
              {r.href ? (
                <Link href={r.href} className="flex min-h-tap items-center justify-between gap-3 py-2.5 text-ink hover:bg-inset">
                  <span className="min-w-0">
                    <span className="block truncate text-ui-base font-semibold">{r.title}</span>
                    {r.detail ? <span className="block text-ui-sm text-ink">{r.detail}</span> : null}
                  </span>
                  <ChevronRight aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-ink-muted" strokeWidth={1.75} />
                </Link>
              ) : (
                <div className="py-2.5 text-ink">
                  <span className="block truncate text-ui-base font-semibold">{r.title}</span>
                  {r.detail ? <span className="block text-ui-sm text-ink">{r.detail}</span> : null}
                </div>
              )}
            </li>
          ))}
        </ul>
        {segment.more > 0 ? (
          <p className="text-ui-sm text-ink">
            {plural(segment.more, 'more is', 'more are')} not listed here.{' '}
            {segment.allHref ? <Link href={segment.allHref} className="inline-flex min-h-tap items-center font-semibold text-ink underline underline-offset-4">See them all on the job board</Link> : null}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export default function ChartCard({ chart }: { chart: ChartData }) {
  const params = useSearchParams()
  const openId = openSegmentOf(params?.get('open') ?? null, chart.key)
  const open = openId ? chart.segments.find((s) => s.id === openId && s.count > 0) ?? null : null
  const setOpen = (id: string | null) => {
    // The URL only remembers the open sheet: history.replaceState, never router.replace (that loads the whole page's numbers again).
    const q = new URLSearchParams(window.location.search)
    if (id) q.set('open', `${chart.key}.${id}`)
    else q.delete('open')
    const s = q.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${s ? `?${s}` : ''}`)
  }

  return (
    <Card role="region" className="p-4 sm:col-span-2 sm:p-5" data-card={chart.key} aria-label={chart.label}>
      <div className="mb-3">
        <h2 className="text-ui-lg font-semibold text-ink">{chart.label}</h2>
        <p className="mt-0.5 text-ui-sm text-ink">{chart.sub}</p>
        {chart.filterNote ? <p className="mt-1 text-ui-sm font-medium text-ink" data-filter-note>{chart.filterNote}</p> : null}
      </div>
      {chart.failed ? (
        <p className="text-ui-sm text-ink">Couldn’t load this card.</p>
      ) : chart.total === 0 ? (
        <p className="rounded-ui bg-inset px-3 py-4 text-ui-base text-ink" data-chart-empty>{chart.empty}</p>
      ) : chart.chart === 'progress' ? (
        <div className="grid grid-cols-1 items-center gap-4 min-[420px]:grid-cols-[minmax(120px,0.75fr)_minmax(0,1fr)] sm:gap-5">
          <div>
            <Ring share={chart.center.share ?? null} value={chart.center.value} text={chart.center.text} />
            {/* What the percent is a share of: the line under the title says which jobs those are. */}
            <p className="mt-2 text-center text-ui-sm text-ink" data-ring-count>{chart.segments.find((s) => s.id === 'complete')?.count ?? 0} of {plural(chart.total, 'job', 'jobs')}</p>
          </div>
          <StageBars chart={chart} onPick={setOpen} />
        </div>
      ) : (
        <div className="grid grid-cols-1 items-center gap-4 min-[420px]:grid-cols-[minmax(125px,0.8fr)_minmax(0,1fr)] sm:gap-5">
          <Donut segments={chart.segments} total={chart.total} text={chart.center.text} selected={chart.selected} onPick={(id) => { const s = chart.segments.find((x) => x.id === id); if (s && s.count > 0) setOpen(id) }} />
          <Legend chart={chart} onPick={setOpen} />
        </div>
      )}
      {open ? <DrillSheet chart={chart} segment={open} onClose={() => setOpen(null)} /> : null}
    </Card>
  )
}
