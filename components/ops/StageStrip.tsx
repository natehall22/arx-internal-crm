'use client'

import { cn } from '@/lib/cn'
import { CountTo } from '@/components/ui/count-to'
import { WORK_GROUPS, type WorkGroupKey } from '@/lib/ops-groups'

export type StripTile = { key: WorkGroupKey; count: number; /** Jobs in the stage that are stuck (red chip). null = not counted for this stage. */ stuck: number | null }

/**
 * The Work board's stage strip: ONE card with a segment per stage — its job count and, when something needs a person, "n stuck".
 * It IS the jump list: a tap goes to that stage's section. Counts are what the list below shows. A stage with nothing in it
 * stays quiet. Phone: three across, then two, so nothing scrolls sideways or is left alone on a line.
 */
export function StageStrip({ tiles, onJump }: { tiles: StripTile[]; onJump: (key: WorkGroupKey) => void }) {
  return (
    <nav aria-label="Stages">
      <ol className="look-card grid grid-cols-6 gap-px overflow-hidden rounded-card border border-surface-line bg-surface-line shadow-card sm:grid-cols-5">
        {tiles.map((t, i) => {
          const label = WORK_GROUPS.find((g) => g.key === t.key)?.label ?? t.key
          return (
            <li key={t.key} className={cn('bg-surface sm:col-span-1', i < 3 ? 'col-span-2' : 'col-span-3')}>
              <a
                href={`#work-group-${t.key}`}
                onClick={(e) => {
                  e.preventDefault()
                  onJump(t.key)
                }}
                className="flex h-full min-h-tap flex-col px-3 py-3 hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-5 sm:py-4"
              >
                <span className={cn('text-ui-value tabular-nums', t.count > 0 ? 'text-ink' : 'text-ink-muted')}><CountTo value={t.count} /></span>
                <span className="text-balance text-ui-sm font-medium text-ink-muted">{label}</span>
                {t.stuck !== null && t.stuck > 0 ? <span data-testid="stage-stuck" className="text-ui-sm font-semibold text-red-800"><CountTo value={t.stuck} /> stuck</span> : null}
              </a>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
