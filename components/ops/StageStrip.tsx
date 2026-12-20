'use client'

import { cn } from '@/lib/cn'
import { CountTo } from '@/components/ui/count-to'
import { WORK_GROUPS, type WorkGroupKey } from '@/lib/ops-groups'

export type StripTile = { key: WorkGroupKey; count: number; /** Jobs in the stage that are stuck (red chip). null = not counted for this stage. */ stuck: number | null }

/**
 * The Work board's stage strip: one tile per stage with its job count and a "stuck" count in words. It IS the jump list — a tap
 * goes to that stage's section (there are no separate tiles repeating it). Counts are what the list below shows; they count up from 0 on every open.
 */
export function StageStrip({ tiles, onJump }: { tiles: StripTile[]; onJump: (key: WorkGroupKey) => void }) {
  return (
    <nav aria-label="Stages" className="mb-4">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {tiles.map((t) => {
          const label = WORK_GROUPS.find((g) => g.key === t.key)?.label ?? t.key
          return (
            <li key={t.key} className={cn(t.key === 'done' && 'col-span-2 sm:col-span-1')}>
              <a
                href={`#work-group-${t.key}`}
                onClick={(e) => {
                  e.preventDefault()
                  onJump(t.key)
                }}
                className="look-stat block min-h-tap rounded-ui border border-surface-line bg-surface p-3 hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
              >
                <span className="look-stat-label block text-ui-base font-semibold text-ink">{label}</span>
                <span className="look-stat-value block text-ui-xl font-bold tabular-nums text-ink"><CountTo value={t.count} /></span>
                {t.stuck !== null && t.stuck > 0 ? <span data-testid="stage-stuck" className="block text-ui-sm font-semibold text-red-800"><CountTo value={t.stuck} /> stuck</span> : null}
              </a>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
