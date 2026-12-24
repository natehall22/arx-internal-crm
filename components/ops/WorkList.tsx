'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, ChevronDown, ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ListCard, ListRow } from '@/components/ui/list'
import { useState } from 'react'

import { STAGE_STATUS } from '@/components/ops/StageStrip'
import { alertClass, statusClass } from '@/lib/color-code'

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { groupColumnByDevelopment } from '@/lib/development-board'
import { formatDate, formatMoney } from '@/lib/format'
import { openInPanel } from '@/components/ui/side-panel'
import { JobCatchUpLine } from '@/components/ops/JobCatchUp'
import { jobNextStepGap } from '@/lib/job-catch-up'
import { isJobPastDue, JOB_STATUS_CONFIG, resumeStatusForJob } from '@/lib/job-status'
import { canShowCompletionCertificateBoardLink, opsJobCompletionCertificateHref } from '@/lib/ops-completion-cert-link'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { cn } from '@/lib/cn'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { isPaidUp, isStuck, ownerInitials, rowAging, type WorkBoardTargets, type WorkClock, type WorkGroup, type WorkGroupKey } from '@/lib/ops-groups'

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
  /** Where "Open schedule →" goes (the install Board for service-plan companies). */
  scheduleHref: string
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
  const cls = cn('inline-flex h-11 min-w-[44px] items-center justify-center rounded-box px-1 text-center text-ui-sm font-semibold', long && 'h-auto min-h-11 w-full leading-4', id ? 'bg-accent-soft text-accent' : 'bg-red-50 text-red-900')
  // No owner shows a dash under the "Owner" title (the title already says what is missing; aria-label says it in words).
  const shown = id ? label : '—'
  return (
    <div className={cn('flex flex-col items-center gap-1', long ? 'w-14' : 'w-11 sm:w-14')}>
      <span className="text-ui-sm leading-none text-ink" aria-hidden="true">Owner</span>
      {owners.canEdit ? (
        <button type="button" onClick={() => setEditing(true)} aria-label={`${full}. Change owner`} title={full} data-testid="owner-chip" className={cn(cls, 'hover:ring-1 hover:ring-accent')}>{shown}</button>
      ) : (
        <span title={full} aria-label={full} data-testid="owner-chip" className={cls}>{shown}</span>
      )}
    </div>
  )
}

/**
 * One row per job: number, customer, address, date (+ "Open schedule →"), an age chip that says a word (Slow / Stuck, never colour
 * alone), flags, owner initials, the amount (the server leaves it out for people without money access) and ONE button. Every button
 * lands on a screen that already exists: Schedule -> the job's crew card, Collect payment -> its payments card. Nothing here writes.
 */
export function WorkRow({ job, group, ctx }: { job: OpsBoardJob; group: WorkGroupKey; ctx: WorkListContext }) {
  const aging = rowAging(job, group, ctx.clock, ctx.targets)
  const gap = jobNextStepGap(job)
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
  const certificate = group === 'to_collect' && canShowCompletionCertificateBoardLink(job.status)
  // ONE status pill per row: the thing to act on first. A missing next step is said in words beside it.
  const pill =
    job.status === 'on_hold' ? <Badge className={statusClass('on_hold').pill}>On hold</Badge>
    : paid ? <Badge className={statusClass('paid').pill}>Paid — close out</Badge>
    : aging.label && aging.level !== 'none' ? <Badge data-aging={aging.level} className={alertClass(aging.level === 'red' ? 'problem' : 'warning').pill}>{aging.label}</Badge>
    : null
  const days = aging.label && aging.level === 'none' ? aging.label : null
  return (
    <ListRow
      data-job-id={job.id}
      data-stuck={stuck ? 'true' : undefined}
      onClick={openJob}
      chevron
      leading={<OwnerChip job={job} owners={ctx.owners} />}
      title={
        <Link href={`/ops/jobs/${job.id}`} onClick={inPanel} className="block hover:underline sm:line-clamp-2">
          {job.priority === 'urgent' ? 'Urgent · ' : ''}{job.customer?.name || '—'} <span className="whitespace-nowrap text-ui-sm font-normal tabular-nums">{job.job_number}</span>
        </Link>
      }
      value={job.sale_amount ? formatMoney(job.sale_amount) : null}
      actions={
        action || certificate ? (
          <>
            {action}
            {certificate ? <Link href={opsJobCompletionCertificateHref(job.id)} prefetch={false} className={BUTTON}>Email certificate</Link> : null}
          </>
        ) : null
      }
    >
      <p className="truncate">{job.address_text}</p>
      {/* Date, schedule link and pill share one line on a wide screen. */}
      <div className="flex flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
        {job.scheduled_date ? (
          <p className="flex flex-wrap items-center gap-x-3">
            <span className={overdue ? 'font-medium text-red-800' : ''}>{formatDate(job.scheduled_date)}</span>
            <Link href={ctx.scheduleHref} className="-my-2 inline-flex min-h-tap items-center font-semibold text-accent hover:underline">Open schedule<ChevronRight aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} /></Link>
          </p>
        ) : group === 'scheduled' || group === 'to_schedule' ? (
          <p>Not scheduled</p>
        ) : null}
        {pill || days || gap ? (
          <p className="flex flex-wrap items-center gap-2 pt-1 sm:pt-0">
            {pill}
            {days ? <span data-aging="none" className="font-medium">{days}</span> : null}
            {/* Waiting on a crew or a date is amber; red is for overdue, stuck or a problem. */}
            {gap ? <span className={cn('font-medium', job.catch_up?.stuck ? 'text-red-800' : alertClass('warning').ink)}>{gap}</span> : null}
          </p>
        ) : null}
      </div>
      {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="mt-1" /> : null}
    </ListRow>
  )
}

/** Jobs in a row share one card; a builder's development keeps its own card between them. */
function Rows({ jobs, group, ctx }: { jobs: OpsBoardJob[]; group: WorkGroupKey; ctx: WorkListContext }) {
  const blocks: Array<{ key: string; jobs: OpsBoardJob[] } | Extract<ReturnType<typeof groupColumnByDevelopment<OpsBoardJob>>[number], { kind: 'development' }>> = []
  for (const entry of groupColumnByDevelopment(jobs)) {
    if (entry.kind !== 'job') { blocks.push(entry); continue }
    const last = blocks[blocks.length - 1]
    if (last && !('kind' in last)) last.jobs.push(entry.job)
    else blocks.push({ key: entry.job.id, jobs: [entry.job] })
  }
  const card = (list: OpsBoardJob[], key: string) => (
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
    </div>
  )
}

/**
 * The Work list: one section per open stage (empty ones are left out; the strip still shows their zero) and the folded Done section
 * (last 30 days, count shown). `doneOlder` = closed jobs older than that, found by search.
 */
export function WorkList({
  groups,
  ctx,
  doneOpen,
  onDoneToggle,
  doneOlder,
  showEmpty = true,
  onClearFilters,
}: {
  groups: Array<WorkGroup<OpsBoardJob>>
  ctx: WorkListContext
  doneOpen: boolean
  onDoneToggle: (open: boolean) => void
  doneOlder: number
  /** Say "No jobs match." when nothing is listed. */
  showEmpty?: boolean
  /** A search or filter is on: the no-match card offers to clear it. */
  onClearFilters?: () => void
}) {
  const router = useRouter()
  const open = groups.filter((g) => g.key !== 'done' && g.jobs.length > 0)
  const done = groups.find((g) => g.key === 'done')?.jobs ?? []
  return (
    <div className="space-y-6">
      {showEmpty && open.length === 0 && done.length === 0 ? <EmptyState title="No jobs match." action={onClearFilters ? <Button variant="secondary" onClick={onClearFilters}>Clear filters</Button> : undefined} /> : null}
      {open.map((g) => (
        <section key={g.key} id={`work-group-${g.key}`} aria-labelledby={`work-group-h-${g.key}`} data-group={g.key} className="scroll-mt-20">
          <h2 id={`work-group-h-${g.key}`} className="mb-2 flex items-center gap-2 text-ui-lg font-semibold text-ink">
            <span aria-hidden="true" className={cn('h-5 w-1.5 shrink-0 rounded-full', statusClass(STAGE_STATUS[g.key]).solid)} />
            {g.label}
            <span data-testid="group-count" className="text-ui-sm font-semibold tabular-nums">{g.jobs.length}</span>
          </h2>
          <Rows jobs={g.jobs} group={g.key} ctx={ctx} />
        </section>
      ))}
      {/* Nothing closed = nothing drawn, until someone taps the Done stage to ask. */}
      {done.length > 0 || doneOlder > 0 || doneOpen ? (
      <details
        id="work-group-done"
        data-group="done"
        open={doneOpen}
        onToggle={(e) => onDoneToggle((e.currentTarget as HTMLDetailsElement).open)}
        className="group scroll-mt-20"
      >
        <summary className="flex min-h-tap cursor-pointer select-none list-none flex-wrap items-center gap-x-2 text-ui-lg font-semibold text-ink [&::-webkit-details-marker]:hidden">
          <ChevronDown aria-hidden="true" className="h-5 w-5 -rotate-90 text-ink-muted group-open:rotate-0" strokeWidth={1.75} />
          <span aria-hidden="true" className={cn('h-5 w-1.5 shrink-0 rounded-full', statusClass(STAGE_STATUS.done).solid)} />
          Done <span data-testid="group-count" className="text-ui-sm font-semibold tabular-nums">{done.length}</span>
          <span className="text-ui-sm font-normal text-ink-muted">closed in the last 30 days{doneOlder > 0 ? ` · ${doneOlder} older, search to find them` : ''}</span>
        </summary>
        {done.length === 0 ? (
          <p className="mt-2 text-ui-base text-ink">No completed jobs found.</p>
        ) : (
          <ListCard className="mt-2">
            {done.map((job) => {
              const open = ctx.onOpen ? openInPanel(() => ctx.onOpen!(job.id)) : undefined
              return (
                <ListRow
                  key={job.id}
                  data-job-id={job.id}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('a, button')) return
                    if (ctx.onOpen) ctx.onOpen(job.id)
                    else router.push(`/ops/jobs/${job.id}`)
                  }}
                  title={<Link href={`/ops/jobs/${job.id}`} onClick={open} className="line-clamp-2 hover:underline">{job.customer?.name || '—'} <span className="whitespace-nowrap text-ui-sm font-normal tabular-nums">{job.job_number}</span></Link>}
                  value={job.sale_amount ? formatMoney(job.sale_amount) : null}
                  actions={
                    <>
                      <Button asChild variant="secondary"><Link href={`/ops/jobs/${job.id}`} onClick={open}>Open</Link></Button>
                      {job.status === 'collected' ? <Link href={opsJobCompletionCertificateHref(job.id)} prefetch={false} className={BUTTON}>Email certificate</Link> : null}
                    </>
                  }
                >
                  <p className="truncate">{job.address_text}</p>
                </ListRow>
              )
            })}
          </ListCard>
        )}
      </details>
      ) : null}
    </div>
  )
}
