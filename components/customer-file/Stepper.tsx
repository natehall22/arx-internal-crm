import Link from 'next/link'
import { Check, Clock, Minus } from 'lucide-react'

import { TAB_LABELS } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { formatDateShort } from '@/lib/format'

const BAR = { done: 'bg-green-700', current: 'bg-brand-700', todo: 'bg-surface-line' } as const

/**
 * The deal's progress. Phone: one line "Step n of N: <label>" plus decorative dots. sm+: one column per step, its mark over its
 * name (every step is named at every width), each a link to its section. A cancelled job shows what was finished and no next step; a running service plan has no steps.
 */
export default function Stepper({ ctx, base }: { ctx: FileContext; base: string }) {
  if (ctx.activePlan) return <p className="text-ui-base font-bold text-ink" data-testid="active-plan">Active plan</p>
  const cancelled = ctx.job?.status === 'cancelled'
  const stages = cancelled ? ctx.stages.filter((s) => s.state === 'done') : ctx.stages
  const idx = stages.findIndex((s) => s.state === 'current')
  const allDone = stages.length > 0 && stages.every((s) => s.state === 'done')
  const n = idx >= 0 ? idx + 1 : allDone ? stages.length : 0
  const label = idx >= 0 ? stages[idx].label : 'Complete'
  // The last step behind us that really happened (a skipped one is not said).
  const behind = idx >= 0 ? stages.slice(0, idx).map((s) => !s.skipped).lastIndexOf(true) : -1
  // Waiting on the customer is where the file IS, not what comes next.
  const waitingNow = idx >= 0 && stages[idx].label === 'Awaiting approval'
  const after = waitingNow ? stages[idx + 1]?.label : undefined
  return (
    <div className="w-full">
      <div className="sm:hidden" role="group" aria-label="Progress">
        <p className="text-ui-sm font-semibold text-ink">{cancelled ? 'Cancelled' : waitingNow ? `Step ${idx + 1} of ${stages.length}: ${label}${after ? `. Next: ${after}` : ''}` : n > 0 ? behind >= 0 ? `Step ${behind + 1} of ${stages.length}: ${stages[behind].label}. Next: ${label}` : idx === 0 ? `Step 1 of ${stages.length}. Next: ${label}` : `Step ${n} of ${stages.length}: ${label}` : `${stages.length} steps`}</p>
        <div className="mt-1 flex gap-1" aria-hidden="true">
          {stages.map((s) => (
            <span key={s.key} className={`h-2 flex-1 rounded-full ${BAR[s.skipped ? 'todo' : s.state]}`} />
          ))}
        </div>
      </div>
      <ol aria-label="Progress" className="hidden items-start sm:flex">
        {stages.map((s, i) => {
          const allowed = ctx.tabs.includes(s.tab)
          // Done, now, waiting on someone, not yet: a mark and a shape each, never color alone.
          const waiting = s.label === 'Awaiting approval'
          const current = s.state === 'current'
          const mark = waiting ? <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-dashed border-amber-700 bg-amber-50"><Clock className="h-4 w-4 text-amber-800" strokeWidth={2} /></span> // ui-ok: a 24px waiting mark on the stage line, not a button
            : s.skipped ? <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-gray-500 bg-surface"><Minus className="h-3 w-3 text-ink" strokeWidth={3} /></span> // ui-ok: a 24px skipped mark on the stage line, not a button
            : s.state === 'done' ? <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-green-700"><Check className="h-4 w-4 text-white" strokeWidth={3} /></span> // ui-ok: a 24px done mark on the stage line, not a button
            : <span aria-hidden="true" className={`h-6 w-6 rounded-full border-2 bg-surface ${current ? 'border-[6px] border-ink' : 'border-gray-500'}`} /> // ui-ok: a 24px mark, not a button
          // The install date rides on its own step (it was a box of its own).
          const day = s.key === 'scheduled' && s.state === 'done' && ctx.job?.scheduled_date ? ` ${formatDateShort(ctx.job.scheduled_date)}` : ''
          // A step not done yet is never "Now" (nothing may be scheduled): the current one says it is next.
          const name = s.skipped ? `${s.label} skipped` : current && !waiting ? `Next: ${s.label}` : `${s.label}${day}`
          const cls = `flex min-h-tap w-full flex-col items-center gap-1 rounded-ui px-0.5 py-1 text-center text-ui-sm leading-tight text-ink ${current ? 'font-bold' : 'font-medium'}`
          const text = <>{mark}<span className="max-w-full break-words">{name}</span></>
          return (
            <li key={s.key} aria-current={current ? 'step' : undefined} className="relative flex min-w-0 flex-1 basis-0 justify-center">
              {/* The line from the step before, mark center to mark center. */}
              {i > 0 ? <span aria-hidden="true" className={`absolute right-[calc(50%+1rem)] top-4 h-0.5 w-[calc(100%-2rem)] ${s.state === 'todo' ? 'bg-surface-line' : 'bg-green-700'}`} /> : null}
              {allowed ? <Link href={`${base}/${s.tab}`} className={`${cls} hover:bg-inset`} title={`${s.label}: open ${(ctx.tabLabels ?? TAB_LABELS)[s.tab]}`}>{text}</Link> : <span className={cls}>{text}</span>}
            </li>
          )
        })}
        {cancelled ? <li className="ml-2 self-center whitespace-nowrap text-ui-base font-bold text-ink">Cancelled</li> : null}
      </ol>
    </div>
  )
}
