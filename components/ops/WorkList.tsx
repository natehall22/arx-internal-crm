'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, ChevronDown, MapPin, Phone } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ListCard, ListRow } from '@/components/ui/list'
import { BoardColumns, type BoardColumn } from '@/components/ui/board'
import { TradeChip } from '@/components/ui/trade-chip'
import { useState } from 'react'

import { alertClass, statusClass, type StatusKey } from '@/lib/color-code'

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { groupColumnByDevelopment } from '@/lib/development-board'
import { formatDate, formatMoney } from '@/lib/format'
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

/** A column shows this many cards until "Show more" (a filter or search shows every match). */
const COLUMN_CAP = 30

/** The computer table's columns: ONE template for the heading row and every job row. */
const TABLE_COLS = 'xl:grid xl:grid-cols-[minmax(0,2.2fr)_6.75rem_6.25rem_minmax(0,1.4fr)_5.75rem_6rem_9rem] xl:items-center xl:gap-x-3'

const BUTTON = buttonVariants({ variant: 'secondary' })
/** Collecting money is the one gold button. */
const MONEY_BUTTON = buttonVariants()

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
function OwnerChip({ job, owners }: { job: OpsBoardJob; owners: WorkOwners }) {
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
      <span className="text-ui-sm leading-none text-ink" aria-hidden="true">Owner</span>
      {owners.canEdit ? (
        <button type="button" onClick={() => setEditing(true)} aria-label={`${full}. Change owner`} title={full} data-testid="owner-chip" className={cn(cls, 'hover:ring-1 hover:ring-accent')}>{shown}</button>
      ) : (
        <span title={full} aria-label={full} data-testid="owner-chip" className={cls}>{shown}</span>
      )}
    </div>
  )
}

/** THE one status a job wears: the thing to act on first, in words. Amber = waiting on a date or crew; red = overdue, stuck or a problem. */
function jobStatusMark(job: OpsBoardJob, group: WorkGroupKey, ctx: WorkListContext, paid: boolean) {
  const aging = rowAging(job, group, ctx.clock, ctx.targets)
  const gap = jobNextStepGap(job)
  const alert = (level: 'problem' | 'warning', text: string) => <Badge data-aging={aging.level} className={cn('max-w-full', alertClass(level).pill)}>{text}</Badge>
  if (job.status === 'on_hold') return <Badge className={statusClass('on_hold').pill}>On hold</Badge>
  if (paid) return <Badge className={statusClass('paid').pill}>Paid — close out</Badge>
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`
  // Job catch-up knows why it is stuck: that sentence is the status.
  if (job.catch_up?.stuck && gap) return alert('problem', gap)
  if (aging.level === 'red') return alert('problem', group === 'to_schedule' ? `No date · ${aging.label}` : aging.label)
  if (gap) return alert('warning', gap)
  if (group === 'to_schedule') return alert('warning', aging.days ? `To schedule · ${days(aging.days)}` : 'Needs scheduling')
  if (aging.level === 'amber') return alert('warning', aging.label)
  if (!aging.days) return null
  return <span data-aging="none" className="text-ui-sm font-medium">{group === 'in_progress' ? `Started ${days(aging.days)} ago` : `Finished ${days(aging.days)} ago`}</span>
}

/**
 * One job, drawn as a board card or a list row (a table row on a wide screen): customer, number, address, trade, date, one status,
 * owner, the price (the server leaves it out for people without money access) and at most one next-step button. Every button lands on
 * a screen that already exists: Schedule -> the job's crew card, Collect payment -> its payments card. A tap anywhere else opens the job.
 */
export function WorkRow({ job, group, ctx, layout = 'row' }: { job: OpsBoardJob; group: WorkGroupKey; ctx: WorkListContext; layout?: 'card' | 'row' }) {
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
  const action =
    job.status === 'on_hold' ? (
      <button type="button" onClick={() => ctx.onResume(job)} className={BUTTON}>Resume<ArrowRight aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />{JOB_STATUS_CONFIG[resumeStatusForJob(job)].label}</button>
    ) : needsSchedule(job, group) ? (
      <button type="button" onClick={() => ctx.onSchedule(job)} className={BUTTON}>Schedule</button>
    ) : group === 'to_collect' && !paid ? (
      <Link href={`/ops/jobs/${job.id}#payments-section`} className={MONEY_BUTTON}>Collect payment</Link>
    ) : paid ? (
      <Link href={`/ops/jobs/${job.id}`} className={BUTTON}>Close out</Link>
    ) : null
  const certificate = (group === 'to_collect' && canShowCompletionCertificateBoardLink(job.status)) || (group === 'done' && job.status === 'collected')
  const certificateLink = certificate ? <Link href={opsJobCompletionCertificateHref(job.id)} prefetch={false} className={BUTTON}>Email certificate</Link> : null
  const status = group === 'done' ? null : jobStatusMark(job, group, ctx, paid)
  const date = job.scheduled_date && group !== 'done' ? (
    <span className={cn('whitespace-nowrap tabular-nums', overdue && 'font-semibold text-red-800')}>{formatDate(job.scheduled_date)}</span>
  ) : group === 'scheduled' || (group === 'to_schedule' && layout === 'row') ? (
    <span className="whitespace-nowrap">No date yet</span>
  ) : null
  const trades = job.trades?.length ? (
    <span className="flex min-w-0 flex-wrap gap-1">
      {job.trades.map((t) => <TradeChip key={t.slug} slug={t.slug} list={ctx.tradeList} className="max-w-full">{t.label}</TradeChip>)}
    </span>
  ) : null
  // Money already in: say what is left beside the price.
  const money = ctx.showTotals && group === 'to_collect' && !paid && job.sale_amount && (job.collected_cents ?? 0) > 0 ? boardJobCollection(job).remainingCents : 0
  const price = job.sale_amount ? (
    <span className="min-w-0 tabular-nums">
      <span className="block text-ui-base font-semibold">{formatMoney(job.sale_amount)}</span>
      {money > 0 ? <span className="block text-ui-sm">{formatMoney(money / 100)} left</span> : null}
    </span>
  ) : null
  const title = (
    // A full tap target on a phone even when the name fits one line.
    <Link href={`/ops/jobs/${job.id}`} onClick={inPanel} className="block min-h-tap text-ui-base font-semibold text-ink hover:underline lg:min-h-0">
      <span className="line-clamp-2 break-words">{job.priority === 'urgent' ? 'Urgent · ' : ''}{job.customer?.name || '—'} <span className="whitespace-nowrap text-ui-sm font-normal tabular-nums">{job.job_number}</span></span>
    </Link>
  )
  const owner = group === 'done' ? null : <OwnerChip job={job} owners={ctx.owners} />
  const actions = action || certificateLink ? <>{action}{certificateLink}</> : null
  // Computer, on hover or keyboard focus: call the customer or open the map without opening the job.
  const quick = 'inline-flex h-11 w-11 items-center justify-center rounded-ui text-ink hover:bg-inset focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'
  const quickActions = group === 'done' ? null : (
    <div className="absolute -top-3 right-2 z-10 hidden gap-1 rounded-ui border border-surface-line bg-surface p-0.5 opacity-0 shadow-card transition-opacity focus-within:opacity-100 group-hover/job:opacity-100 motion-reduce:transition-none lg:flex">
      {job.customer?.phone ? <a href={`tel:${job.customer.phone}`} aria-label={`Call ${job.customer.name}`} title={`Call ${job.customer.phone}`} className={quick}><Phone aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /></a> : null}
      {job.address_text ? <a href={propertyMapHref({ lat: null, lng: null, address_text: job.address_text })} target="_blank" rel="noopener noreferrer" aria-label={`Map of ${job.address_text}`} title="Open map" className={quick}><MapPin aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /></a> : null}
    </div>
  )
  const shared = { 'data-job-id': job.id, 'data-stuck': stuck ? 'true' : undefined, onClick: openJob }

  if (layout === 'card') {
    return (
      <li {...shared} className="look-card group/job relative flex min-w-0 cursor-pointer flex-col gap-2 rounded-card border border-surface-line bg-surface p-3.5 text-ink shadow-card transition hover:border-accent motion-safe:hover:-translate-y-0.5">
        {quickActions}
        <div className="min-w-0">
          {title}
          <p className="line-clamp-2 break-words text-ui-sm" title={job.address_text}>{job.address_text}</p>
        </div>
        {trades || date ? <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm">{trades}{date}</div> : null}
        {status ? <div className="min-w-0">{status}</div> : null}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} /> : null}
        {price || owner ? (
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-surface-line pt-2">
            {price ?? <span />}
            {owner}
          </div>
        ) : null}
        {actions ? <div className="flex flex-col gap-2 [&>*]:w-full [&>*]:justify-center">{actions}</div> : null}
      </li>
    )
  }
  // Below the table width the same cells wrap: name and price first, then trade, date, status and owner, then the button.
  return (
    <li {...shared} className={cn('flex min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-3 text-ui-sm text-ink first:rounded-t-card last:rounded-b-card hover:bg-inset sm:px-4', TABLE_COLS)}>
      <div className="order-1 min-w-0 grow basis-[calc(100%-8rem)] xl:order-none">
        {title}
        <p className="line-clamp-2 break-words" title={job.address_text}>{job.address_text}</p>
      </div>
      <div className={cn('order-3 min-w-0 xl:order-none', !trades && 'hidden xl:block')}>{trades}</div>
      <div className={cn('order-3 xl:order-none', (!date || (group === 'to_schedule' && !job.scheduled_date)) && 'hidden xl:block')}>{date}</div>
      <div className={cn('order-3 min-w-0 empty:hidden xl:order-none xl:empty:block', job.catch_up && 'basis-full xl:basis-auto')}>
        {status}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="mt-1" /> : null}
      </div>
      <div className={cn('order-4 ml-auto xl:order-none xl:ml-0', !owner && 'hidden xl:block')}>{owner}</div>
      <div className={cn('order-2 ml-auto text-right xl:order-none xl:ml-0', !price && 'hidden xl:block')}>{price}</div>
      <div className={cn('order-5 flex basis-full flex-wrap gap-2 xl:order-none xl:flex-col xl:items-stretch [&>*]:justify-center', !actions && 'hidden xl:flex')}>{actions}</div>
    </li>
  )
}

/** A stage's jobs: cards (board) or divided rows (list). A builder's development keeps its own card between them. */
function Rows({ jobs, group, ctx, layout, gridClass }: { jobs: OpsBoardJob[]; group: WorkGroupKey; ctx: WorkListContext; layout: 'card' | 'row'; gridClass?: string }) {
  const [all, setAll] = useState(false)
  const shown = all || ctx.filtering ? jobs : jobs.slice(0, COLUMN_CAP)
  const blocks: Array<{ key: string; jobs: OpsBoardJob[] } | Extract<ReturnType<typeof groupColumnByDevelopment<OpsBoardJob>>[number], { kind: 'development' }>> = []
  for (const entry of groupColumnByDevelopment(shown)) {
    if (entry.kind !== 'job') { blocks.push(entry); continue }
    const last = blocks[blocks.length - 1]
    if (last && !('kind' in last)) last.jobs.push(entry.job)
    else blocks.push({ key: entry.job.id, jobs: [entry.job] })
  }
  const card = (list: OpsBoardJob[], key: string) =>
    layout === 'card' ? (
      <ul key={key} className={cn('grid gap-3', gridClass)}>
        {list.map((job) => <WorkRow key={job.id} job={job} group={group} ctx={ctx} layout="card" />)}
      </ul>
    ) : (
      <ListCard key={key}>
        {list.map((job) => <WorkRow key={job.id} job={job} group={group} ctx={ctx} />)}
      </ListCard>
    )
  return (
    <div className="space-y-3">
      {blocks.map((b) =>
        'kind' in b ? (
          <DevelopmentGroupCard key={b.key} name={b.name} builder={b.builder} customerId={b.customerId} jobs={b.jobs} forceOpen={ctx.filtering} renderJob={(job) => card([job], job.id)} />
        ) : (
          card(b.jobs, b.key)
        )
      )}
      {shown.length < jobs.length ? <Button variant="secondary" className="w-full" onClick={() => setAll(true)}>Show {jobs.length - shown.length} more</Button> : null}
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
  const shownGroups = only ? groups.filter((g) => g.key === only) : groups
  const open = shownGroups.filter((g) => g.key !== 'done')
  const done = shownGroups.find((g) => g.key === 'done')?.jobs ?? []
  // Nothing closed = nothing drawn, unless a link asked for Done.
  const hasDone = done.length > 0 || doneOlder > 0 || doneOpen
  const nothing = open.every((g) => g.jobs.length === 0) && done.length === 0
  if (nothing && !doneOpen) {
    return <EmptyState title={onClearFilters ? 'No jobs match.' : 'No jobs yet.'} body={onClearFilters ? undefined : 'A job shows up here when a sale is signed.'} action={onClearFilters ? <Button variant="secondary" onClick={onClearFilters}>Clear filters</Button> : undefined} />
  }
  const doneBody = (layout: 'card' | 'row') => (done.length === 0 ? <p className="text-ui-base text-ink">No completed jobs found.</p> : <Rows jobs={done} group="done" ctx={ctx} layout={layout} gridClass={only ? CARD_GRID : undefined} />)

  if (view === 'board' && !only) {
    const columns: BoardColumn[] = shownGroups
      .filter((g) => g.key !== 'done' || hasDone)
      .map((g) => ({
        key: g.key,
        id: `work-group-${g.key}`,
        label: g.label,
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
  return (
    <div className="space-y-6">
      {layout === 'row' ? (
        <div aria-hidden="true" data-testid="table-head" className={cn('-mb-3 hidden border-b border-surface-line px-4 pb-1 text-ui-sm font-semibold text-ink', TABLE_COLS)}>
          <span>Customer</span><span>Work</span><span>Date</span><span>Status</span><span /><span className="text-right">Price</span><span />
        </div>
      ) : null}
      {open.filter((g) => g.jobs.length > 0).map((g) => (
        <section key={g.key} id={`work-group-${g.key}`} aria-labelledby={`work-group-h-${g.key}`} data-group={g.key} className="scroll-mt-20">
          <h2 id={`work-group-h-${g.key}`} className="mb-2 flex flex-wrap items-center gap-2 text-ui-lg font-semibold text-ink">{heading(g)}</h2>
          <Rows jobs={g.jobs} group={g.key} ctx={ctx} layout={layout} gridClass={CARD_GRID} />
        </section>
      ))}
      {hasDone && (!only || only === 'done') ? (
        <details id="work-group-done" data-group="done" open={doneOpen} onToggle={(e) => onDoneToggle((e.currentTarget as HTMLDetailsElement).open)} className="group scroll-mt-20">
          <summary className="flex min-h-tap cursor-pointer select-none list-none flex-wrap items-center gap-x-2 text-ui-lg font-semibold text-ink [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden="true" className="h-5 w-5 -rotate-90 group-open:rotate-0" strokeWidth={1.75} />
            {heading({ key: 'done', label: 'Done', jobs: done })}
            <span className="text-ui-sm font-normal">{doneNote(doneOlder)}</span>
          </summary>
          <div className="mt-2">{doneBody(layout)}</div>
        </details>
      ) : null}
    </div>
  )
}
