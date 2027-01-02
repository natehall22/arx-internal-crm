import Link from 'next/link'

import { Card } from '@/components/ui/card'
import { GoalRing } from '@/components/ui/goal-ring'
import { Named } from '@/components/ui/box-symbol'
import type { FinishSetupItem } from '@/lib/finish-setup'

/** How many steps are shown before "More setup". */
const SHOWN = 4

function Step({ i }: { i: FinishSetupItem }) {
  return (
    <li>
      <Link href={i.href} className="flex min-h-tap items-center gap-3 py-2 hover:bg-surface-subtle">
        <span aria-hidden className={i.done ? 'text-green-800' : 'text-ink'}>{i.done ? '✓' : '○'}</span>
        <span className={i.done ? 'text-ink line-through' : 'font-semibold text-ink'}>{i.label}</span>
        <span className="sr-only">{i.done ? ' (done)' : ' (not done)'}</span>
      </Link>
    </li>
  )
}

/** Today's "Get set up" card for a new company's owner: a progress ring and the next steps, each a link to where it is done. `folded` = one line that opens to the steps left. */
export default function FinishSetupCard({ items, folded = false }: { items: FinishSetupItem[]; folded?: boolean }) {
  const done = items.filter((i) => i.done).length
  const todo = items.filter((i) => !i.done)
  const rest = [...todo.slice(SHOWN), ...items.filter((i) => i.done)]
  if (folded) return (
    <Card className="px-4 py-1" data-tint="gold" data-card="finish-setup">
      <details>
        <summary className="flex min-h-tap cursor-pointer items-center text-ui-base font-bold text-ink">{todo.length} setup {todo.length === 1 ? 'step' : 'steps'} left</summary>
        <ul className="divide-y divide-surface-line">{todo.map((i) => <Step key={i.id} i={i} />)}</ul>
      </details>
    </Card>
  )
  return (
    <Card className="p-4" data-tint="gold" data-card="finish-setup">
      <div className="flex items-center gap-4">
        <GoalRing share={done / items.length} label={`${done} of ${items.length} setup steps done`} />
        <div>
          <h2 className="text-ui-lg font-bold text-ink"><Named meaning="waiting">Get set up</Named></h2>
          <p className="text-ui-sm font-semibold text-ink">{done} of {items.length} done</p>
        </div>
      </div>
      <ul className="mt-2 divide-y divide-surface-line">{todo.slice(0, SHOWN).map((i) => <Step key={i.id} i={i} />)}</ul>
      {rest.length > 0 ? (
        <details>
          <summary className="flex min-h-tap cursor-pointer items-center text-ui-sm font-bold text-brand-800">More setup ({rest.length})</summary>
          <ul className="divide-y divide-surface-line">{rest.map((i) => <Step key={i.id} i={i} />)}</ul>
        </details>
      ) : null}
    </Card>
  )
}
