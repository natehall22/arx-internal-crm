'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowRight, ArrowUp, ChevronDown, FileCheck2, MapPin, Phone } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { BoardColumns, type BoardColumn } from '@/components/ui/board'
import { TradeChip, TradeDot } from '@/components/ui/trade-chip'
import { useState } from 'react'

import { alertClass, statusClass, type StatusKey } from '@/lib/color-code'

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { groupColumnByDevelopment } from '@/lib/development-board'
import { formatDateDue, formatPrice } from '@/lib/format'
import { townOf } from '@/lib/dispatch-week'
import { openInPanel } from '@/components/ui/side-panel'
import { propertyMapHref } from '@/lib/properties'
import { JobCatchUpLine } from '@/components/ops/JobCatchUp'
import { jobNextStepGap } from '@/lib/job-catch-up'
import { isJobPastDue, JOB_STATUS_CONFIG, resumeStatusForJob } from '@/lib/job-status'
import { canShowCompletionCertificateBoardLink, opsJobCompletionCertificateHref } from '@/lib/ops-completion-cert-link'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { cn } from '@/lib/cn'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { boardJobCollection } from '@/lib/job-status'
import { isPaidUp, isStuck, ownerInitials, rowAging, type WorkBoardTargets, type WorkClock, type WorkGroup, type WorkGroupKey } from '@/lib/ops-groups'

/** Each stage's color (lib/color-code.ts). The word is always there too. */
export const STAGE_STATUS: Record<WorkGroupKey, StatusKey> = { to_schedule: 'sold', scheduled: 'scheduled', in_progress: 'in_progress', to_collect: 'done', done: 'paid' }

/** Cards across the page when one stage has it to itself. */
const CARD_GRID = 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'

/** A column shows this many cards, then this many more per "Show more" (so 200 jobs stay quick). */
const COLUMN_CAP = 20

/** The computer table's columns: ONE template for the heading row and every job row. Very wide screens give the address its own. */
const TABLE_COLS =
  'xl:grid xl:grid-cols-[minmax(0,1fr)_6rem_6.25rem_9.5rem_5.25rem_3.25rem_10.75rem] xl:items-center xl:gap-x-3 min-[1700px]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_6.25rem_7rem_11rem_5.5rem_3.25rem_11.5rem]'

const BUTTON = buttonVariants({ variant: 'secondary' })
/** Collecting money is the one gold button: solid on the job that needs it most, a quiet outline (gold on hover) on the rest. */
const MONEY_BUTTON = buttonVariants()
const MONEY_QUIET = cn(BUTTON, 'hover:!border-accent hover:!bg-accent-soft')
/** Buttons on a computer card or row are a little shorter than a phone's. */
const COMPACT = 'lg:min-h-8 lg:py-1'
const ICON_BUTTON = cn(buttonVariants({ variant: 'secondary', size: 'icon' }), 'shrink-0 px-0 lg:min-h-8 lg:min-w-9 lg:py-0')

export type WorkOwners = {
  /** Active office / production people, for the owner picker and the initials. */
  people: Array<{ id: string; name: string }>
  /** Names of owners who are not in the picker list (a person who is no longer active), so a job never shows a blank owner. */
  others?: Array<{ id: string; name: string }>
  defaultOwnerId: string | null
  /** May change an owner (jobs:edit). Without it the initials are plain text. */
  canEdit: boolean
  onChange: (jobId: string, userId: string | null) => void
}

export type WorkListContext = {
  clock: WorkClock
  targets: WorkBoardTargets
  owners: WorkOwners
  onSchedule: (job: OpsBoardJob) => void
  /** Put a paused job back where it was (the same status write the job page's Resume uses). */
  onResume: (job: OpsBoardJob) => void
  /** The company's trades in color order, for the trade dots. */
  tradeList?: ReadonlyArray<{ slug: string; label: string }>
  /** May see company dollar totals (`reports:financials`): column totals. */
  showTotals?: boolean
  /** The state most of the company's jobs are in: left off their addresses. */
  homeState?: string | null
  /** A search or chip filter is on: development cards open by themselves. */
  filtering?: boolean
  /** Open a job in the side panel. Left out = rows go to the job page. */
  onOpen?: (jobId: string) => void
}

/** The one thing to do with a job from the list. */
function needsSchedule(job: OpsBoardJob, group: WorkGroupKey): boolean {
  return group === 'to_schedule' || (group === 'scheduled' && (!job.scheduled_date || (!job.assigned_crew && !job.assigned_sub)))
}

/** Owner initials; with edit rights a tap opens a picker (the existing owner route saves it). "No owner" when neither the job nor the company has one. */
function OwnerChip({ job, owners, inTable = false }: { job: OpsBoardJob; owners: WorkOwners; /** A table row on a wide screen: its column heading says "Owner". */ inTable?: boolean }) {
  const [editing, setEditing] = useState(false)
  const id = effectiveOwnerId(job, owners.defaultOwnerId)
  const name = [...owners.people, ...(owners.others ?? [])].find((p) => p.id === id)?.name ?? null
  // An owner we cannot name is a person who left: say so, never a bare mark.
  const label = id ? (name ? ownerInitials(name) : 'Former user') : 'No owner'
  const long = Boolean(id && !name)
  const full = id ? `Owner: ${name ?? 'Former user'}` : 'No owner'
  if (editing && owners.canEdit) {
    return (
      <select
        autoFocus
        aria-label={`Owner of ${job.job_number}`}
        defaultValue={job.owner_user_id ?? ''}
        onBlur={() => setEditing(false)}
        onChange={(e) => {
          owners.onChange(job.id, e.target.value || null)
          setEditing(false)
        }}
        className="min-h-tap w-36 rounded-ui border border-surface-line bg-surface pl-2 text-ui-base text-ink"
      >
        <option value="">{owners.defaultOwnerId ? 'Company default' : 'No owner'}</option>
        {owners.people.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
    )
  }
  const cls = cn('inline-flex h-11 min-w-[44px] items-center justify-center rounded-box px-1 text-center text-ui-sm font-semibold', long ? 'h-auto min-h-11 max-w-[5rem] leading-4' : 'lg:h-8 lg:min-w-8', id ? 'bg-accent-soft text-accent' : 'bg-red-50 text-red-900')
  // No owner shows a dash under the "Owner" title (the title already says what is missing; aria-label says it in words).
  const shown = id ? label : '—'
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span className={cn('text-ui-sm leading-none text-ink', inTable && 'xl:hidden')} aria-hidden="true">Owner</span>
      {owners.canEdit ? (
        <button type="button" onClick={() => setEditing(true)} aria-label={`${full}. Change owner`} title={full} data-testid="owner-chip" className={cn(cls, 'hover:ring-1 hover:ring-accent')}>{shown}</button>
      ) : (
        <span title={full} aria-label={full} data-testid="owner-chip" className={cls}>{shown}</span>
      )}
    </div>
  )
}

/** The street and town; the state only when it is not the company's usual one. An address we cannot split is shown as typed. */
export function shortAddress(address: string | null | undefined, homeState?: string | null): string {
  const text = address ?? ''
  const town = townOf(text)
  if (!town) return text
  const state = stateOf(text)
  return `${text.split(',')[0].trim()} · ${town}${state && state !== homeState ? ` ${state}` : ''}`
}
export const stateOf = (address: string | null | undefined): string | null => /\b([A-Z]{2})(\s+\d{5}(-\d{4})?)?\s*$/.exec(address ?? '')?.[1] ?? null

/**
 * THE one status a job wears, on ONE line: the thing to act on first, in a few words (`full` = the whole sentence, on hover and
 * for screen readers). Amber = waiting on a date or crew; red = overdue, stuck or a problem.
 */
function jobStatusMark(job: OpsBoardJob, group: WorkGroupKey, ctx: WorkListContext, paid: boolean) {
  const aging = rowAging(job, group, ctx.clock, ctx.targets)
  const gap = jobNextStepGap(job)
  const words = (short: string, full: string) =>
    short === full ? <span className="truncate">{short}</span> : <><span aria-hidden="true" className="truncate">{short}</span><span className="sr-only">{full}</span></>
  const alert = (level: 'problem' | 'warning', short: string, full = short) => (
    <Badge data-aging={aging.level} title={full} className={cn('max-w-full whitespace-nowrap', alertClass(level).pill)}>{words(short, full)}</Badge>
  )
  if (job.status === 'on_hold') return <Badge className={statusClass('on_hold').pill}>On hold</Badge>
  if (paid) return <Badge className={statusClass('paid').pill}>Paid — close out</Badge>
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`
  const n = aging.days ?? 0
  // The same words for the same stage whether it is slow or stuck; the color says which.
  const age = () =>
    group === 'to_schedule' ? `No date · ${days(n)}` : group === 'scheduled' ? `${days(n)} late` : group === 'to_collect' ? `Unpaid ${days(n)}` : `Started ${days(n)} ago`
  const full = () => (group === 'scheduled' ? aging.label : `${age()}${aging.level === 'red' ? ' · Stuck' : aging.level === 'amber' ? ' · Slow' : ''}`)
  // Job catch-up knows why it is stuck: that sentence is the status.
  if (job.catch_up?.stuck && gap) return alert('problem', gap)
  if (aging.level === 'red') return alert('problem', age(), full())
  if (gap) return alert('warning', gap)
  if (group === 'to_schedule') return alert('warning', n ? `No date · ${days(n)}` : 'Needs scheduling')
  if (aging.level === 'amber') return alert('warning', age(), full())
  if (!n) return null
  return <span data-aging="none" className="truncate text-ui-sm font-medium">{group === 'to_collect' ? `Finished ${days(n)} ago` : age()}</span>
}

/**
 * One job, drawn as a board card or a list row (a table row on a wide screen): customer, number, address, trade, date, one status,
 * owner, the price (the server leaves it out for people without money access) and at most one next-step button. Every button lands on
 * a screen that already exists: Schedule -> the job's crew card, Collect payment -> its payments card. A tap anywhere else opens the job.
 * `lead` = the job in its column that needs the money button most.
 */
export function WorkRow({ job, group, ctx, layout = 'row', lead = false }: { job: OpsBoardJob; group: WorkGroupKey; ctx: WorkListContext; layout?: 'card' | 'row'; lead?: boolean }) {
  const paid = group === 'to_collect' && isPaidUp(job as never)
  const overdue = isJobPastDue(job)
  const stuck = isStuck(job as never, group, ctx.clock, ctx.targets)
  const router = useRouter()
  // The whole card opens the job; anything interactive inside (links, buttons, the owner picker) keeps its own action.
  const openJob = (e: import("react").MouseEvent<HTMLLIElement>) => {
    if ((e.target as HTMLElement).closest('a, button, select, input, textarea, label, [role="button"]')) return
    if (e.shiftKey || e.altKey) return
    // Only a selection made inside this card blocks the tap (a stale one elsewhere on the page must not).
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed && sel.toString() && e.currentTarget.contains(sel.anchorNode)) return
    if (e.metaKey || e.ctrlKey) {
      window.open(`/ops/jobs/${job.id}`, '_blank', 'noopener')
      return
    }
    if (ctx.onOpen) ctx.onOpen(job.id)
    else router.push(`/ops/jobs/${job.id}`)
  }
  const inPanel = ctx.onOpen ? openInPanel(() => ctx.onOpen!(job.id)) : undefined
  const button = cn(BUTTON, COMPACT)
  const action =
    job.status === 'on_hold' ? (
      <button type="button" onClick={() => ctx.onResume(job)} title={`Resume to ${JOB_STATUS_CONFIG[resumeStatusForJob(job)].label}`} className={button}>Resume<ArrowRight aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />{JOB_STATUS_CONFIG[resumeStatusForJob(job)].label}</button>
    ) : needsSchedule(job, group) ? (
      <button type="button" onClick={() => ctx.onSchedule(job)} className={button}>Schedule</button>
    ) : group === 'to_collect' && !paid ? (
      <Link href={`/ops/jobs/${job.id}#payments-section`} className={cn(lead ? MONEY_BUTTON : MONEY_QUIET, COMPACT)}>Collect payment</Link>
    ) : paid ? (
      <Link href={`/ops/jobs/${job.id}`} className={button}>Close out</Link>
    ) : null
  const certificate = (group === 'to_collect' && canShowCompletionCertificateBoardLink(job.status)) || (group === 'done' && job.status === 'collected')
  const certificateLink = certificate ? (
    <Link href={opsJobCompletionCertificateHref(job.id)} prefetch={false} aria-label="Email certificate" title="Email certificate" className={ICON_BUTTON}>
      <FileCheck2 aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
    </Link>
  ) : null
  const status = group === 'done' ? null : jobStatusMark(job, group, ctx, paid)
  const date = job.scheduled_date && group !== 'done' ? (
    <span className={cn('whitespace-nowrap tabular-nums', overdue && 'font-semibold text-red-800')}>{formatDateDue(job.scheduled_date, ctx.clock.todayYmd)}</span>
  ) : group === 'scheduled' || (group === 'to_schedule' && layout === 'row') ? (
    <span className="whitespace-nowrap">No date yet</span>
  ) : null
  // Two trades never stack: the first, and how many more (named on hover and to screen readers).
  const [first, ...rest] = job.trades ?? []
  const trades = first ? (
    <span className="flex min-w-0 items-center gap-1" title={job.trades!.map((t) => t.label).join(', ')}>
      <TradeChip slug={first.slug} list={ctx.tradeList} className="min-w-0 max-w-full">{first.label}</TradeChip>
      {rest.length ? <span className="shrink-0 text-ui-sm font-semibold"><span aria-hidden="true">+{rest.length}</span><span className="sr-only">{rest.map((t) => t.label).join(', ')}</span></span> : null}
    </span>
  ) : null
  // Money already in: what is left, with the price beside it in words.
  const money = ctx.showTotals && group === 'to_collect' && !paid && job.sale_amount && (job.collected_cents ?? 0) > 0 ? boardJobCollection(job).remainingCents : 0
  const price = job.sale_amount ? (
    <span className="min-w-0 whitespace-nowrap tabular-nums leading-4">
      <span className="block text-ui-base font-semibold">{formatPrice(job.sale_amount)}</span>
      {money > 0 ? <span className="block text-ui-sm">{formatPrice(money / 100)} left</span> : null}
    </span>
  ) : null
  // A board card says the trade with a dot in its color (the words on hover and to a screen reader), so three cards fit a screen.
  const words = job.trades?.map((t) => t.label).join(', ')
  const dots = first ? (
    <span className="flex shrink-0 items-center gap-0.5" title={words}>
      {job.trades!.map((t) => <TradeDot key={t.slug} slug={t.slug} list={ctx.tradeList} />)}
      <span className="sr-only">{words}</span>
    </span>
  ) : null
  const address = <p className="truncate" title={job.address_text}>{shortAddress(job.address_text, ctx.homeState)}</p>
  const number = <span className="whitespace-nowrap text-ui-sm font-normal tabular-nums">{job.job_number}</span>
  const name = `${job.priority === 'urgent' ? 'Urgent · ' : ''}${job.customer?.name || '—'}`
  const title = (
    // A full tap target on a phone even when the name fits one line.
    <Link href={`/ops/jobs/${job.id}`} onClick={inPanel} title={name} aria-label={layout === 'card' ? `${name} ${job.job_number}` : undefined} className="block min-h-tap text-ui-base font-semibold text-ink hover:underline lg:min-h-0">
      <span className="line-clamp-2 break-words lg:line-clamp-1">{name}{layout === 'row' ? <> {number}</> : null}</span>
    </Link>
  )
  const owner = group === 'done' ? null : <OwnerChip job={job} owners={ctx.owners} inTable={layout === 'row'} />
  const actions = action || certificateLink ? <>{action}{certificateLink}</> : null
  // Computer, on hover or keyboard focus: call the customer or open the map without opening the job. Their room is always kept.
  const quick = 'inline-flex h-8 w-7 items-center justify-center rounded-ui text-ink hover:bg-inset focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'
  const quickActions = group === 'done' ? null : (
    <span className="ml-auto hidden shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/job:opacity-100 motion-reduce:transition-none lg:flex">
      {job.customer?.phone ? <a href={`tel:${job.customer.phone}`} aria-label={`Call ${job.customer.name}`} title={`Call ${job.customer.phone}`} className={quick}><Phone aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /></a> : null}
      {job.address_text ? <a href={propertyMapHref({ lat: null, lng: null, address_text: job.address_text })} target="_blank" rel="noopener noreferrer" aria-label={`Map of ${job.address_text}`} title="Open map" className={quick}><MapPin aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /></a> : null}
    </span>
  )
  const shared = { 'data-job-id': job.id, 'data-stuck': stuck ? 'true' : undefined, onClick: openJob }

  if (layout === 'card') {
    return (
      <li {...shared} className="look-card ui-settle group/job flex min-w-0 cursor-pointer flex-col gap-1 rounded-card border border-surface-line bg-surface p-2.5 text-ink shadow-card transition hover:border-accent hover:shadow-md motion-safe:hover:-translate-y-0.5">
        <div className="min-w-0 text-ui-sm">
          {/* The number drops under the name before the name is ever cut short. */}
          <div className="flex min-w-0 flex-wrap items-start gap-x-1.5">
            <div className="flex min-w-0 max-w-full grow items-start gap-1.5 [&>a]:min-w-0 [&>span:first-child]:mt-2">
              {dots}
              {title}
            </div>
            <span className="mt-0.5">{number}</span>
          </div>
          <div className="max-lg:-mt-2.5">{address}</div>
        </div>
        {status || date ? <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-ui-sm">{status ? <div className="flex min-w-0">{status}</div> : null}{date ? <span className={status ? 'ml-auto' : undefined}>{date}</span> : null}</div> : null}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="lg:truncate" /> : null}
        {price || owner ? (
          <div className="flex min-w-0 items-center gap-x-1">
            {price}
            {quickActions}
            <span className="ml-auto lg:ml-0 lg:empty:ml-auto">{owner}</span>
          </div>
        ) : null}
        {actions ? <div className="flex gap-2 [&>*:first-child]:grow">{actions}</div> : null}
      </li>
    )
  }
  // Below the table width the same cells wrap: name and price first, then trade, date, status and owner, then the button.
  return (
    <li {...shared} className={cn('group/job flex min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-3 text-ui-sm text-ink hover:bg-inset sm:px-4 xl:py-1.5', TABLE_COLS)}>
      <div className="order-1 min-w-0 grow basis-[calc(100%-8rem)] xl:order-none">
        {title}
        <div className="min-[1700px]:hidden">{address}</div>
      </div>
      <div className="hidden min-w-0 min-[1700px]:block">{address}</div>
      <div className={cn('order-3 min-w-0 xl:order-none', !trades && 'hidden xl:block')}>{trades}</div>
      <div className={cn('order-3 xl:order-none', (!date || (group === 'to_schedule' && !job.scheduled_date)) && 'hidden xl:block')}>{date}</div>
      <div className={cn('order-3 min-w-0 empty:hidden xl:order-none xl:empty:block', job.catch_up && 'basis-full xl:basis-auto')}>
        {status ? <div className="flex min-w-0">{status}</div> : null}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="mt-1 xl:truncate" /> : null}
      </div>
      <div className={cn('order-2 ml-auto text-right xl:order-none xl:ml-0', !price && 'hidden xl:block')}>{price}</div>
      <div className={cn('order-4 ml-auto xl:order-none xl:ml-0', !owner && 'hidden xl:block')}>{owner}</div>
      <div className={cn('order-5 flex basis-full gap-2 xl:order-none xl:basis-auto xl:justify-end [&>*:first-child]:grow', !actions && 'hidden xl:flex')}>{actions}</div>
    </li>
  )
}

/** A stage's jobs: cards (board) or divided rows (list). A builder's development keeps its own card between them. */
function Rows({ jobs, group, ctx, layout, gridClass }: { jobs: OpsBoardJob[]; group: WorkGroupKey; ctx: WorkListContext; layout: 'card' | 'row'; gridClass?: string }) {
  const [cap, setCap] = useState(COLUMN_CAP)
  const shown = ctx.filtering ? jobs : jobs.slice(0, cap)
  // The one gold "Collect payment" of the stage: the first job (most urgent first) that still has money to come.
  const lead = group === 'to_collect' ? jobs.find((j) => j.status !== 'on_hold' && !isPaidUp(j as never))?.id : undefined
  const blocks: Array<{ key: string; jobs: OpsBoardJob[] } | Extract<ReturnType<typeof groupColumnByDevelopment<OpsBoardJob>>[number], { kind: 'development' }>> = []
  for (const entry of groupColumnByDevelopment(shown)) {
    if (entry.kind !== 'job') { blocks.push(entry); continue }
    const last = blocks[blocks.length - 1]
    if (last && !('kind' in last)) last.jobs.push(entry.job)
    else blocks.push({ key: entry.job.id, jobs: [entry.job] })
  }
  const card = (list: OpsBoardJob[], key: string) =>
    layout === 'card' ? (
      <ul key={key} className={cn('grid gap-3 lg:gap-2', gridClass)}>
        {list.map((job) => <WorkRow key={job.id} job={job} group={group} ctx={ctx} layout="card" lead={job.id === lead} />)}
      </ul>
    ) : (
      <ul key={key} className="divide-y divide-surface-line">
        {list.map((job) => <WorkRow key={job.id} job={job} group={group} ctx={ctx} lead={job.id === lead} />)}
      </ul>
    )
  return (
    <div className={layout === 'card' ? 'space-y-3 lg:space-y-2' : 'divide-y divide-surface-line'}>
      {blocks.map((b) =>
        'kind' in b ? (
          <DevelopmentGroupCard key={b.key} name={b.name} builder={b.builder} customerId={b.customerId} jobs={b.jobs} forceOpen={ctx.filtering} renderJob={(job) => card([job], job.id)} />
        ) : (
          card(b.jobs, b.key)
        )
      )}
      {shown.length < jobs.length ? <Button variant="secondary" className="w-full" onClick={() => setCap((c) => c + COLUMN_CAP)}>Show {Math.min(COLUMN_CAP, jobs.length - shown.length)} more</Button> : null}
    </div>
  )
}

/** A column's money: what is still owed in To collect, else the jobs' prices. Nothing for people without money access, and never $0. */
function columnTotal(jobs: OpsBoardJob[], group: WorkGroupKey): string | null {
  const cents = jobs.reduce((sum, j) => sum + (group === 'to_collect' ? Math.max(0, j.sale_amount ? boardJobCollection(j).remainingCents : 0) : Math.round((j.sale_amount || 0) * 100)), 0)
  if (cents <= 0) return null
  return `$${Math.round(cents / 100).toLocaleString('en-US')}${group === 'to_collect' ? ' due' : ''}`
}

const doneNote = (older: number) => `Closed in the last 30 days${older > 0 ? ` · ${older} older, search to find them` : ''}`

/**
 * The jobs, as a BOARD (a column per stage on a computer, stacked stages on a phone) or a LIST (a table on a computer). Empty stages
 * are slim rails on the board and left out of the list; Done is folded in both. With one stage picked (`only`) its jobs take the whole
 * width. `doneOlder` = closed jobs older than 30 days, found by search.
 */
export function WorkList({
  view,
  only = null,
  groups,
  ctx,
  doneOpen,
  onDoneToggle,
  doneOlder,
  onClearFilters,
}: {
  view: 'board' | 'list'
  only?: WorkGroupKey | null
  groups: Array<WorkGroup<OpsBoardJob>>
  ctx: WorkListContext
  doneOpen: boolean
  onDoneToggle: (open: boolean) => void
  doneOlder: number
  /** A search or filter is on: the no-match card offers to clear it. */
  onClearFilters?: () => void
}) {
  // The table's own order (date or price); off = most urgent first, as the board.
  const [sort, setSort] = useState<{ by: 'date' | 'price'; down: boolean } | null>(null)
  const sorted = (jobs: OpsBoardJob[]) => {
    if (!sort || view !== 'list') return jobs
    const key = (j: OpsBoardJob) => (sort.by === 'date' ? (j.scheduled_date ?? '') : Number(j.sale_amount ?? 0))
    // Jobs with no date or price stay at the end either way.
    return [...jobs].sort((a, b) => Number(!key(a)) - Number(!key(b)) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort.down ? -1 : 1))
  }
  const sortButton = (by: 'date' | 'price', label: string, className?: string) => (
    <button
      type="button"
      onClick={() => setSort((s) => (s?.by !== by ? { by, down: by === 'price' } : s.down === (by === 'price') ? { by, down: !s.down } : null))}
      aria-label={`Sort by ${label.toLowerCase()}${sort?.by === by ? `, now ${sort.down ? 'high to low' : 'low to high'}` : ''}`}
      className={cn('inline-flex min-h-9 items-center gap-1 rounded-ui font-semibold hover:underline', className)}
    >
      {label}
      {sort?.by === by ? (sort.down ? <ArrowDown aria-hidden="true" className="h-4 w-4" /> : <ArrowUp aria-hidden="true" className="h-4 w-4" />) : null}
    </button>
  )
  const shownGroups = only ? groups.filter((g) => g.key === only) : groups
  const open = shownGroups.filter((g) => g.key !== 'done')
  const done = shownGroups.find((g) => g.key === 'done')?.jobs ?? []
  // Nothing closed = nothing drawn, unless a link asked for Done.
  const hasDone = done.length > 0 || doneOlder > 0 || doneOpen
  const nothing = open.every((g) => g.jobs.length === 0) && done.length === 0
  if (nothing && !doneOpen) {
    return <EmptyState title={onClearFilters ? 'No jobs match.' : 'No jobs yet.'} body={onClearFilters ? undefined : 'A job shows up here when a sale is signed.'} action={onClearFilters ? <Button variant="secondary" onClick={onClearFilters}>Clear filters</Button> : undefined} />
  }
  const doneBody = (layout: 'card' | 'row') => (done.length === 0 ? <p className="px-4 py-2 text-ui-base text-ink">No completed jobs found.</p> : <Rows jobs={sorted(done)} group="done" ctx={ctx} layout={layout} gridClass={only ? CARD_GRID : undefined} />)

  if (view === 'board' && !only) {
    const columns: BoardColumn[] = shownGroups
      .filter((g) => g.key !== 'done' || hasDone)
      .map((g) => ({
        key: g.key,
        id: `work-group-${g.key}`,
        // A column is narrow: the tile's own words for this stage.
        label: g.key === 'to_schedule' ? 'To schedule' : g.label,
        color: statusClass(STAGE_STATUS[g.key]).solid,
        count: g.jobs.length,
        total: ctx.showTotals && g.key !== 'done' ? columnTotal(g.jobs, g.key) : null,
        fold: g.key === 'done' ? { open: doneOpen, onToggle: onDoneToggle, note: doneNote(doneOlder) } : undefined,
        children: g.key === 'done' ? doneBody('card') : <Rows jobs={g.jobs} group={g.key} ctx={ctx} layout="card" />,
      }))
    return <BoardColumns columns={columns} />
  }

  const layout = view === 'board' ? 'card' : 'row'
  const heading = (g: WorkGroup<OpsBoardJob>) => (
    <>
      <span aria-hidden="true" className={cn('h-5 w-1.5 shrink-0 rounded-full', statusClass(STAGE_STATUS[g.key]).solid)} />
      {g.label}
      <span data-testid="group-count" className="text-ui-sm font-semibold tabular-nums">{g.jobs.length}</span>
      {ctx.showTotals && g.key !== 'done' && columnTotal(g.jobs, g.key) ? <span data-testid="column-total" className="text-ui-sm font-medium tabular-nums">{columnTotal(g.jobs, g.key)}</span> : null}
    </>
  )
  const table = layout === 'row'
  const sections = (
    <>
      {open.filter((g) => g.jobs.length > 0).map((g) => (
        <section key={g.key} id={`work-group-${g.key}`} aria-labelledby={`work-group-h-${g.key}`} data-group={g.key} className="scroll-mt-28">
          <h2 id={`work-group-h-${g.key}`} className={cn('flex flex-wrap items-center gap-2 font-semibold text-ink', table ? 'border-t border-surface-line bg-inset px-3 py-1.5 text-ui-base sm:px-4' : 'mb-2 text-ui-lg')}>{heading(g)}</h2>
          <Rows jobs={sorted(g.jobs)} group={g.key} ctx={ctx} layout={layout} gridClass={CARD_GRID} />
        </section>
      ))}
      {hasDone && (!only || only === 'done') ? (
        <details id="work-group-done" data-group="done" open={doneOpen} onToggle={(e) => onDoneToggle((e.currentTarget as HTMLDetailsElement).open)} className={cn('group scroll-mt-28', table && 'border-t border-surface-line')}>
          <summary className={cn('flex min-h-tap cursor-pointer select-none list-none flex-wrap items-center gap-x-2 font-semibold text-ink [&::-webkit-details-marker]:hidden', table ? 'px-3 text-ui-base sm:px-4' : 'text-ui-lg')}>
            <ChevronDown aria-hidden="true" className="h-5 w-5 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none" strokeWidth={1.75} />
            {heading({ key: 'done', label: 'Done', jobs: done })}
            <span className="text-ui-sm font-normal">{doneNote(doneOlder)}</span>
          </summary>
          <div className={table ? undefined : 'mt-2'}>{doneBody(layout)}</div>
        </details>
      ) : null}
    </>
  )
  if (!table) return <div className="space-y-6">{sections}</div>
  // ONE table: the heading row stays at the top under the search box while the jobs scroll.
  return (
    <div data-testid="job-table" className="look-card rounded-card border border-surface-line bg-surface shadow-card">
      <div data-testid="table-head" className={cn('sticky top-[3.75rem] z-10 hidden rounded-t-card bg-surface px-4 py-0.5 text-ui-sm font-semibold text-ink', TABLE_COLS)}>
        <span>Customer</span><span className="hidden min-[1700px]:block">Address</span><span>Work</span>{sortButton('date', 'Date', 'justify-self-start')}<span>Status</span>{sortButton('price', 'Price', 'justify-self-end')}<span>Owner</span><span />
      </div>
      {sections}
    </div>
  )
}
