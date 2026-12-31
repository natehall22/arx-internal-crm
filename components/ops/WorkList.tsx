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

import { COLLECT_STAGE_SOFT_CLASS, alertClass, statusClass, type StatusKey } from '@/lib/color-code'
import { useBoxColors } from '@/components/ui/box-symbol'

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { groupColumnByDevelopment } from '@/lib/development-board'
import { lotHeading } from '@/lib/properties'
import { LotLines } from '@/components/schedule/lot-lines'
import { formatDate, formatDateDue, formatDateShort, formatPrice, telHref } from '@/lib/format'
import { stateOf, townOf } from '@/lib/dispatch-week'
import { outstandingCents } from '@/lib/job-collection'
import { openInPanel } from '@/components/ui/side-panel'
import { propertyMapHref } from '@/lib/properties'
import { JobCatchUpLine } from '@/components/ops/JobCatchUp'
import { jobNextStepGap } from '@/lib/job-catch-up'
import { isJobPastDue, JOB_STATUS_CONFIG, resumeStatusForJob } from '@/lib/job-status'
import { canShowCompletionCertificateBoardLink, opsJobCompletionCertificateHref } from '@/lib/ops-completion-cert-link'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { cn } from '@/lib/cn'
import { rolledLabel } from '@/lib/work-order-rolls'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { boardJobCollection } from '@/lib/job-status'
import { COST_STATE_LABEL, jobCostState } from '@/lib/job-cost-state'
import { isPaidUp, isStuck, ownerInitials, rowAging, type WorkBoardTargets, type WorkClock, type WorkGroup, type WorkGroupKey, STAGE_STATUS } from '@/lib/ops-groups'

/** Cards across the page when one stage has it to itself. */
const CARD_GRID = 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'

/** A column shows this many cards, then this many more per "Show more" (so 200 jobs stay quick). */
const COLUMN_CAP = 20

/** The computer table's columns: ONE template for the heading row and every job row. Very wide screens give the address its own. */
const TABLE_COLS =
  'xl:grid xl:grid-cols-[minmax(0,1fr)_8.5rem_6.25rem_9.5rem_5.25rem_3.25rem_8.5rem] xl:items-center xl:gap-x-3 min-[1700px]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_8.5rem_7rem_11rem_5.5rem_3.25rem_8.5rem]'

const BUTTON = buttonVariants({ variant: 'secondary' })
/** Collecting money is the one gold button: solid on the job that needs it most, a quiet outline (gold on hover) on the rest. */
const MONEY_BUTTON = buttonVariants()
const MONEY_QUIET = cn(BUTTON, 'hover:!border-accent hover:!bg-accent-soft')
/** The small icon button (Call, Map, certificate): 44px for a finger and a mouse alike. */
const ICON_BUTTON = cn(buttonVariants({ variant: 'secondary', size: 'icon' }), 'h-11 w-11 shrink-0 px-0')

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
  /** May see job costs and profit (job financials): cards say "Costs not entered" / "No price yet". */
  showCostGaps?: boolean
  /** The payments read failed: what is still owed shows as a dash. */
  paymentsFailed?: boolean
  /** Where "Open schedule" goes (the install Board for service-plan companies). */
  scheduleHref?: string
  /** The company's words for a job, lower case (lib/org-profile.ts). */
  words?: { job: string; jobs: string }
  /** The company's own state (its saved office address): left off job addresses. None saved = every state shows. */
  homeState?: string | null
  /** A search or chip filter is on: development cards open by themselves. */
  filtering?: boolean
  /** The Developments page opens for this person: development cards link to it. */
  canOpenDevelopments?: boolean
  /** `lateRolls` is on: the list can sort by rolls. A row or card says "Rolled N×" whenever the job carries a count. */
  rolls?: boolean
  /** Open a job in the side panel. Left out = rows go to the job page. */
  onOpen?: (jobId: string) => void
  /** A phone with category colors on: the shorter card. */
  phoneCards?: boolean
}

const GAP_SHORT: Record<string, string> = { 'No crew assigned': 'No crew' }

/** The stage in the tile's own words. */
const stageLabel = (g: WorkGroup<OpsBoardJob>) => (g.key === 'to_schedule' ? 'To schedule' : g.label)

/** What an empty column says when the board has room to show it. */
const EMPTY_LINE: Record<WorkGroupKey, string> = { to_schedule: 'Nothing to schedule', scheduled: 'Nothing scheduled', in_progress: 'Nothing in progress', to_collect: 'Nothing to collect', done: 'Nothing done yet' }

/** Said under a stage whose name could be read two ways: Scheduled holds open jobs that have a date or are marked scheduled. */
const STAGE_NOTE: Partial<Record<WorkGroupKey, string>> = { scheduled: 'Booked, not started' }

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
  // A person we can name is a chip (32px inside a 44px tap area); nobody, or a person who left, is said in plain words.
  const chip = Boolean(id && name)
  const cls = 'inline-flex min-h-tap min-w-tap items-center justify-end rounded-box text-ui-sm font-semibold [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:min-w-8'
  const shown = (
    <span className={cn('inline-flex h-8 min-w-8 items-center justify-center rounded-box px-1 text-center', chip ? 'whitespace-nowrap bg-accent-soft text-accent' : id ? 'text-ink' : 'text-red-900', !chip && (inTable ? 'whitespace-nowrap xl:h-auto xl:whitespace-normal xl:leading-4' : 'whitespace-nowrap'))}>{id ? label : 'No owner'}</span>
  )
  return (
    <div className="flex shrink-0 items-center gap-1">
      {id ? <span className={cn('text-ui-sm leading-none text-ink', inTable && 'xl:hidden')} aria-hidden="true">Owner</span> : null}
      {owners.canEdit ? (
        <button type="button" onClick={() => setEditing(true)} aria-label={`${full}. Change owner`} title={full} data-testid="owner-chip" className={cn(cls, 'hover:underline')}>{shown}</button>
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
  // Payments could not be read: nobody knows if it is unpaid, so it only says it is finished.
  if (ctx.paymentsFailed && group === 'to_collect') return <span data-aging="none" className="truncate text-ui-sm font-medium">{n ? `Finished ${days(n)} ago` : 'Finished'}</span>
  // The same words for the same stage whether it is slow or stuck; the color says which.
  const age = () =>
    group === 'to_schedule' ? `No date · ${days(n)}` : group === 'scheduled' ? `${days(n)} late` : group === 'to_collect' ? `Unpaid ${days(n)}` : `Started ${days(n)} ago`
  const full = () => (group === 'scheduled' ? aging.label : `${age()}${aging.level === 'red' ? ' · Stuck' : aging.level === 'amber' ? ' · Slow' : ''}`)
  // Job catch-up knows why it is stuck: that sentence is the status.
  if (job.catch_up?.stuck && gap) return alert('problem', gap)
  if (aging.level === 'red') return alert('problem', age(), full())
  // The two common gaps have a shorter form, so the pill and the date share one line on a narrow column.
  if (gap) return alert('warning', GAP_SHORT[gap] ?? gap, gap)
  if (group === 'to_schedule') return alert('warning', n ? `No date · ${days(n)}` : 'Needs scheduling')
  if (aging.level === 'amber') return alert('warning', age(), full())
  if (!n) return null
  return <span data-aging="none" className="truncate text-ui-sm font-medium">{group === 'to_collect' ? `Finished ${days(n)} ago` : age()}</span>
}

/**
 * One job, drawn as a board card or a list row (a table row on a wide screen): customer, number, address, trade, date, one status,
 * owner, the price (`sale_amount`, which the server sends to everyone who can open Jobs: the listed exception in lib/ops-access.ts;
 * column totals and what is left to collect need money access) and at most one next-step button. Every button lands on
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
    // A portal (the menu's sheet on a phone) bubbles here too: only a tap on the card itself opens the job.
    if (!e.currentTarget.contains(e.target as Node)) return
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
  const button = cn(BUTTON, layout === 'row' && 'w-28 px-2')
  const action =
    job.status === 'on_hold' ? (
      <button type="button" onClick={() => ctx.onResume(job)} title={`Resume to ${JOB_STATUS_CONFIG[resumeStatusForJob(job)].label}`} className={button}>Resume{layout === 'card' ? <ArrowRight aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /> : null}{layout === 'card' ? JOB_STATUS_CONFIG[resumeStatusForJob(job)].label : null}</button>
    ) : needsSchedule(job, group) ? (
      <button type="button" onClick={() => ctx.onSchedule(job)} className={button}>Schedule</button>
    ) : group === 'to_collect' && !paid && !ctx.paymentsFailed ? (
      <Link href={`/ops/jobs/${job.id}#payments-section`} className={cn(lead ? MONEY_BUTTON : MONEY_QUIET, layout === 'row' && 'w-full px-1')}>Collect payment</Link>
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
  // Beside a status on a card the date is short ("Dec 21"); alone it says the weekday. Work under way is not marked late by its start date.
  const day = job.scheduled_date ?? ''
  const shortDay = day.slice(0, 4) === ctx.clock.todayYmd?.slice(0, 4) ? formatDateShort(day) : formatDate(day)
  const date = job.scheduled_date && group !== 'done' ? (
    <span className={cn('whitespace-nowrap tabular-nums', overdue && group !== 'in_progress' && 'font-semibold text-red-800')}>{layout === 'card' && status ? shortDay : formatDateDue(job.scheduled_date, ctx.clock.todayYmd)}</span>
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
  // What is left, beside the price once money is in; a job billed by the hour has no price, so what is owed stands alone.
  const due = ctx.showTotals && !ctx.paymentsFailed && group === 'to_collect' ? outstandingCents(boardJobCollection(job)) : 0
  const money = due && (!job.sale_amount || (job.collected_cents ?? 0) > 0) ? due : 0
  const price = job.sale_amount || money ? (
    <span className="min-w-0 whitespace-nowrap tabular-nums leading-4">
      {job.sale_amount ? <span className="block text-[1.0625rem] font-semibold leading-6">{formatPrice(job.sale_amount)}</span> : null}
      {money > 0 ? <span className="block text-ui-sm">{formatPrice(money / 100)} left</span> : null}
    </span>
  ) : null
  // Street, then town: when both do not fit one line the town goes under the street, and a long one of either wraps: never cut.
  const [street, ...place] = shortAddress(job.address_text, ctx.homeState).split(' · ')
  // The dot sits in the gap before the town: a town that wraps starts the line, where the dot is clipped away.
  const address = (
    <p className="flex min-w-0 flex-wrap gap-x-3 overflow-hidden" title={job.address_text}>
      <span className="min-w-0 max-w-full break-words">{street}</span>
      {place.length ? (
        <span className="relative flex min-w-0 max-w-full before:absolute before:-left-2 before:content-['·']"><span className="min-w-0 break-words">{place.join(' · ')}</span></span>
      ) : null}
    </p>
  )
  // A quiet note when a job has no profit to show because something was never entered (lib/job-cost-state.ts). A cost read that failed says nothing.
  // Before work starts no costs are expected, so only a missing price is said (the stand-in 1 keeps the one rule asking about price).
  const costsDue = group === 'in_progress' || group === 'to_collect'
  const costState = ctx.showCostGaps && job.job_costs ? jobCostState({ status: job.status, costs: costsDue ? job.job_costs.total : job.job_costs.total || 1, price: job.job_price ?? job.sale_amount }) : null
  const costGap = costState === 'no_costs' || costState === 'no_price' ? COST_STATE_LABEL[costState] : null
  const number = <span className="whitespace-nowrap text-ui-sm font-normal tabular-nums">{job.job_number}</span>
  // A builder's lot leads with its number, the development and builder under it (the Schedule's own rule).
  const lot = job.development ? lotHeading({ community: job.development.name, lot: job.development.lot }, job.customer?.name) : null
  const urgent = job.priority === 'urgent' ? 'Urgent · ' : ''
  const name = `${urgent}${lot ? [lot.lead, lot.under].filter(Boolean).join(' · ') : job.customer?.name || '—'}`
  const title = (
    // A full tap target on a phone even when the name fits one line.
    <Link href={`/ops/jobs/${job.id}`} onClick={inPanel} title={name} aria-label={layout === 'card' ? `${name} ${job.job_number}` : undefined} className={cn('block min-h-tap text-ui-base font-semibold text-ink hover:underline lg:min-h-0', layout === 'card' && 'max-lg:-my-[11px] max-lg:py-[11px]')}>
      {lot ? (
        <><LotLines lot={{ ...lot, lead: `${urgent}${lot.lead}` }} underClass="font-normal" stacked />{layout === 'row' ? number : null}</>
      ) : (
        <span className="break-words">{name}{layout === 'row' ? <> {number}</> : null}</span>
      )}
    </Link>
  )
  const rolledText = rolledLabel(job.roll_count)
  const rolled = rolledText ? <span data-testid="rolled" className="inline-flex w-fit whitespace-nowrap rounded-full bg-[#ffedd5] px-2.5 py-0.5 text-ui-sm font-semibold text-[#7c2d12]">{rolledText}</span> : null
  const owner = group === 'done' ? null : <OwnerChip job={job} owners={ctx.owners} inTable={layout === 'row'} />
  // The link names the job's day, so the schedule opens on it.
  const board = ctx.scheduleHref ?? '/ops/schedule'
  const schedule = group !== 'done' && job.scheduled_date ? `${board}${board.includes('?') ? '&' : '?'}day=${job.scheduled_date.slice(0, 10)}` : null
  const callHref = group === 'done' ? null : telHref(job.customer?.phone)
  const mapHref = group !== 'done' && job.address_text ? propertyMapHref({ lat: null, lng: null, address_text: job.address_text }) : null
  // Call and Map are always on the card, in their own room beside the next step: never behind a hover or a menu.
  // The certificate rides with them, so "Collect payment" keeps a row of its own in a narrow column.
  const contact = certificateLink || callHref || mapHref ? (
    <span className="ml-auto flex shrink-0 gap-2">
      {certificateLink}
      {callHref ? <a href={callHref} aria-label={`Call ${job.customer!.name}`} title={`Call ${job.customer!.phone}`} className={ICON_BUTTON}><Phone aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /></a> : null}
      {mapHref ? <a href={mapHref} target="_blank" rel="noopener noreferrer" aria-label={`Map of ${job.address_text}`} title="Open map" className={ICON_BUTTON}><MapPin aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /></a> : null}
    </span>
  ) : null
  const shared = { 'data-job-id': job.id, 'data-stuck': stuck ? 'true' : undefined, onClick: openJob }

  // Phone, category colors on: name and number on one line, type, address, then the status with ONE button, and the rest in one row.
  if (layout === 'card' && ctx.phoneCards) {
    const scheduleButton = action && needsSchedule(job, group) && job.status !== 'on_hold'
    return (
      <li {...shared} data-phone-card className="look-card ui-settle group/job flex min-w-0 cursor-pointer flex-col gap-1 rounded-card border border-surface-line bg-surface px-3 py-2.5 text-[15px] leading-5 text-ink shadow-card">
        <div className="flex min-w-0 items-start gap-2">
          <Link href={`/ops/jobs/${job.id}`} onClick={inPanel} title={name} aria-label={`${name} ${job.job_number}`} className="-my-3 block min-h-tap min-w-0 flex-1 break-words py-3 text-[1.0625rem] font-bold">
            {lot ? <LotLines lot={{ ...lot, lead: `${urgent}${lot.lead}` }} underClass="font-normal" stacked /> : name}
          </Link>
          <span className="shrink-0 whitespace-nowrap tabular-nums">{job.job_number}</span>
        </div>
        {first ? (
          <p className="flex min-w-0 items-start gap-1.5" title={job.trades!.map((t) => t.label).join(', ')} data-job-trade>
            <span className="flex h-[1lh] shrink-0 items-center"><TradeDot slug={first.slug} list={ctx.tradeList} /></span>
            <span className="min-w-0 break-words">{first.label}{rest.length ? <span className="font-semibold"> <span aria-hidden="true">+{rest.length}</span><span className="sr-only">{rest.map((t) => t.label).join(', ')}</span></span> : null}</span>
          </p>
        ) : null}
        {address}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} /> : null}
        {costGap ? <p className="text-ui-sm" data-cost-gap>{costGap}</p> : null}
        {status || date || action || rolled ? (
          <div className="flex min-h-tap min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm" data-phone-status>
            {status ? <div className="flex min-w-0">{status}</div> : null}
            {rolled}
            {date ? <span className="shrink-0">{schedule ? <Link href={schedule} title="Open schedule" aria-label={`Open schedule for ${name}, ${formatDate(job.scheduled_date!)}`} className="inline-flex min-h-tap min-w-tap items-center rounded-ui underline underline-offset-4">{date}</Link> : date}</span> : null}
            {/* Schedule is the next step on a job with no date or crew, so it is the solid button. */}
            {action ? <div className="ml-auto flex shrink-0 [&>*]:!px-4">{scheduleButton ? <button type="button" onClick={() => ctx.onSchedule(job)} className={MONEY_BUTTON}>Schedule</button> : action}</div> : null}
          </div>
        ) : null}
        {price || owner || contact ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {price}
            {owner}
            {contact}
          </div>
        ) : null}
      </li>
    )
  }

  if (layout === 'card') {
    return (
      <li {...shared} className="look-card ui-settle group/job flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-card border border-surface-line bg-surface p-3 text-ink shadow-card transition hover:border-accent hover:shadow-md motion-safe:hover:-translate-y-0.5">
        <div className="flex min-w-0 flex-col gap-1.5 text-ui-sm">
          {title}
          <p>{number}</p>
          {first ? (
            <p className="flex min-w-0 items-start gap-1.5 text-[15px] leading-5" title={job.trades!.map((t) => t.label).join(', ')} data-job-trade>
              <span className="flex h-[1lh] shrink-0 items-center"><TradeDot slug={first.slug} list={ctx.tradeList} /></span>
              <span className="min-w-0 break-words">{first.label}{rest.length ? <span className="font-semibold"> <span aria-hidden="true">+{rest.length}</span><span className="sr-only">{rest.map((t) => t.label).join(', ')}</span></span> : null}</span>
            </p>
          ) : null}
          {address}
        </div>
        {status || date ? (
          <div className="flex min-w-0 items-center justify-between gap-2 text-ui-sm">
            {status ? <div className="flex min-w-0">{status}</div> : null}
            {/* The date itself opens the schedule, as in the list. */}
            {date ? <span className={cn('shrink-0', status && 'ml-auto')}>{schedule ? <Link href={schedule} title="Open schedule" aria-label={`Open schedule for ${name}, ${formatDate(job.scheduled_date!)}`} className="inline-flex min-h-tap min-w-tap items-center justify-end rounded-ui underline underline-offset-4 [@media(pointer:fine)]:min-h-0 [@media(pointer:fine)]:min-w-0">{date}</Link> : date}</span> : null}
          </div>
        ) : null}
        {rolled}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="lg:truncate" /> : null}
        {costGap ? <p className="text-ui-sm text-ink" data-cost-gap>{costGap}</p> : null}
        {/* Price, owner and the button sit at the bottom, so cards side by side line up. */}
        <div className="mt-auto flex flex-col gap-1.5">
          {price || owner ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              {price}
              <span className="ml-auto flex items-center">{owner}</span>
            </div>
          ) : null}
          {action || contact ? (
            <div className="flex flex-wrap gap-2">
              {action ? <div className="flex min-w-0 grow [&>*]:grow [&>*]:!px-2">{action}</div> : null}
              {contact}
            </div>
          ) : null}
        </div>
      </li>
    )
  }
  // Below the table width the same cells wrap: name and price first, then trade, date, status and owner, then the button.
  return (
    <li {...shared} className={cn('group/job flex min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-3 text-ui-sm text-ink hover:bg-inset sm:px-4 xl:py-1.5', TABLE_COLS)}>
      {/* The certificate button rides with the customer, so the action column only has to hold one button. */}
      <div className="order-1 flex min-w-0 grow basis-[calc(100%-8rem)] items-center gap-2 xl:order-none">
        <div className="min-w-0 grow">
          {title}
          {/* A lot's row gives its address the whole width under it (the first column is narrow). */}
          <div className={lot ? 'xl:hidden' : 'min-[1700px]:hidden'}>{address}</div>
        </div>
        {certificateLink}
      </div>
      <div className="hidden min-w-0 min-[1700px]:block">{address}</div>
      <div className={cn('order-3 min-w-0 xl:order-none', !trades && 'hidden xl:block')}>{trades}</div>
      {/* In a table row the date itself opens the schedule: nothing is added to the row, and it works with a finger too. */}
      <div className={cn('order-3 xl:order-none', (!date || (group === 'to_schedule' && !job.scheduled_date)) && 'hidden xl:block')}>
        {schedule ? <Link href={schedule} title="Open schedule" aria-label={`Open schedule for ${name}, ${formatDate(job.scheduled_date!)}`} className="inline-flex min-h-tap min-w-tap items-center rounded-ui hover:underline xl:[@media(pointer:fine)]:min-h-0 xl:[@media(pointer:fine)]:min-w-0">{date}</Link> : date}
      </div>
      <div className={cn('order-3 min-w-0 empty:hidden xl:order-none xl:empty:block', job.catch_up && 'basis-full xl:basis-auto')}>
        {status ? <div className="flex min-w-0">{status}</div> : null}
        {rolled ? <div className="mt-1 flex">{rolled}</div> : null}
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="mt-1 xl:truncate" /> : null}
      </div>
      <div className={cn('order-2 ml-auto text-right xl:order-none xl:ml-0', !price && 'hidden xl:block')}>{price}</div>
      <div className={cn('order-4 ml-auto xl:order-none xl:ml-0', !owner && 'hidden xl:block')}>{owner}</div>
      <div className={cn('order-5 flex basis-full justify-end xl:order-none xl:basis-auto', !action && 'hidden xl:flex')}>{action}</div>
      {lot ? <div className="hidden min-w-0 xl:col-span-full xl:block min-[1700px]:hidden">{address}</div> : null}
    </li>
  )
}

/** A stage's jobs: cards (board) or divided rows (list). A builder's development keeps its own card between them. */
function Rows({ jobs, group, ctx, layout, gridClass }: { jobs: OpsBoardJob[]; group: WorkGroupKey; ctx: WorkListContext; layout: 'card' | 'row'; gridClass?: string }) {
  const [cap, setCap] = useState(COLUMN_CAP)
  // Developments are put together first, then the cap counts cards: 60 lots stay one card that says 60.
  const entries = groupColumnByDevelopment(jobs)
  const shown = ctx.filtering ? entries : entries.slice(0, cap)
  // The one gold "Collect payment" of the stage: the first job (most urgent first) that still has money to come.
  const lead = group === 'to_collect' ? jobs.find((j) => j.status !== 'on_hold' && !isPaidUp(j as never))?.id : undefined
  const blocks: Array<{ key: string; jobs: OpsBoardJob[] } | Extract<ReturnType<typeof groupColumnByDevelopment<OpsBoardJob>>[number], { kind: 'development' }>> = []
  for (const entry of shown) {
    if (entry.kind !== 'job') { blocks.push(entry); continue }
    const last = blocks[blocks.length - 1]
    if (last && !('kind' in last)) last.jobs.push(entry.job)
    else blocks.push({ key: entry.job.id, jobs: [entry.job] })
  }
  const card = (list: OpsBoardJob[], key: string, rowClass?: string) =>
    layout === 'card' ? (
      <ul key={key} className={cn('grid gap-3 lg:gap-2', gridClass)}>
        {list.map((job) => <WorkRow key={job.id} job={job} group={group} ctx={ctx} layout="card" lead={job.id === lead} />)}
      </ul>
    ) : (
      <ul key={key} className={cn('divide-y divide-surface-line', rowClass)}>
        {list.map((job) => <WorkRow key={job.id} job={job} group={group} ctx={ctx} lead={job.id === lead} />)}
      </ul>
    )
  return (
    <div className={layout === 'card' ? 'space-y-3 lg:space-y-2' : 'divide-y divide-surface-line'}>
      {blocks.map((b) =>
        'kind' in b ? (
          <DevelopmentGroupCard key={b.key} name={b.name} builder={b.builder} customerId={b.customerId} jobs={b.jobs} forceOpen={ctx.filtering} canOpenBoard={ctx.canOpenDevelopments} words={ctx.words} renderJob={(job) => card([job], job.id, '-mx-4 sm:-mx-5')} />
        ) : (
          card(b.jobs, b.key)
        )
      )}
      {shown.length < entries.length ? <Button variant="secondary" className="w-full" onClick={() => setCap((c) => c + COLUMN_CAP)}>Show {Math.min(COLUMN_CAP, entries.length - shown.length)} more</Button> : null}
    </div>
  )
}

/** A column's money: what is still owed in To collect, else the jobs' prices. Nothing for people without money access, and never $0. */
function columnTotal(jobs: OpsBoardJob[], group: WorkGroupKey): string | null {
  const cents = jobs.reduce((sum, j) => sum + (group === 'to_collect' ? outstandingCents(boardJobCollection(j)) : Math.round((j.sale_amount || 0) * 100)), 0)
  if (cents <= 0) return null
  return `$${Math.round(cents / 100).toLocaleString('en-US')}${group === 'to_collect' ? ' due' : ''}`
}

const olderNote = (older: number) => `${older} older, search to find ${older === 1 ? 'it' : 'them'}`
const doneNote = (older: number) => `Closed in the last 30 days${older > 0 ? ` · ${olderNote(older)}` : ''}`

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
  stuck = false,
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
  /** The search row is stuck to the top: the board's headings are too. */
  stuck?: boolean
}) {
  // The table's own order (date or price); off = most urgent first, as the board.
  const [sort, setSort] = useState<{ by: 'date' | 'price' | 'rolled'; down: boolean } | null>(null)
  // Category colors on: the To collect stage is orange.
  const softColors = useBoxColors()
  const stageBar = (key: WorkGroupKey) => (softColors && key === 'to_collect' ? COLLECT_STAGE_SOFT_CLASS : statusClass(STAGE_STATUS[key]).solid)
  const sorted = (jobs: OpsBoardJob[]) => {
    if (!sort || view !== 'list') return jobs
    const key = (j: OpsBoardJob) => (sort.by === 'date' ? (j.scheduled_date ?? '') : Number((sort.by === 'price' ? j.sale_amount : j.roll_count) ?? 0))
    // Jobs with no date, price or roll stay at the end either way.
    return [...jobs].sort((a, b) => Number(!key(a)) - Number(!key(b)) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort.down ? -1 : 1))
  }
  const sortButton = (by: 'date' | 'price' | 'rolled', label: string, className?: string) => (
    <button
      type="button"
      onClick={() => {
        const first = by !== 'date' // money and rolls: most first
        setSort((s) => (s?.by !== by ? { by, down: first } : s.down === first ? { by, down: !s.down } : null))
      }}
      aria-label={`Sort by ${label.toLowerCase()}${sort?.by === by ? `, now ${sort.down ? 'high to low' : 'low to high'}` : ''}`}
      className={cn('inline-flex min-h-9 items-center gap-1 rounded-ui font-semibold hover:underline', className)}
    >
      {label}
      {sort?.by === by ? (sort.down ? <ArrowDown aria-hidden="true" className="h-4 w-4" /> : <ArrowUp aria-hidden="true" className="h-4 w-4" />) : null}
    </button>
  )
  const words = ctx.words ?? { job: 'job', jobs: 'jobs' }
  const shownTotal = (g: WorkGroup<OpsBoardJob>) =>
    !ctx.showTotals || g.key === 'done' ? null : g.key === 'to_collect' && ctx.paymentsFailed ? (g.jobs.length ? '— due' : null) : columnTotal(g.jobs, g.key)
  const shownGroups = only ? groups.filter((g) => g.key === only) : groups
  const open = shownGroups.filter((g) => g.key !== 'done')
  const done = shownGroups.find((g) => g.key === 'done')?.jobs ?? []
  // Nothing closed = nothing drawn, unless a link asked for Done.
  const hasDone = done.length > 0 || doneOlder > 0 || doneOpen
  const nothing = open.every((g) => g.jobs.length === 0) && done.length === 0
  if (nothing && !doneOpen) {
    const title = onClearFilters ? `No ${words.jobs} match.` : doneOlder > 0 ? `No open ${words.jobs}.` : `No ${words.jobs} yet.`
    const body = doneOlder > 0 ? `Closed ${words.jobs}: ${olderNote(doneOlder)}.` : onClearFilters ? undefined : `A ${words.job} shows up here when a sale is signed.`
    return <EmptyState title={title} body={body} action={onClearFilters ? <Button variant="secondary" onClick={onClearFilters}>Clear filters</Button> : undefined} />
  }
  const doneBody = (layout: 'card' | 'row') => (done.length === 0 ? <p className="px-4 py-2 text-ui-base text-ink">No completed {words.jobs} found.</p> : <Rows jobs={sorted(done)} group="done" ctx={ctx} layout={layout} gridClass={only ? CARD_GRID : undefined} />)

  if (view === 'board' && !only) {
    const columns: BoardColumn[] = shownGroups
      .filter((g) => g.key !== 'done' || hasDone)
      .map((g) => ({
        key: g.key,
        id: `work-group-${g.key}`,
        label: stageLabel(g),
        emptyLine: EMPTY_LINE[g.key],
        note: STAGE_NOTE[g.key],
        color: stageBar(g.key),
        count: g.jobs.length,
        total: shownTotal(g),
        fold: g.key === 'done' ? { open: doneOpen, onToggle: onDoneToggle, note: doneNote(doneOlder) } : undefined,
        children: g.key === 'done' ? doneBody('card') : <Rows jobs={g.jobs} group={g.key} ctx={ctx} layout="card" />,
      }))
    return <BoardColumns columns={columns} stuck={stuck} />
  }

  const layout = view === 'board' ? 'card' : 'row'
  const heading = (g: WorkGroup<OpsBoardJob>) => (
    <>
      <span aria-hidden="true" className={cn('h-5 w-1.5 shrink-0 rounded-full', stageBar(g.key))} />
      {stageLabel(g)}
      <span data-testid="group-count" className="text-ui-sm font-semibold tabular-nums">{g.jobs.length}</span>
      {shownTotal(g) ? <span data-testid="column-total" className="text-ui-sm font-medium tabular-nums">{shownTotal(g)}</span> : null}
      {STAGE_NOTE[g.key] ? <span className="text-ui-sm font-normal">{STAGE_NOTE[g.key]}</span> : null}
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
        <span>Customer</span><span className="hidden min-[1700px]:block">Address</span><span>Work</span>{sortButton('date', 'Date', 'justify-self-start')}{ctx.rolls ? <span className="flex flex-wrap items-center gap-x-2">Status{sortButton('rolled', 'Rolled')}</span> : <span>Status</span>}{sortButton('price', 'Price', 'justify-self-end')}<span>Owner</span><span />
      </div>
      {sections}
    </div>
  )
}
