'use client'

/**
 * The job's Overview: what needs you, the build (only for a job with a schedule or a budget), each record as a tile one tap
 * from its place, and the last three things that happened. The next step itself is in the header above.
 */
import { ChevronRight, TriangleAlert } from 'lucide-react'

import { ok, type ActivityLine, type Read } from '@/components/job/useJobOverview'
import { formatDateShort, formatMoney, formatDate } from '@/lib/format'
import { buildProgress, phaseState, TILE_LABELS, TILE_TARGETS, type Need, type OverviewTileKey, type PhaseState, type StageLite } from '@/lib/job-overview'
import type { JobTab } from '@/lib/job-tabs'
import { statusClass } from '@/lib/color-code'

export type TileValue = { count: number | string | null; status: string }

const CARD = 'look-card rounded-card border border-surface-line bg-surface text-ink shadow-card'

export function NeedsList({ needs, onGo }: { needs: Need[]; onGo: (tab: JobTab, anchor: string) => void }) {
  if (needs.length === 0) return null
  return (
    <section aria-label="Needs you" data-testid="job-needs" data-tint="none" className={`${CARD} px-4 py-2`}>
      <h2 className="sr-only">Needs you</h2>
      <ul className="divide-y divide-surface-line">
        {needs.map((n) => (
          <li key={n.key}>
            <button type="button" onClick={() => onGo(n.tab, n.anchor)} className="flex min-h-tap w-full items-center gap-3 text-left text-ui-base font-semibold text-ink">
              <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-700" strokeWidth={2} />
              <span className="min-w-0 flex-1 break-words py-1">{n.text}</span>
              <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.75} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function RecordTiles({ tiles, values, onGo }: { tiles: OverviewTileKey[]; values: Partial<Record<OverviewTileKey, TileValue>>; onGo: (tab: JobTab, anchor: string) => void }) {
  return (
    <ul data-testid="job-tiles" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((k) => (
        <li key={k} className="min-w-0">
          <button type="button" data-testid={`tile-${k}`} onClick={() => onGo(TILE_TARGETS[k].tab, TILE_TARGETS[k].anchor)} className={`${CARD} flex h-full min-h-[60px] w-full flex-col justify-center px-3 py-1.5 text-left hover:bg-inset`}>
            <span className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="min-w-0 text-ui-sm font-medium">{TILE_LABELS[k]}</span>
              <span data-testid="tile-figure" className="ml-auto shrink-0 text-ui-section font-semibold tabular-nums">{values[k]?.count ?? ' '}</span>
            </span>
            <span className="break-words text-ui-sm">{values[k]?.status ?? ' '}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

const PHASE: Record<PhaseState, { word: string; pill: string }> = {
  done: { word: 'Done', pill: statusClass('done').pill },
  now: { word: 'In progress', pill: statusClass('scheduled').pill },
  late: { word: 'Past planned end', pill: statusClass('attention').pill },
  next: { word: 'Starts', pill: statusClass('materials').pill },
}

/** A home under construction. Every figure is one the CRM already holds; anything it does not hold is left out. */
export function BuildOverview({ stages, budget, crews, approved, todayYmd, onGo, costsOn = true }: { /** The plan's job costs: off = the budget is said with no actual cost. */ costsOn?: boolean; /** What signed change orders added; null = none, or not this person's to see. */ approved?: string | null; stages: StageLite[]; budget: Read<{ totalBudget: number; totalActual: number }>; crews: string[]; todayYmd: string; onGo: (tab: JobTab, anchor: string) => void }) {
  const p = buildProgress(stages)
  const money = ok(budget) && budget.totalBudget > 0 ? budget : null
  if (!p && !money) return null
  return (
    <section aria-label="Build progress" data-testid="job-build" className={`${CARD} space-y-3 p-4`}>
      {p ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-ui-section font-semibold">Build progress</h2>
            <p className="text-ui-base tabular-nums">{p.done} of {p.total} phases done</p>
          </div>
          <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-surface-line"><div className="h-full rounded-full bg-brand-700" style={{ width: `${p.percent}%` }} /></div>
          <p className="text-ui-base">
            {p.current ? <><span className="font-semibold">Current phase:</span> {p.current.name}. </> : null}
            <span className="font-semibold">Planned finish:</span> {formatDate(p.plannedEnd)}
          </p>
          <details className="group/phases">
            <summary className="flex min-h-tap cursor-pointer list-none items-center gap-2 text-ui-base font-semibold [&::-webkit-details-marker]:hidden">
              <span className="flex-1">All phases</span>
              <ChevronRight aria-hidden="true" className="h-5 w-5 group-open/phases:rotate-90" strokeWidth={1.75} />
            </summary>
            <ul className="divide-y divide-surface-line">
              {stages.map((s) => {
                const state = phaseState(s, todayYmd)
                return (
                  <li key={s.key}>
                    <button type="button" onClick={() => onGo('crews', 'job-schedule')} className="flex min-h-tap w-full items-center justify-between gap-3 text-left text-ui-base">
                      <span className="min-w-0 break-words">{s.name}</span>
                      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-ui-sm font-semibold ${PHASE[state].pill}`}>{state === 'next' ? `Starts ${formatDateShort(s.start)}` : PHASE[state].word}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </details>
        </>
      ) : null}
      {approved ? <p className="text-ui-base"><span className="font-semibold">Approved changes:</span> {approved}</p> : null}
      {money ? (
        <button type="button" onClick={() => onGo('money', 'job-budget')} className="flex min-h-tap w-full flex-wrap items-center justify-between gap-2 border-t border-surface-line pt-2 text-left text-ui-base">
          <span className="font-semibold">{costsOn ? 'Budget and cost so far' : 'Budget'}</span>
          <span className="tabular-nums">{costsOn ? `${formatMoney(money.totalActual, { whole: true })} of ` : null}{formatMoney(money.totalBudget, { whole: true })}</span>
        </button>
      ) : null}
      {crews.length > 0 ? <p className="text-ui-base"><span className="font-semibold">Booked this week:</span> {crews.join(', ')}</p> : null}
    </section>
  )
}

export function RecentActivity({ lines, format, onAll }: { lines: ActivityLine[]; format: (iso: string) => string; onAll: () => void }) {
  return (
    <section aria-label="Recent activity" data-testid="job-recent" data-tint="none" className={`${CARD} px-4 py-2`}>
      <div className="flex min-h-tap items-center justify-between gap-2">
        <h2 className="text-ui-section font-semibold">Recent activity</h2>
        <button type="button" onClick={onAll} className="inline-flex min-h-tap items-center text-ui-base font-semibold underline underline-offset-2">All activity</button>
      </div>
      {lines.length === 0 ? <p className="pb-2 text-ui-base">Nothing yet.</p> : (
        <ul className="divide-y divide-surface-line">
          {lines.map((l) => (
            <li key={l.id} className="flex flex-col gap-x-3 py-2 text-ui-base sm:flex-row sm:items-baseline">
              <span className="min-w-0 truncate sm:flex-1">{l.text}</span>
              <span className="shrink-0 text-ui-sm">{l.who} · {format(l.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
