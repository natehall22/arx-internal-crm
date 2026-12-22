'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { useState } from 'react'

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { groupColumnByDevelopment } from '@/lib/development-board'
import { formatDate, formatMoney } from '@/lib/format'
import { openInPanel } from '@/components/ui/side-panel'
import { JobCatchUpLine } from '@/components/ops/JobCatchUp'
import { jobNextStepGap } from '@/lib/job-catch-up'
import { isJobPastDue, JOB_STATUS_CONFIG, resumeStatusForJob } from '@/lib/job-status'
import { canShowCompletionCertificateBoardLink, opsJobCompletionCertificateHref } from '@/lib/ops-completion-cert-link'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { isPaidUp, isStuck, ownerInitials, rowAging, type WorkBoardTargets, type WorkClock, type WorkGroup, type WorkGroupKey } from '@/lib/ops-groups'

const BUTTON = 'inline-flex min-h-[44px] w-full items-center justify-center rounded-ui border border-gray-400 bg-white px-4 text-base font-semibold text-[#2c2c2a] hover:bg-gray-50 sm:w-auto'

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
        className="min-h-[44px] max-w-[11rem] rounded-ui border border-gray-400 bg-white px-2 text-base text-[#2c2c2a]"
      >
        <option value="">{owners.defaultOwnerId ? 'Company default' : 'No owner'}</option>
        {owners.people.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
    )
  }
  const cls = `inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-ui border px-3 text-base font-semibold ${id ? 'border-gray-400 bg-gray-100 text-[#2c2c2a]' : 'border-red-400 bg-red-50 text-red-900'}`
  // No owner shows a dash under the "Owner" title (the title already says what is missing; aria-label says it in words).
  const shown = id ? label : '—'
  return (
    <div className="flex flex-col items-center gap-0.5">
      <span className="text-sm font-semibold leading-none text-[#2c2c2a]" aria-hidden="true">Owner</span>
      {owners.canEdit ? (
        <button type="button" onClick={() => setEditing(true)} aria-label={`${full}. Change owner`} title={full} data-testid="owner-chip" className={cls}>{shown}</button>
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
  return (
    <li data-job-id={job.id} data-stuck={stuck ? 'true' : undefined} onClick={openJob} className="flex cursor-pointer flex-col gap-2 px-3 py-3 hover:bg-gray-50 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-[#2c2c2a]">
          <Link href={`/ops/jobs/${job.id}`} onClick={inPanel} className="font-mono text-base font-semibold hover:underline">{job.priority === 'urgent' ? 'Urgent · ' : ''}{job.job_number}</Link>
          <span className="text-base">{job.customer?.name || '—'}</span>
        </p>
        <p className="truncate text-sm text-[#2c2c2a]">{job.address_text}</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[#2c2c2a]">
          {job.scheduled_date ? (
            <>
              <span className={overdue ? 'font-semibold text-red-800' : ''}>{formatDate(job.scheduled_date)}</span>
              <Link href={ctx.scheduleHref} className="font-semibold text-brand-800 underline">Open schedule →</Link>
            </>
          ) : group === 'scheduled' || group === 'to_schedule' ? (
            <span>Not scheduled</span>
          ) : null}
          {job.status === 'on_hold' ? <Badge tone="warning" className="font-semibold">On hold</Badge> : null}
          {paid ? <Badge tone="success" className="font-semibold">Paid — close out</Badge> : null}
          {aging.label ? (
            aging.level === 'none' ? (
              <span data-aging="none" className="font-semibold">{aging.label}</span>
            ) : (
              <Badge data-aging={aging.level} tone={aging.level === 'red' ? 'danger' : 'warning'} className="font-semibold">{aging.label}</Badge>
            )
          ) : null}
          {gap ? <span className="font-semibold text-red-800">{gap}</span> : null}
        </p>
        {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} className="mt-1" /> : null}
      </div>
      <div className="flex items-center justify-between gap-3 sm:justify-end">
        <OwnerChip job={job} owners={ctx.owners} />
        {job.sale_amount ? <p className="text-base font-semibold tabular-nums text-[#2c2c2a] sm:w-24 sm:text-right">{formatMoney(job.sale_amount)}</p> : <span className="hidden sm:block sm:w-24" />}
      </div>
      <div className="flex shrink-0 flex-col gap-2 sm:w-40">
        {job.status === 'on_hold' ? (
          <button type="button" onClick={() => ctx.onResume(job)} className={BUTTON}>Resume → {JOB_STATUS_CONFIG[resumeStatusForJob(job)].label}</button>
        ) : needsSchedule(job, group) ? (
          <button type="button" onClick={() => ctx.onSchedule(job)} className={BUTTON}>Schedule</button>
        ) : group === 'to_collect' && !paid ? (
          <Link href={`/ops/jobs/${job.id}#payments-section`} className={BUTTON}>Collect payment</Link>
        ) : (
          <Link href={`/ops/jobs/${job.id}`} onClick={paid ? undefined : inPanel} className={BUTTON}>{paid ? 'Close out' : 'Open'}</Link>
        )}
        {group === 'to_collect' && canShowCompletionCertificateBoardLink(job.status) ? (
          <Link href={opsJobCompletionCertificateHref(job.id)} prefetch={false} className={BUTTON}>Email certificate</Link>
        ) : null}
      </div>
    </li>
  )
}

function Rows({ jobs, group, ctx }: { jobs: OpsBoardJob[]; group: WorkGroupKey; ctx: WorkListContext }) {
  return (
    <ul className="space-y-3">
      {groupColumnByDevelopment(jobs).map((entry) =>
        entry.kind === 'job' ? (
          <li key={entry.job.id} className="rounded-ui border bg-white">
            <ul><WorkRow job={entry.job} group={group} ctx={ctx} /></ul>
          </li>
        ) : (
          <li key={entry.key}>
            <DevelopmentGroupCard
              name={entry.name}
              builder={entry.builder}
              customerId={entry.customerId}
              jobs={entry.jobs}
              forceOpen={ctx.filtering}
              renderJob={(job) => (
                <div key={job.id} className="rounded-ui border bg-white">
                  <ul><WorkRow job={job} group={group} ctx={ctx} /></ul>
                </div>
              )}
            />
          </li>
        )
      )}
    </ul>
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
}: {
  groups: Array<WorkGroup<OpsBoardJob>>
  ctx: WorkListContext
  doneOpen: boolean
  onDoneToggle: (open: boolean) => void
  doneOlder: number
  /** Say "No jobs match." when nothing is listed. */
  showEmpty?: boolean
}) {
  const open = groups.filter((g) => g.key !== 'done' && g.jobs.length > 0)
  const done = groups.find((g) => g.key === 'done')?.jobs ?? []
  return (
    <div className="space-y-6">
      {showEmpty && open.length === 0 && done.length === 0 ? <div className="rounded-ui border bg-white p-6 text-center text-base text-[#2c2c2a]">No jobs match.</div> : null}
      {open.map((g) => (
        <section key={g.key} id={`work-group-${g.key}`} aria-labelledby={`work-group-h-${g.key}`} data-group={g.key} className="scroll-mt-20">
          <h2 id={`work-group-h-${g.key}`} className="mb-2 flex items-baseline gap-2 text-lg font-semibold text-[#2c2c2a]">
            {g.label}
            <span data-testid="group-count" className="text-base font-medium tabular-nums">{g.jobs.length}</span>
          </h2>
          <Rows jobs={g.jobs} group={g.key} ctx={ctx} />
        </section>
      ))}
      <details
        id="work-group-done"
        data-group="done"
        open={doneOpen}
        onToggle={(e) => onDoneToggle((e.currentTarget as HTMLDetailsElement).open)}
        className="scroll-mt-20 rounded-ui border bg-white p-4"
      >
        <summary className="min-h-[44px] cursor-pointer select-none text-lg font-semibold text-[#2c2c2a]">
          Done <span data-testid="group-count" className="text-base font-medium tabular-nums">{done.length}</span>
          <span className="ml-2 text-sm font-normal">closed in the last 30 days{doneOlder > 0 ? ` · ${doneOlder} older, search to find them` : ''}</span>
        </summary>
        {done.length === 0 ? (
          <p className="mt-3 text-base text-[#2c2c2a]">No completed jobs found.</p>
        ) : (
          <ul className="mt-3 divide-y">
            {done.map((job) => (
              <li key={job.id} data-job-id={job.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <p className="text-[#2c2c2a]"><Link href={`/ops/jobs/${job.id}`} onClick={ctx.onOpen ? openInPanel(() => ctx.onOpen!(job.id)) : undefined} className="font-mono text-base font-semibold hover:underline">{job.job_number}</Link> <span className="text-base">{job.customer?.name || '—'}</span></p>
                  <p className="truncate text-sm text-[#2c2c2a]">{job.address_text}</p>
                </div>
                {job.sale_amount ? <p className="text-base font-semibold tabular-nums text-[#2c2c2a] sm:w-24 sm:text-right">{formatMoney(job.sale_amount)}</p> : null}
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                  {job.status === 'collected' ? <Link href={opsJobCompletionCertificateHref(job.id)} prefetch={false} className={BUTTON}>Email certificate</Link> : null}
                  <Link href={`/ops/jobs/${job.id}`} onClick={ctx.onOpen ? openInPanel(() => ctx.onOpen!(job.id)) : undefined} className={BUTTON}>Open</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  )
}
