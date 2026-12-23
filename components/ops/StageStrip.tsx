'use client'

import { useEffect, useRef } from 'react'

import { cn } from '@/lib/cn'
import { CountTo } from '@/components/ui/count-to'
import { statusClass, type StatusKey } from '@/lib/color-code'
import { WORK_GROUPS, type WorkGroupKey } from '@/lib/ops-groups'

export type StripTile = { key: WorkGroupKey; count: number; /** Jobs in the stage that are stuck (red chip). null = not counted for this stage. */ stuck: number | null }

/** Each stage's color (lib/color-code.ts), shared by its tab and its section heading. The word is always there too. */
export const STAGE_STATUS: Record<WorkGroupKey, StatusKey> = { to_schedule: 'sold', scheduled: 'scheduled', in_progress: 'in_progress', to_collect: 'done', done: 'paid' }

/**
 * The Work board's stage tabs: ONE row (it scrolls sideways on a phone) with each stage's job count and, when something needs a
 * person, "n stuck". A tap shows only that stage; "All" shows every stage again. Counts are what the list below shows.
 */
export function StageStrip({ tiles, onJump, selected = null }: { tiles: StripTile[]; onJump: (key: WorkGroupKey | null) => void; selected?: WorkGroupKey | null }) {
  const row = useRef<HTMLOListElement>(null)
  // The chosen tab stays in view on a phone (a /ops?stage= link can pick one that starts off screen).
  useEffect(() => {
    const list = row.current
    const tab = list?.querySelector<HTMLElement>('[aria-current="true"]')
    if (list && tab) list.scrollLeft = Math.max(0, tab.offsetLeft - list.clientWidth / 2 + tab.clientWidth / 2)
  }, [selected])
  const tabClass = (on: boolean, stripe: string) =>
    cn('flex min-h-tap shrink-0 items-center gap-1.5 whitespace-nowrap border-b-[3px] px-2 text-ui-sm sm:gap-2 sm:px-3 sm:text-ui-base text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent', on ? cn('font-bold', stripe) : 'border-transparent font-medium')
  return (
    <nav aria-label="Stages">
      {/* A phone fades the right edge: there is more to scroll to. */}
      <ol ref={row} className="relative flex overflow-x-auto border-b border-surface-line pr-10 [mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)] [scrollbar-width:none] sm:[mask-image:none] sm:border-b-0 sm:pr-0 [&::-webkit-scrollbar]:hidden">
        <li className="flex">
          <button type="button" aria-current={selected === null ? 'true' : undefined} onClick={() => onJump(null)} className={tabClass(selected === null, 'border-accent')}>All</button>
        </li>
        {tiles.map((t) => {
          const label = WORK_GROUPS.find((g) => g.key === t.key)?.label ?? t.key
          const color = statusClass(STAGE_STATUS[t.key])
          return (
            <li key={t.key} className="flex">
              <a
                href={`#work-group-${t.key}`}
                aria-current={selected === t.key ? 'true' : undefined}
                onClick={(e) => {
                  e.preventDefault()
                  onJump(t.key)
                }}
                className={tabClass(selected === t.key, color.stripe)}
              >
                <span aria-hidden="true" className={cn('h-2.5 w-2.5 shrink-0 rounded-full', color.solid)} />
                <span>{label}</span>
                <span className="font-bold tabular-nums"><CountTo value={t.count} /></span>
                {t.stuck !== null && t.stuck > 0 ? <span data-testid="stage-stuck" className="text-ui-sm font-semibold text-red-800"><CountTo value={t.stuck} /> stuck</span> : null}
              </a>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
