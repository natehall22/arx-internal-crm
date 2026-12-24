'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import CloseOutAppointments from '@/components/ops/CloseOutAppointments'
import FixPayPlanButton from '@/components/ops/FixPayPlanButton'
import { ReminderDoneButton } from '@/components/reminders/ReminderDoneButton'
import { ReminderVisitButton } from '@/components/reminders/ReminderVisitButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { FillBar } from '@/components/ui/fill-bar'
import { Segmented } from '@/components/ui/segmented'
import { dialHref } from '@/components/team/ContactButtons'
import { ACTION_COLORS } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { statusClass } from '@/lib/color-code'
import type { NeedsYouKind, NeedsYouList, NeedsYouRow } from '@/lib/needs-you-strip'

export const NEEDS_YOU_SHOWN = 5

const TAG = {
  overdue: { label: 'Overdue', className: statusClass('attention').pill },
  date: { label: 'Needs a date', className: statusClass('waiting').pill },
  crew: { label: 'Needs a crew', className: statusClass('waiting').pill },
} as const

/** A message waiting on this person: Done or Snooze, through the one route (/api/threads/waiting). */
function WaitingButtons({ id }: { id: string }) {
  const router = useRouter()
  const [state, setState] = useState<'idle' | 'saving' | 'gone' | 'failed'>('idle')
  async function act(action: 'done' | 'snooze') {
    setState('saving')
    const ok = await fetch(`/api/threads/waiting/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) }).then((r) => r.ok, () => false)
    setState(ok ? 'gone' : 'failed')
    if (ok) router.refresh()
  }
  if (state === 'gone') return <span className="text-ui-sm font-semibold text-ink">Cleared</span>
  return (
    <>
      <Button variant="secondary" disabled={state === 'saving'} onClick={() => act('done')}>Done</Button>
      <Button variant="secondary" disabled={state === 'saving'} onClick={() => act('snooze')}>Snooze 1h</Button>
      {state === 'failed' ? <span role="alert" className="text-ui-sm font-semibold text-danger">That did not save. Try again.</span> : null}
    </>
  )
}

const CONTACT = 'inline-flex min-h-tap items-center rounded-ui px-4 text-ui-sm font-semibold'

const KINDS: ReadonlyArray<{ value: NeedsYouKind; label: string }> = [{ value: 'money', label: 'Money' }, { value: 'jobs', label: 'Jobs' }, { value: 'people', label: 'People' }]

/** What left the list since this person first saw it today (on this device): the rule no longer flags it. */
function useCleared(list: NeedsYouList, storageKey: string | undefined): number {
  const [cleared, setCleared] = useState(0)
  useEffect(() => {
    if (!storageKey || list.partial) return
    // Bare counts are not tracked: one that failed to load is simply absent.
    const now = [...list.rows, ...list.upcoming].map((r) => r.key).filter((k) => !k.startsWith('count:'))
    try {
      const [day, key] = storageKey.split('|')
      const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { day?: string; keys?: string[] } | null
      const seen = Array.from(new Set([...(saved?.day === day ? saved.keys ?? [] : []), ...now]))
      window.localStorage.setItem(key, JSON.stringify({ day, keys: seen }))
      setCleared(seen.filter((k) => !now.includes(k)).length)
    } catch {
      /* storage blocked: no progress line */
    }
  }, [list, storageKey])
  return cleared
}

function Row({ row, primary }: { row: NeedsYouRow; primary?: boolean }) {
  return (
    <li className="relative flex flex-col items-start gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-needs-row={row.key}>
      <span className="flex min-w-0 flex-col gap-1 [text-wrap:pretty]">
        {/* The whole row opens the spot; the button says what you will do there. */}
        {row.action
          ? <Link href={row.action.href} tabIndex={-1} className="break-words text-ui-base font-semibold text-ink after:absolute after:inset-0">{row.sentence}</Link>
          : <span className="break-words text-ui-base font-semibold text-ink">{row.sentence}</span>}
        {row.detail || row.tag ? (
          <span className="flex flex-wrap items-center gap-2 text-ui-sm text-ink">
            {row.tag ? <Badge className={TAG[row.tag].className}>{TAG[row.tag].label}</Badge> : null}
            {row.detail}
          </span>
        ) : null}
      </span>
      {row.action || row.planFix || row.reminder || row.waitingId || row.phone ? (
        <span className="relative z-10 flex shrink-0 flex-wrap items-center gap-2">
          {dialHref(row.phone ?? null) ? (
            <>
              <a href={dialHref(row.phone ?? null)!} className={cn(CONTACT, ACTION_COLORS.call)}>Call</a>
              <a href={dialHref(row.phone ?? null)!.replace(/^tel:/, 'sms:')} className={cn(CONTACT, ACTION_COLORS.text)}>Text</a>
            </>
          ) : null}
          {row.action ? <Button asChild variant={primary ? 'primary' : 'secondary'}><Link href={row.action.href}>{row.action.label}</Link></Button> : null}
          {row.planFix ? <FixPayPlanButton {...row.planFix} /> : null}
          {row.reminder?.visit ? <ReminderVisitButton reminderId={row.reminder.id} {...row.reminder.visit} /> : null}
          {row.reminder ? <ReminderDoneButton id={row.reminder.id} /> : null}
          {row.waitingId ? <WaitingButtons id={row.waitingId} /> : null}
        </span>
      ) : null}
    </li>
  )
}

/**
 * Today's ONE "Needs you" list (lib/needs-you-strip.ts `buildNeedsYouList`): a sentence and one button each, most urgent first,
 * five on screen and "See all (N)". Only the first button is filled: it is the next thing to tap. Every row is decided and gated
 * on the server. Borrowed: one ranked queue whose items leave when resolved (Linear Inbox), urgent on top with a tap to act
 * (Jobber "To do"), later things folded away (Asana My Tasks "Upcoming").
 */
export function NeedsYouStrip({ list, empty, footer, progressKey }: { list: NeedsYouList; empty?: React.ReactNode; /** A small link under the list (Print tasks). */ footer?: React.ReactNode; /** "<company day>|<storage name>": draws what was cleared today. */ progressKey?: string }) {
  const [all, setAll] = useState(false)
  const [kind, setKind] = useState<NeedsYouKind | 'all'>('all')
  const cleared = useCleared(list, progressKey)
  const { rows, upcoming, more, total, hiddenOldAppointments } = list
  const progress = cleared > 0 ? (
    <div className="pt-2">
      <p className="text-ui-sm font-medium text-ink">{cleared} cleared today</p>
      <FillBar share={cleared / (cleared + total)} className="mt-1 h-1.5" />
    </div>
  ) : null
  if (total === 0 && upcoming.length === 0 && hiddenOldAppointments === 0) return empty ? <>{empty}{progress}</> : null
  // Chips only for a list too long to take in, with more than one kind in it.
  const present = KINDS.filter((k) => rows.some((r) => r.kind === k.value))
  const chips = rows.length > NEEDS_YOU_SHOWN && present.length > 1
  const picked = chips && kind !== 'all' ? rows.filter((r) => r.kind === kind) : rows
  const shown = all ? picked : picked.slice(0, NEEDS_YOU_SHOWN)
  const hasMore = picked.length > NEEDS_YOU_SHOWN || (kind === 'all' && (more.length > 0 || hiddenOldAppointments > 0))
  return (
    <section aria-label="Needs you">
      <Card className="p-4 sm:p-5">
        <h2 className="text-ui-lg font-semibold text-ink">{total === 0 ? 'Nothing needs you now' : `${total} ${total === 1 ? 'thing needs' : 'things need'} you`}</h2>
        {total > 1 ? <p className="text-ui-sm text-ink-muted">Most urgent first.</p> : null}
        {progress}
        {chips ? (
          <div className="mt-2 overflow-x-auto">
            <Segmented<NeedsYouKind | 'all'> label="Show" className="[&>button]:flex-none" value={kind} onChange={(v) => { setKind(v); setAll(false) }} items={[{ value: 'all', label: `All ${rows.length}` }, ...present.map((k) => ({ value: k.value, label: `${k.label} ${rows.filter((r) => r.kind === k.value).length}` }))]} />
          </div>
        ) : null}
        <ul className="divide-y divide-surface-line">{shown.map((r, i) => <Row key={r.key} row={r} primary={i === 0} />)}</ul>
        {all ? (
          <>
            {more.map((m) => <p key={m.group} className="pt-2 text-ui-sm text-ink">+ {m.count} more in {m.group}</p>)}
            {hiddenOldAppointments > 0 ? <CloseOutAppointments hidden={hiddenOldAppointments} /> : null}
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-6">
        {hasMore ? (
          <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="inline-flex min-h-tap items-center font-semibold text-ink underline underline-offset-4">
            {all ? 'Show less' : `See all (${kind === 'all' ? total : picked.length})`}
          </button>
        ) : null}
          {footer}
        </div>
        {upcoming.length > 0 ? (
          <details>
            <summary className="min-h-tap cursor-pointer py-2 text-ui-sm font-semibold text-ink">Upcoming ({upcoming.length})</summary>
            <ul className="divide-y divide-surface-line">{upcoming.map((r) => <Row key={r.key} row={r} />)}</ul>
          </details>
        ) : null}
      </Card>
    </section>
  )
}
