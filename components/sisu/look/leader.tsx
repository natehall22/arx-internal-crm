'use client'

/** The leader's panel: a large photo in a brushed gold ring with "01" outlined behind it, the name, the number and the margin. */
import type { ReactNode } from 'react'

import { SisuFace, type Person } from '@/components/sisu/look/pieces'
import { Sweeps } from '@/components/sisu/look/sweeps'
import { CountTo } from '@/components/ui/count-to'
import { shortName, unitWord, type Unit } from '@/lib/sisu-look'

const STAGE_MAX = 4

/** Who stands on the stage (first place with a count, as many as it draws). Everyone else, tied or not, stays in the list. */
export const onTop = <T extends { rank: number }>(rows: readonly T[], value: (row: T) => number): T[] => rows.filter((r) => r.rank === 1 && value(r) > 0).slice(0, STAGE_MAX)

export function LeaderHero({ leaders, margin, unit, onTap, top }: { /** Everyone in first place (a tie shows them all). Empty = only `top`. */ leaders: Person[]; /** Lead over the next person; null = nobody behind. */ margin: number | null; unit: Unit; onTap?: (id: string) => void; /** Tabs or a title above the leader. */ top?: ReactNode }) {
  const tie = leaders.length > 1
  return (
    <section aria-label="Leader" className="sisu-panel sisu-deep relative isolate flex flex-col items-center overflow-hidden rounded-card px-3 py-4 text-center">
      {top}
      {leaders.length ? (
        <div className="relative isolate flex w-full flex-col items-center pt-5">
          <Sweeps className="!-left-3 top-0 h-full !w-[calc(100%+1.5rem)]" />
          {tie ? null : <span aria-hidden="true" className="sisu-zero-one">01</span>}
          <ul className="flex flex-wrap items-start justify-center gap-4">
            {leaders.slice(0, STAGE_MAX).map((p) => {
              const inner = (
                <>
                  <span className="sisu-brushed rounded-full"><SisuFace name={p.name} photo={p.photo} size={tie ? 'lg' : 'hero'} /></span>
                  <span className="mt-2 break-words text-3xl font-extrabold leading-tight tracking-tight">{p.isMe ? 'You' : shortName(p.name)}</span>
                </>
              )
              const cls = 'flex min-h-[44px] flex-col items-center'
              return <li key={p.id}>{onTap ? <button type="button" onClick={() => onTap(p.id)} className={`${cls} rounded-ui`}>{inner}</button> : <div className={cls}>{inner}</div>}</li>
            })}
          </ul>
          <p className="sisu-accent-text text-3xl font-extrabold tracking-tight">
            <span className="sisu-gold-num text-5xl tabular-nums"><CountTo value={leaders[0].value} /></span> {unitWord(unit, leaders[0].value)}
          </p>
          {tie ? <p className="sisu-accent-text text-base font-semibold">Tied for 1st</p> : margin != null && margin > 0 ? <p className="sisu-accent-text text-base font-semibold">Leading by {margin.toLocaleString('en-US')}</p> : null}
        </div>
      ) : null}
    </section>
  )
}
