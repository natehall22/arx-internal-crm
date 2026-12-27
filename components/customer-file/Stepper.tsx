import Link from 'next/link'
import { Check, Clock } from 'lucide-react'

import { TAB_LABELS } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { formatDateShort } from '@/lib/format'

/** Below this width (the stepper's own, not the window's) only the last done step and the next one keep their names. */
const TIGHT_HIDE = '[@container(max-width:51.99rem)]:sr-only'
const BAR = { done: 'bg-green-700', current: 'bg-brand-700', todo: 'bg-surface-line' } as const

/**
 * The deal's progress. Phone: one line "Step n of N: <label>" plus decorative dots. sm+: one line of chips, each a link to its
 * section. A cancelled job shows what was finished and no next step; a running service plan has no steps.
 */
export default function Stepper({ ctx, base }: { ctx: FileContext; base: string }) {
  if (ctx.activePlan) return <p className="text-ui-base font-bold text-ink" data-testid="active-plan">Active plan</p>
  const cancelled = ctx.job?.status === 'cancelled'
  const stages = cancelled ? ctx.stages.filter((s) => s.state === 'done') : ctx.stages
  const idx = stages.findIndex((s) => s.state === 'current')
  const allDone = stages.length > 0 && stages.every((s) => s.state === 'done')
  const n = idx >= 0 ? idx + 1 : allDone ? stages.length : 0
  const label = idx >= 0 ? stages[idx].label : 'Complete'
  const lastDone = stages.map((s) => s.state).lastIndexOf('done')
  return (
    <div className="w-full [container-type:inline-size]">
      <div className="sm:hidden" role="group" aria-label="Progress">
        <p className="text-ui-sm font-semibold text-ink">{cancelled ? 'Cancelled' : n > 0 ? idx > 0 ? `Step ${idx} of ${stages.length}: ${stages[idx - 1].label}. Next: ${label}` : idx === 0 ? `Step 1 of ${stages.length}. Next: ${label}` : `Step ${n} of ${stages.length}: ${label}` : `${stages.length} steps`}</p>
        <div className="mt-1 flex gap-1" aria-hidden="true">
          {stages.map((s) => (
            <span key={s.key} className={`h-2 flex-1 rounded-full ${BAR[s.state]}`} />
          ))}
        </div>
      </div>
      <ol aria-label="Progress" className="hidden items-center gap-1 sm:flex">
        {stages.map((s, i) => {
          const allowed = ctx.tabs.includes(s.tab)
          // Done, now, waiting on someone, not yet: a mark and a shape each, never color alone.
          const waiting = s.label === 'Awaiting approval'
          const named = i === lastDone || s.state === 'current'
          const tip = named ? '' : 'after:pointer-events-none after:absolute after:left-1/2 after:top-full after:z-40 after:hidden after:-translate-x-1/2 after:rounded-ui after:bg-ink after:px-2 after:py-1 after:text-ui-sm after:font-semibold after:text-white after:content-[attr(data-word)] hover:[@container(max-width:51.99rem)]:after:block focus:[@container(max-width:51.99rem)]:after:block'
          const cls = `${tip} relative inline-flex min-h-tap min-w-tap items-center justify-center gap-1 whitespace-nowrap rounded-full px-1 text-ui-sm ${waiting ? 'border-2 border-dashed border-amber-700 bg-amber-50 px-2 font-semibold text-ink' : s.state === 'done' ? 'font-medium text-ink' : s.state === 'current' ? 'border-2 border-ink bg-surface px-3 font-bold text-ink' : 'text-ink-muted'}`
          const mark = waiting ? <Clock aria-hidden="true" className="h-4 w-4 text-amber-800" strokeWidth={2} />
            : s.state === 'done' ? <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-green-700"><Check className="h-3.5 w-3.5 text-white" strokeWidth={3} /></span> // ui-ok: a 20px done mark on the stage line, not a button
            : s.state === 'todo' ? <span aria-hidden="true" className="h-3 w-3 rounded-full border border-gray-500" /> : null
          // The install date rides on its own step (it was a box of its own).
          const day = s.key === 'scheduled' && s.state === 'done' && ctx.job?.scheduled_date ? ` ${formatDateShort(ctx.job.scheduled_date)}` : ''
          // A step not done yet is never "Now" (nothing may be scheduled): the current one says it is next.
          const name = s.state === 'current' && !waiting ? `Next: ${s.label}` : `${s.label}${day}`
          // A circle whose name is hidden shows its word on hover, focus or tap (a screen reader always has the name above).
          const text = <>{mark}<span className={named ? undefined : TIGHT_HIDE}>{name}</span></>
          return (
            <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined} className="flex items-center gap-1">
              {i > 0 ? <span aria-hidden="true" className={`h-0.5 w-2 ${s.state === 'todo' ? 'bg-surface-line' : 'bg-green-700'}`} /> : null}
              {allowed ? <Link href={`${base}/${s.tab}`} className={cls} data-word={named ? undefined : s.label} title={`${s.label}: open ${(ctx.tabLabels ?? TAB_LABELS)[s.tab]}`}>{text}</Link> : <span className={cls} data-word={named ? undefined : s.label} title={s.label} tabIndex={named ? undefined : 0}>{text}</span>}
            </li>
          )
        })}
        {cancelled ? <li className="ml-2 whitespace-nowrap text-ui-base font-bold text-ink">Cancelled</li> : null}
      </ol>
    </div>
  )
}
