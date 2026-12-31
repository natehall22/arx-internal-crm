'use client'

import Link from 'next/link'

import { Card } from '@/components/ui/card'
import { statusClass } from '@/lib/color-code'
import { Named, useBoxColors } from '@/components/ui/box-symbol'
import { cn } from '@/lib/cn'
import { CREW_PILL_LABEL, type CrewPill, type TodayCrewRow } from '@/lib/today-crews-view'

const PILL: Record<CrewPill, string> = { on_site: statusClass('in_progress').pill, scheduled: statusClass('scheduled').pill, done: statusClass('done').pill, needs_crew: statusClass('waiting').pill }

const ROW = 'grid min-h-[56px] grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 py-2 sm:grid-cols-[4.75rem_minmax(0,1fr)_auto] lg:grid-cols-[4.75rem_minmax(0,1fr)] min-[1400px]:grid-cols-[4.75rem_minmax(0,1fr)_auto]'

/** Today's crew rows (time, place, trade · crew, status pill): ONE list markup for Today's crews and the Operations pulse. */
export function CrewRows({ rows, total, empty }: { rows: TodayCrewRow[]; total: number; empty: string }) {
  return (
    <>
      {rows.length === 0 ? <p className="py-2 text-ui-base text-ink">{empty}</p> : (
        <ul>
          {rows.map((r) => {
            const body = (
              <>
                {/* A crew's visits are one line with many times, so it claims none. */}
                <span className={cn('text-ui-sm text-ink', r.time && 'whitespace-nowrap font-semibold')}>{r.time ?? (r.id.startsWith('visits-') ? '' : 'Time not set')}</span>
                <span className="min-w-0 break-words">
                  <span className="block font-semibold text-ink">{r.where}</span>
                  <span className="block text-ui-sm text-ink">{r.trade ? `${r.trade} · ${r.crew}` : r.crew}</span>
                </span>
                <span className={cn('col-start-2 inline-flex items-center gap-1 justify-self-start rounded-[8px] border px-2.5 py-0.5 text-ui-sm font-medium sm:col-start-3 lg:col-start-2 min-[1400px]:col-start-3', PILL[r.pill])}>{CREW_PILL_LABEL[r.pill]}</span>
              </>
            )
            return (
              <li key={r.id} className="border-t border-surface-line">
                {r.href ? <Link href={r.href} className={cn(ROW, 'hover:bg-surface-subtle')}>{body}</Link> : <div className={ROW}>{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
      {total > rows.length ? <p className="border-t border-surface-line py-2 text-ui-sm text-ink">{total - rows.length} more on the schedule</p> : null}
    </>
  )
}

/** An empty day's way forward: "Next: Monday, 3 jobs", opening the schedule on that day. */
export function NextWorkLink({ next }: { next?: { day: string; line: string } }) {
  return next ? <Link href={`/ops/schedule?view=week&day=${next.day}`} className="inline-flex min-h-tap items-center text-ui-base font-semibold text-ink underline underline-offset-4" data-next-work>{next.line}</Link> : null
}

/**
 * Today's schedule: the viewer's own day. Owners and office see the crews, jobs and visits out today (lib/today-crews.ts); a rep
 * sees their appointments. Every row opens its record.
 */
export function TodaysCrews({ rows, total, link, next, empty = 'Nothing on the schedule today.' }: { rows: TodayCrewRow[]; total: number; link?: { label: string; href: string } | null; next?: { day: string; line: string }; empty?: string }) {
  const soft = useBoxColors()
  return (
    <section aria-label="Today's schedule">
      <Card data-tint="blue" data-tint-big={soft ? '' : undefined} className="p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 className="py-2 text-ui-lg font-semibold text-ink"><Named meaning="today">Today’s schedule</Named></h2>
        {link ? <Link href={link.href} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">{link.label}</Link> : null}
      </div>
      <CrewRows rows={rows} total={total} empty={empty} />
      {rows.length === 0 ? <NextWorkLink next={next} /> : null}
      </Card>
    </section>
  )
}
