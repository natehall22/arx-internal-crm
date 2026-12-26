import Link from 'next/link'
import { Check } from 'lucide-react'

import { TAB_LABELS } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'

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
        {stages.map((s) => {
          const allowed = ctx.tabs.includes(s.tab)
          const cls = `inline-flex min-h-tap items-center whitespace-nowrap rounded-full border px-3 text-ui-sm ${s.state === 'done' ? 'border-green-700 bg-green-50 text-ink' : s.state === 'current' ? 'border-accent bg-accent-soft font-semibold text-ink ring-1 ring-accent' : 'border-surface-line text-ink-muted'}`
          const text = <>{s.state === 'done' ? <Check aria-hidden="true" className="mr-1 h-4 w-4 text-green-800" strokeWidth={2.5} /> : null}{s.label}</>
          return (
            <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined}>
              {allowed ? <Link href={`${base}/${s.tab}`} className={cls} title={`Open ${(ctx.tabLabels ?? TAB_LABELS)[s.tab]}`}>{text}</Link> : <span className={cls}>{text}</span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
