'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useRef } from 'react'

import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { CountTo, countPre, useCountMotion } from '@/components/ui/count-to'
import { cn } from '@/lib/cn'
import { COLLECT_STAGE_SOFT, hueColor, seriesColor } from '@/lib/color-code'
import { Named, useBoxColors } from '@/components/ui/box-symbol'
import type { ChartData, ChartSegment } from '@/lib/dashboard-cards'

/**
 * The dashboard's chart cards (2026-12-23, Nathan, from Evan's analytics cockpit): Production progress (one stacked bar of the open
 * jobs by board stage, and the finished jobs as a plain number) and Work distribution (a donut by division with a legend). Every
 * count comes from the server; this file only draws. Tap a stage, a slice or a legend row: the jobs (and visits) behind it open in a
 * sheet, each linking to its record. The open sheet is in the URL (`open=<card>.<segment>`), so Back from a job lands here with
 * it still open. Color follows meaning (lib/color-code.ts, set on the server): a stage wears its status color, a division its trade's
 * color. Every word and number stays ink.
 */
const segmentColor = (s: ChartSegment, i: number) => s.color ?? seriesColor(i)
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
/** Evan's donut is ~10% of its width thick: thin, calm. */
const DONUT_STROKE = 15

function Donut({ segments, total, text, selected, onPick }: { segments: ChartSegment[]; total: number; text: string; selected?: string | null; onPick: (id: string) => void }) {
  const arcs = donutArcs(segments.map((s) => s.count), C)
  // "41 jobs · 33 visits" does not fit inside the ring: it sits under it.
  const split = text.includes(' · ')
  return (
    <div className="min-w-0">
      <div className="relative mx-auto aspect-square w-full max-w-[160px] shrink-0">
        <svg viewBox="0 0 150 150" className="h-full w-full -rotate-90" role="img" aria-label={`${total}, ${text}: ${segments.filter((s) => s.count > 0).map((s) => `${s.label} ${s.count}`).join(', ')}`}>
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
          {split ? null : <span className="mt-1 max-w-[6.5rem] text-ui-sm leading-tight text-ink">{text}</span>}
        </div>
      </div>
      {split ? <p className="mt-2 text-center text-ui-sm text-ink" data-split>{text}</p> : null}
    </div>
  )
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** One bar, a part per stage that has jobs, each as wide as its share (never narrower than a finger). The legend under it says which. */
function StackedBar({ chart, onPick }: { chart: ChartData; onPick: (id: string) => void }) {
  return (
    <div className="flex w-full gap-0.5" data-stacked-bar>
      {chart.segments.map((s, i) => s.count > 0 ? (
        <button key={s.id} type="button" onClick={() => onPick(s.id)} data-part={s.id} aria-label={`${s.label}: ${plural(s.count, 'job', 'jobs')}`}
          className="group flex min-h-tap min-w-11 basis-0 items-center" style={{ flexGrow: s.count }}>
          <span aria-hidden="true" className={cn('block h-4 w-full group-hover:h-5', i === 0 && 'rounded-l-full', !chart.segments.slice(i + 1).some((x) => x.count > 0) && 'rounded-r-full', !chart.segments.slice(0, i).some((x) => x.count > 0) && 'rounded-l-full')} style={{ background: segmentColor(s, i) }} />
        </button>
      ) : null)}
    </div>
  )
}

function Progress({ chart, onPick }: { chart: ChartData; onPick: (id: string) => void }) {
  const finished = chart.finished
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {chart.total > 0 ? (
        <>
          <p className="flex items-baseline gap-2 text-ink" data-open-count><span className="text-ui-value tabular-nums"><CountTo value={chart.total} /></span><span className="text-ui-sm">{chart.center.text}</span></p>
          <StackedBar chart={chart} onPick={onPick} />
          <Legend chart={chart} onPick={onPick} />
        </>
      ) : <p className="rounded-ui bg-inset px-3 py-4 text-ui-base text-ink">No open jobs.</p>}
      {finished ? (
        <button type="button" onClick={() => onPick(finished.id)} disabled={finished.count === 0} data-segment={finished.id}
          className="flex min-h-tap w-full items-baseline justify-between gap-3 rounded-ui border-t border-surface-line px-1 pt-3 text-left text-ink hover:bg-inset disabled:cursor-default disabled:hover:bg-transparent">
          <span className="text-ui-sm font-medium">{finished.label}</span>
          <span className="text-ui-value tabular-nums"><CountTo value={finished.count} /></span>
        </button>
      ) : null}
    </div>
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
              <span className="text-ui-xl font-semibold tabular-nums"><CountTo value={s.count} /></span>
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

export default function ChartCard({ chart: given }: { chart: ChartData }) {
  const soft = useBoxColors()
  const progress = given.chart === 'progress'
  // Category colors on: the To collect stage is orange here too.
  const chart = soft && progress ? { ...given, segments: given.segments.map((s) => (s.id === 'to_collect' ? { ...s, color: COLLECT_STAGE_SOFT } : s)) } : given
  const params = useSearchParams()
  const openId = openSegmentOf(params?.get('open') ?? null, chart.key)
  const open = openId ? [...chart.segments, ...(chart.finished ? [chart.finished] : [])].find((s) => s.id === openId && s.count > 0) ?? null : null
  const setOpen = (id: string | null) => {
    // The URL only remembers the open sheet: history.replaceState, never router.replace (that loads the whole page's numbers again).
    const q = new URLSearchParams(window.location.search)
    if (id) q.set('open', `${chart.key}.${id}`)
    else q.delete('open')
    const s = q.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${s ? `?${s}` : ''}`)
  }

  return (
    <Card role="region" className="flex flex-col p-4 sm:col-span-2 sm:p-5" data-card={chart.key} data-tint={progress ? 'eucalyptus' : 'none'} data-tint-big={soft && progress ? '' : undefined} aria-label={chart.label}>
      <div className="mb-3">
        <h2 className="text-ui-lg font-semibold text-ink"><Named meaning={progress ? 'progress' : null}>{chart.label}</Named></h2>
        <p className="mt-0.5 text-ui-sm text-ink">{chart.sub}</p>
        {chart.filterNote ? <p className="mt-1 text-ui-sm font-medium text-ink" data-filter-note>{chart.filterNote}</p> : null}
      </div>
      {chart.failed ? (
        <p className="text-ui-sm text-ink">Couldn’t load this card.</p>
      ) : chart.total === 0 && !chart.finished?.count ? (
        <p className="rounded-ui bg-inset px-3 py-4 text-ui-base text-ink" data-chart-empty>{chart.empty}</p>
      ) : chart.chart === 'progress' ? (
        <Progress chart={chart} onPick={setOpen} />
      ) : (
        <div className="my-auto grid grid-cols-1 items-center gap-4 min-[420px]:grid-cols-[minmax(125px,0.8fr)_minmax(0,1fr)] sm:gap-5">
          <Donut segments={chart.segments} total={chart.total} text={chart.center.text} selected={chart.selected} onPick={(id) => { const s = chart.segments.find((x) => x.id === id); if (s && s.count > 0) setOpen(id) }} />
          <Legend chart={chart} onPick={setOpen} />
        </div>
      )}
      {open ? <DrillSheet chart={chart} segment={open} onClose={() => setOpen(null)} /> : null}
    </Card>
  )
}
