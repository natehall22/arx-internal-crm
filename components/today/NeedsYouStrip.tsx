'use client'

import Link from 'next/link'
import { useState } from 'react'

import CloseOutAppointments from '@/components/ops/CloseOutAppointments'
import FixPayPlanButton from '@/components/ops/FixPayPlanButton'
import { ReminderDoneButton } from '@/components/reminders/ReminderDoneButton'
import { ReminderVisitButton } from '@/components/reminders/ReminderVisitButton'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import type { NeedsYouList, NeedsYouRow } from '@/lib/needs-you-strip'

export const NEEDS_YOU_SHOWN = 5

function Row({ row }: { row: NeedsYouRow }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 sm:flex-nowrap" data-needs-row={row.key}>
      <span aria-hidden="true" className={cn('h-2.5 w-2.5 shrink-0 rounded-full', row.rank <= 1 ? 'bg-red-700' : row.rank === 2 ? 'bg-amber-700' : 'bg-gray-400')} />
      <span className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="break-words font-semibold text-ink">{row.sentence}</span>
        {row.detail ? <span className="break-words text-ui-sm text-ink-muted">{row.detail}</span> : null}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {row.action ? <Button asChild variant="secondary"><Link href={row.action.href}>{row.action.label}</Link></Button> : null}
        {row.planFix ? <FixPayPlanButton {...row.planFix} /> : null}
        {row.reminder?.visit ? <ReminderVisitButton reminderId={row.reminder.id} {...row.reminder.visit} /> : null}
        {row.reminder ? <ReminderDoneButton id={row.reminder.id} /> : null}
      </span>
    </li>
  )
}

/**
 * Today's ONE "Needs you" list (lib/needs-you-strip.ts `buildNeedsYouList`): a sentence and one button each, most urgent first,
 * five on screen and "See all (N)". Every row is decided and gated on the server.
 */
export function NeedsYouStrip({ list, empty }: { list: NeedsYouList; empty?: React.ReactNode }) {
  const [all, setAll] = useState(false)
  const { rows, upcoming, more, total, hiddenOldAppointments } = list
  if (total === 0 && upcoming.length === 0 && hiddenOldAppointments === 0) return empty ? <>{empty}</> : null
  const shown = all ? rows : rows.slice(0, NEEDS_YOU_SHOWN)
  const hasMore = rows.length > NEEDS_YOU_SHOWN || more.length > 0 || hiddenOldAppointments > 0
  return (
    <section aria-label="Needs you" className="rounded-ui border border-amber-200 bg-surface px-4 py-3">
      <h2 className="text-ui-lg font-bold text-ink">{total === 0 ? 'Needs you' : `${total} ${total === 1 ? 'thing needs' : 'things need'} you`}</h2>
      <ul className="mt-1 divide-y divide-surface-line">{shown.map((r) => <Row key={r.key} row={r} />)}</ul>
      {all ? (
        <>
          {more.map((m) => <p key={m.group} className="pt-2 text-ui-sm text-ink-muted">+ {m.count} more in {m.group}</p>)}
          {hiddenOldAppointments > 0 ? <CloseOutAppointments hidden={hiddenOldAppointments} /> : null}
        </>
      ) : null}
      {hasMore ? (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="mt-1 inline-flex min-h-tap items-center font-semibold text-ink underline underline-offset-2">
          {all ? 'Show less' : `See all (${total})`}
        </button>
      ) : null}
      {upcoming.length > 0 ? (
        <details>
          <summary className="min-h-tap cursor-pointer py-2 text-ui-sm font-semibold text-ink">Upcoming ({upcoming.length})</summary>
          <ul className="divide-y divide-surface-line">{upcoming.map((r) => <Row key={r.key} row={r} />)}</ul>
        </details>
      ) : null}
    </section>
  )
}
