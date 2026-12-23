import Link from 'next/link'

import { statusClass } from '@/lib/color-code'
import { cn } from '@/lib/cn'
import { CREW_PILL_LABEL, type CrewPill, type TodayCrewRow } from '@/lib/today-crews-view'

const PILL: Record<CrewPill, string> = { on_site: statusClass('in_progress').pill, scheduled: statusClass('scheduled').pill, done: statusClass('done').pill, needs_crew: statusClass('attention').pill }

/** Today's crew rows (time, place, trade · crew, status pill): ONE list markup for Today's crews and the Operations pulse. */
export function CrewRows({ rows, total, empty }: { rows: TodayCrewRow[]; total: number; empty: string }) {
  return (
    <>
      {rows.length === 0 ? <p className="py-2 text-ui-sm text-ink-muted">{empty}</p> : (
        <ul>
          {rows.map((r) => {
            const body = (
              <>
                <span className="w-[4.75rem] shrink-0 whitespace-nowrap text-ui-sm font-semibold text-ink">{r.time ?? '—'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">{r.where}</span>
                  <span className="block truncate text-ui-sm text-ink-muted">{r.trade ? `${r.trade} · ${r.crew}` : r.crew}</span>
                </span>
                <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-ui-sm font-semibold', PILL[r.pill])}>{CREW_PILL_LABEL[r.pill]}</span>
              </>
            )
            return (
              <li key={r.id} className="border-t border-surface-line">
                {r.href ? <Link href={r.href} className="flex min-h-[56px] items-center gap-3 py-1 hover:bg-surface-subtle">{body}</Link> : <div className="flex min-h-[56px] items-center gap-3 py-1">{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
      {total > rows.length ? <p className="border-t border-surface-line py-2 text-ui-sm text-ink-muted">{total - rows.length} more on the schedule</p> : null}
    </>
  )
}

/** Today's crews (lib/today-crews.ts): owners and office. Time, place, crew and a status pill; "Schedule" opens the schedule. */
export function TodaysCrews({ rows, total }: { rows: TodayCrewRow[]; total: number }) {
  return (
    <section aria-label="Today's crews" className="rounded-ui border border-surface-line bg-surface px-4 py-2">
      <div className="flex items-center justify-between">
        <h2 className="text-ui-lg font-bold text-ink">Today’s crews</h2>
        <Link href="/ops/schedule" className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 hover:underline">Schedule</Link>
      </div>
      <CrewRows rows={rows} total={total} empty="Nothing on the schedule today." />
    </section>
  )
}
