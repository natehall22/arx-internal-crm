'use client'

import { CheckCircle2, ChevronDown, CircleDollarSign, Hammer, Users } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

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
import { foldRows, type NeedsYouKind, type NeedsYouList, type NeedsYouRow } from '@/lib/needs-you-strip'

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

const ICON = { money: CircleDollarSign, jobs: Hammer, people: Users } as const

function KindChip({ icon: Icon }: { icon: typeof Users }) {
  return <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-[10px] bg-accent-soft text-accent sm:h-10 sm:w-10 sm:rounded-[12px]"><Icon className="h-4 w-4 sm:h-5 sm:w-5" strokeWidth={1.75} /></span>
}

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

function Row({ row, primary, onOpen }: { row: NeedsYouRow; primary?: boolean; /** A folded line: tapping it opens the rows it stands for. */ onOpen?: () => void }) {
  const [others, setOthers] = useState(false)
  const phone = dialHref(row.phone ?? null)
  const has = !!(row.action || row.planFix || row.reminder || row.waitingId || phone || onOpen)
  // One short button sits beside the text even on a phone; anything longer takes the line under it.
  const beside = !!onOpen || (!phone && !row.planFix && !row.waitingId && (row.reminder ? !row.action && !row.reminder.visit : !!row.action && row.action.label.length <= 14))
  // A phone reads three short lines: who, what is wrong, the amount or how late. A computer reads one sentence.
  const cut = row.sentence.indexOf(': ')
  const [name, problem] = cut > 0 ? [row.sentence.slice(0, cut), row.sentence.slice(cut + 2)] : [row.sentence, '']
  const words = problem
    ? <><span className="max-sm:block max-sm:truncate">{name}</span><span className="max-sm:hidden">: </span><span className="max-sm:block max-sm:text-ui-sm max-sm:font-normal max-sm:first-letter:uppercase">{problem}</span></>
    : name
  // The Overdue pill is hidden on a phone when there is a detail, so line 3 says it, unless the row's own words already do.
  const sayLate = row.tag === 'overdue' && !/\b(overdue|late|past due)\b/i.test(`${row.sentence} ${row.detail ?? ''}`)
  return (
    <li className={cn('relative flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 max-[389px]:gap-x-2 sm:flex-nowrap sm:py-3', others && '!items-start sm:!flex-wrap')} data-needs-row={row.key} tabIndex={-1}>
      <span className="contents max-[389px]:hidden"><KindChip icon={ICON[row.kind ?? 'jobs']} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-0 [text-wrap:pretty] sm:gap-0.5">
        {/* The whole row opens the spot; the button says what you will do there. */}
        {onOpen
          ? <button type="button" tabIndex={-1} onClick={onOpen} className="break-words text-left text-ui-base font-semibold text-ink after:absolute after:inset-0">{words}</button>
          : row.action
          ? <Link href={row.action.href} tabIndex={-1} className="break-words text-ui-base font-semibold text-ink after:absolute after:inset-0">{words}</Link>
          : row.href
          ? <Link href={row.href} className="break-words text-ui-base font-semibold text-ink underline-offset-4 after:absolute after:inset-0 hover:underline">{words}</Link>
          : <span className="break-words text-ui-base font-semibold text-ink">{words}</span>}
        {row.detail || row.tag ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-ink max-sm:flex-nowrap">
            {row.tag ? <Badge className={cn(TAG[row.tag].className, row.detail && 'max-sm:hidden')}>{TAG[row.tag].label}</Badge> : null}
            {row.detail ? <span className="min-w-0">{sayLate ? <span className="sm:hidden">Overdue · </span> : null}{row.detail}</span> : null}
          </span>
        ) : null}
        {row.others ? (
          <>
            {/* Above the row's own link, so these open and not the row. */}
            <button type="button" aria-expanded={others} onClick={() => setOthers((v) => !v)} className="relative z-10 flex min-h-tap items-center gap-1 self-start text-left text-ui-sm font-semibold text-ink underline underline-offset-4">
              and {row.others.length} other {row.others.length === 1 ? 'problem' : 'problems'}
              <ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0 max-sm:hidden', others && 'rotate-180')} />
            </button>
          </>
        ) : null}
      </span>
      {has ? (
        <span className={cn('relative z-10 flex shrink-0 flex-wrap items-center gap-2', !beside && 'basis-full pl-10 max-[389px]:pl-0 sm:basis-auto sm:pl-0', others && !beside && 'max-sm:order-1')}>
          {phone ? (
            <>
              <a href={phone} className={cn(CONTACT, ACTION_COLORS.call)}>Call</a>
              <a href={phone.replace(/^tel:/, 'sms:')} className={cn(CONTACT, ACTION_COLORS.text)}>Text</a>
            </>
          ) : null}
          {onOpen ? <Button variant={primary ? 'primary' : 'secondary'} className="px-3 max-sm:text-ui-sm sm:px-4" onClick={onOpen} aria-label={`Show ${row.sentence}`}>Show all</Button> : null}
          {row.action ? <Button asChild variant={primary ? 'primary' : 'secondary'} className="px-3 max-sm:text-ui-sm sm:px-4"><Link href={row.action.href}>{row.action.label}</Link></Button> : null}
          {row.planFix ? <FixPayPlanButton {...row.planFix} /> : null}
          {row.reminder?.visit ? <ReminderVisitButton reminderId={row.reminder.id} {...row.reminder.visit} /> : null}
          {row.reminder ? <ReminderDoneButton id={row.reminder.id} /> : null}
          {row.waitingId ? <WaitingButtons id={row.waitingId} /> : null}
        </span>
      ) : null}
      {/* Its own line, so the icon and the button stay up with the first line (a long phone button goes under the list). */}
      {others && row.others ? (
        <ul className="relative z-10 -mt-2 basis-full pl-10 max-[389px]:pl-0 sm:pl-[3.25rem]">
          {row.others.map((o) => <li key={o.href + o.label}><Link href={o.href} className="flex min-h-tap items-center text-ui-sm text-ink underline underline-offset-4"><span className="first-letter:uppercase">{o.label}</span></Link></li>)}
        </ul>
      ) : null}
    </li>
  )
}

/** An empty list that must not say "all caught up": what is coming up and the links under the list stay. */
function Quiet({ title, body, upcoming, footer }: { title?: string; body?: string; upcoming: NeedsYouRow[]; footer?: React.ReactNode }) {
  return (
    <section aria-label="Needs you">
      <Card data-tint="none" className="p-4 sm:p-5 [&:not(:has(a:not([data-print-tasks]),h2,summary))]:hidden">
        {title ? <h2 className="text-ui-lg font-semibold text-ink">{title}</h2> : null}
        {body ? <p className="text-ui-base text-ink">{body}</p> : null}
        {upcoming.length ? <Upcoming rows={upcoming} /> : null}
        <div className="flex flex-wrap items-center gap-x-6">{footer}</div>
      </Card>
    </section>
  )
}

const Upcoming = ({ rows }: { rows: NeedsYouRow[] }) => (
  <details>
    <summary className="min-h-tap cursor-pointer py-2 text-ui-sm font-semibold text-ink">Upcoming ({rows.length})</summary>
    <ul className="divide-y divide-surface-line">{rows.map((r) => <Row key={r.key} row={r} />)}</ul>
  </details>
)

/** What a quiet day shows besides "all caught up": only things the page already has. */
export type QuietDay = { /** Crew bookings already marked done today. */ done?: number; /** The next thing worth doing. */ next?: { label: string; href: string } | null }

function AllCaughtUp({ quiet, cleared, upcoming, footer }: { quiet: QuietDay; cleared: number; upcoming: NeedsYouRow[]; footer?: React.ReactNode }) {
  const did = [cleared > 0 ? `${cleared} cleared` : null, quiet.done ? `${quiet.done} crew ${quiet.done === 1 ? 'job' : 'jobs'} finished` : null].filter(Boolean)
  return (
    <section aria-label="Needs you">
      <Card data-tint="none" className="p-4 sm:p-6">
        <div className="flex items-center gap-3">
          <KindChip icon={CheckCircle2} />
          <div className="min-w-0">
            {/* Before the day has started there is still one thing to do (app/globals.css swaps the words). */}
            <h2 className="text-ui-lg font-semibold text-ink"><span className="quiet-done">You’re all caught up</span><span className="quiet-waiting">Nothing else needs you</span></h2>
            <p className="quiet-done text-ui-base text-ink">Nothing needs you right now. Nice work.</p>
          </div>
        </div>
        {did.length ? <p className="mt-3 border-t border-surface-line pt-3 text-ui-base text-ink"><span className="font-semibold">Done today:</span> {did.join(' · ')}</p> : null}
        {upcoming.length ? (
          <div className="mt-3 border-t border-surface-line pt-3">
            <h3 className="text-ui-sm font-semibold text-ink">Coming up</h3>
            <ul className="divide-y divide-surface-line">{upcoming.slice(0, 3).map((r) => <Row key={r.key} row={r} />)}</ul>
            {upcoming.length > 3 ? <p className="text-ui-sm text-ink">+ {upcoming.length - 3} more later</p> : null}
          </div>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2">
          {quiet.next ? <Button asChild variant="secondary"><Link href={quiet.next.href}>{quiet.next.label}</Link></Button> : null}
          {footer}
        </div>
      </Card>
    </section>
  )
}

/**
 * Today's ONE "Needs you" list (lib/needs-you-strip.ts `buildNeedsYouList`): a sentence and one button each, most urgent first,
 * five on screen and "See all (N)". Only the first button is filled: it is the next thing to tap. Every row is decided and gated
 * on the server. Borrowed: one ranked queue whose items leave when resolved (Linear Inbox), urgent on top with a tap to act
 * (Jobber "To do"), later things folded away (Asana My Tasks "Upcoming").
 */
export function NeedsYouStrip({ list, quiet, footer, progressKey }: { list: NeedsYouList; /** What an empty list says (left out = nothing, e.g. a new company still setting up). */ quiet?: QuietDay | null; /** A small link under the list (Print tasks). */ footer?: React.ReactNode; /** "<company day>|<storage name>": draws what was cleared today. */ progressKey?: string }) {
  const [all, setAll] = useState(false)
  const [kind, setKind] = useState<NeedsYouKind | 'all'>('all')
  const card = useRef<HTMLElement>(null)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  // "Show all" removes its own button: the keyboard goes on to the first row it opened.
  useEffect(() => {
    if (!focusKey) return
    const row = card.current?.querySelector<HTMLElement>(`[data-needs-row="${focusKey}"]`)
    ;(row?.querySelector<HTMLElement>('a:not([tabindex="-1"]), button:not([tabindex="-1"])') ?? row)?.focus()
    setFocusKey(null)
  }, [focusKey])
  const cleared = useCleared(list, progressKey)
  const { rows, upcoming, more, total, hiddenOldAppointments } = list
  if (total === 0 && hiddenOldAppointments === 0) {
    // Something could not be read: nothing listed is not the same as nothing to do.
    if (list.partial) return <Quiet title="Couldn’t check everything" body="Reload to try again." upcoming={upcoming} footer={footer} />
    // A new company still setting up hears no "all caught up", but keeps what it can do from here.
    if (!quiet) return upcoming.length || footer ? <Quiet upcoming={upcoming} footer={footer} /> : null
    return <AllCaughtUp quiet={quiet} cleared={cleared} upcoming={upcoming} footer={footer} />
  }
  const progress = cleared > 0 ? (
    <div className="pt-1">
      <p className="text-ui-sm font-medium text-ink">{cleared} of {cleared + total} done today</p>
      <FillBar share={cleared / (cleared + total)} className="mt-1 h-1.5" />
    </div>
  ) : null
  // Chips only for a list too long to take in, with more than one kind in it.
  const present = KINDS.filter((k) => rows.some((r) => r.kind === k.value))
  const chips = rows.length > NEEDS_YOU_SHOWN && present.length > 1
  const picked = chips && kind !== 'all' ? rows.filter((r) => r.kind === kind) : rows
  // The short list folds alike rows into one line; "See all" and the chips list every one.
  const shown = all ? picked : (kind === 'all' || !chips ? foldRows(picked, list.groups) : picked).slice(0, NEEDS_YOU_SHOWN)
  const open = (id: string) => { setKind('all'); setAll(true); setFocusKey(rows.find((r) => r.group === id)?.key ?? null) }
  const beyond = (list.groups ?? []).filter((g) => g.beyond > 0 && (kind === 'all' || g.row.kind === kind))
  const beyondOf = (k: NeedsYouKind) => (list.groups ?? []).reduce((t, g) => t + (g.row.kind === k ? g.beyond : 0), 0)
  const pickedTotal = kind === 'all' ? total : picked.length + beyondOf(kind)
  const hasMore = all || picked.length > NEEDS_YOU_SHOWN || beyond.length > 0 || (kind === 'all' && (more.length > 0 || hiddenOldAppointments > 0))
  return (
    <section aria-label="Needs you" ref={card}>
      <Card data-tint="none" className="p-4 sm:p-5">
        <h2 className="text-ui-lg font-semibold text-ink">{total === 0 ? 'Nothing needs you now' : <><span className="mr-1 inline-block rounded-ui bg-red-100 px-2 text-ui-value tabular-nums text-red-900">{total}</span> {total === 1 ? 'thing needs' : 'things need'} you</>}</h2>
        {total > 1 ? <p className="hidden text-ui-sm text-ink sm:block">Urgent things first.</p> : null}
        {progress}
        {chips ? (
          <div className={cn('mt-2 overflow-x-auto', !all && 'max-sm:hidden')}>
            <Segmented<NeedsYouKind | 'all'> label="Show" className="[&>button]:flex-none" value={kind} onChange={(v) => { setKind(v); setAll(false) }} items={[{ value: 'all', label: `All ${total}` }, ...present.map((k) => ({ value: k.value, label: `${k.label} ${rows.filter((r) => r.kind === k.value).length + beyondOf(k.value)}` }))]} />
          </div>
        ) : null}
        <ul className="divide-y divide-surface-line">{shown.map((r, i) => <Row key={r.key} row={r} primary={i === 0} onOpen={'opens' in r && r.opens && !r.action ? () => open((r as { opens: { id: string } }).opens.id) : undefined} />)}</ul>
        {all ? beyond.map((g) => g.href
          ? <Link key={g.id} href={g.href} className="flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">{g.more}</Link>
          : <p key={g.id} className="pt-2 text-ui-sm text-ink">+ {g.more}</p>) : null}
        {all ? (
          <>
            {more.map((m) => <p key={m.group} className="pt-2 text-ui-sm text-ink">+ {m.count} more in {m.group}</p>)}
            {hiddenOldAppointments > 0 ? <CloseOutAppointments hidden={hiddenOldAppointments} /> : null}
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-6">
        {hasMore ? (
          <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">
            {all ? 'Show less' : `See all (${pickedTotal})`}
          </button>
        ) : null}
          {footer}
        </div>
        {upcoming.length > 0 ? <Upcoming rows={upcoming} /> : null}
      </Card>
    </section>
  )
}
