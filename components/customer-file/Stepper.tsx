import Link from 'next/link'
import { Check, Clock } from 'lucide-react'

import { TAB_LABELS } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { formatDateShort } from '@/lib/format'

/** The deal's progress. Phone: one line "Step n of N: <label>" plus decorative dots (no sideways scroll). sm+: the chips, each a link to its section. */
export default function Stepper({ ctx, base }: { ctx: FileContext; base: string }) {
  const { stages } = ctx
  const idx = stages.findIndex((s) => s.state === 'current')
  const allDone = stages.length > 0 && stages.every((s) => s.state === 'done')
  const n = idx >= 0 ? idx + 1 : allDone || ctx.activePlan ? stages.length : 0
  const label = idx >= 0 ? stages[idx].label : allDone ? 'Complete' : ctx.activePlan ? 'Sold · active plan' : ''
  return (
    <div>
      <div className="sm:hidden" role="group" aria-label="Progress">
        <p className="text-ui-sm font-semibold text-ink">{n > 0 ? idx > 0 ? `Step ${idx} of ${stages.length}: ${stages[idx - 1].label}. Next: ${label}` : `Step ${n} of ${stages.length}: ${label}` : `${stages.length} steps`}</p>
        <div className="mt-1 flex gap-1" aria-hidden="true">
          {stages.map((s) => (
            <span key={s.key} className={`h-2 flex-1 rounded-full ${s.state === 'done' ? 'bg-green-700' : s.state === 'current' ? 'bg-brand-700' : 'bg-surface-line'}`} />
          ))}
        </div>
      </div>
      {ctx.activePlan && idx < 0 ? <p className="mb-1 hidden text-ui-sm font-semibold text-ink sm:block">Sold · active plan</p> : null}
      <ol aria-label="Progress" className="hidden flex-wrap gap-1 sm:flex">
        {stages.map((s, i) => {
          const allowed = ctx.tabs.includes(s.tab)
          // Done, now, waiting on someone, not yet: a mark and a shape each, never color alone.
          const waiting = s.label === 'Awaiting approval'
          const cls = `inline-flex min-h-tap items-center gap-1 whitespace-nowrap rounded-full px-2 text-ui-sm ${waiting ? 'border-2 border-dashed border-amber-700 bg-amber-50 font-semibold text-ink' : s.state === 'done' ? 'font-medium text-ink' : s.state === 'current' ? 'border-2 border-ink bg-surface px-3 font-bold text-ink' : 'text-ink-muted'}`
          const mark = waiting ? <Clock aria-hidden="true" className="h-4 w-4 text-amber-800" strokeWidth={2} />
            : s.state === 'done' ? <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-green-700"><Check className="h-3.5 w-3.5 text-white" strokeWidth={3} /></span> // ui-ok: a 20px done mark on the stage line, not a button
            : s.state === 'todo' ? <span aria-hidden="true" className="h-3 w-3 rounded-full border border-gray-500" /> : null
          // The install date rides on its own step (it was a box of its own).
          const day = s.key === 'scheduled' && s.state === 'done' && ctx.job?.scheduled_date ? ` ${formatDateShort(ctx.job.scheduled_date)}` : ''
          const text = <>{mark}{s.state === 'current' && !waiting ? `Now: ${s.label}` : `${s.label}${day}`}</>
          return (
            <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined} className="flex items-center gap-1">
              {i > 0 ? <span aria-hidden="true" className={`h-0.5 w-2 ${s.state === 'todo' ? 'bg-surface-line' : 'bg-green-700'}`} /> : null}
              {allowed ? <Link href={`${base}/${s.tab}`} className={cls} title={`Open ${(ctx.tabLabels ?? TAB_LABELS)[s.tab]}`}>{text}</Link> : <span className={cls}>{text}</span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
