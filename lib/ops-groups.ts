import { jobNextStepGap } from '@/lib/job-catch-up'
import { isJobToSchedule } from '@/lib/job-queue-rules'
import { jobStage } from '@/lib/ops-stages'
import { paymentStatusChip } from '@/lib/job-status'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { daysBetweenYmd } from '@/lib/service-plans'

/**
 * The Work list's groups, in the order they show. Every non-cancelled job has exactly ONE home: the first group that fits
 * (Needs a next step wins over the stage groups), and collected jobs are "Done". Pure.
 *
 * Agreement with Today's Needs doing: "Needs scheduling" is `isJobToSchedule` and "Waiting on payment" is `complete` and not paid
 * (lib/job-queue-rules.ts, the same constants lib/today.ts queries with); "Needs a next step" is `jobNextStepGap`, which reads
 * the same data-health problems Today's Needs-you list is built from (via job catch-up) plus a missing date / crew.
 */
export const WORK_GROUPS = [
  { key: 'needs_step', label: 'Needs a next step' },
  { key: 'needs_scheduling', label: 'Needs scheduling' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'waiting_payment', label: 'Waiting on payment' },
  { key: 'close_out', label: 'Ready to close out' },
  { key: 'on_hold', label: 'On hold' },
  { key: 'other', label: 'Other' },
] as const

export type WorkGroupKey = (typeof WORK_GROUPS)[number]['key']
export type WorkGroupOrDone = WorkGroupKey | 'done'

type GroupJob = Pick<OpsBoardJob, 'status' | 'needs_materials' | 'scheduled_date' | 'assigned_crew' | 'assigned_sub' | 'catch_up' | 'sale_amount' | 'collected_cents'>

/** A complete job counts as paid by the board's own payment chip (one collection rule, lib/job-collection.ts underneath). */
function isPaidUp(job: GroupJob): boolean {
  const label = paymentStatusChip(job as never)?.label
  return label === 'Paid in full' || label === 'Closed with balance'
}

/** Which group an open or collected job is in. Cancelled jobs have no group (null): they are listed apart. */
export function jobGroup(job: GroupJob, materialsOn: boolean): WorkGroupOrDone | null {
  if (job.status === 'cancelled') return null
  if (job.status === 'collected') return 'done'
  const stage = jobStage(job, materialsOn)
  if (stage === 'on_hold') return 'on_hold'
  if (stage === 'other') return 'other'
  if (jobNextStepGap(job)) return 'needs_step'
  if (isJobToSchedule(job)) return 'needs_scheduling'
  // A sold / materials job that already has an install date is scheduled (Today's "jobs to schedule" leaves it out too).
  if (stage === 'sold' || stage === 'materials' || stage === 'scheduled') return 'scheduled'
  if (stage === 'in_progress') return 'in_progress'
  return isPaidUp(job) ? 'close_out' : 'waiting_payment'
}

/* ------------------------------------------------------------------------ *
 * Aging: days in the current stage, amber / red over a target
 * ------------------------------------------------------------------------ */

export type AgingTarget = { amber: number; red: number }
export type WorkBoardTargets = { needs_scheduling: AgingTarget; waiting_payment: AgingTarget }

/** THE defaults (days). A company's own are `orgs.settings.workBoardTargets` (read by the page, validated by {@link parseWorkBoardTargets}). */
export const WORK_BOARD_TARGET_DEFAULTS: WorkBoardTargets = {
  needs_scheduling: { amber: 3, red: 7 },
  waiting_payment: { amber: 7, red: 14 },
}

/** A stored value that is not a clean pair of whole days (amber < red) falls back to the default for that stage. */
export function parseWorkBoardTargets(raw: unknown): WorkBoardTargets {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pick = (key: keyof WorkBoardTargets): AgingTarget => {
    const t = src[key] as { amber?: unknown; red?: unknown } | undefined
    const ok = t && Number.isInteger(t.amber) && Number.isInteger(t.red) && (t.amber as number) >= 0 && (t.red as number) > (t.amber as number) && (t.red as number) <= 365
    return ok ? { amber: t!.amber as number, red: t!.red as number } : WORK_BOARD_TARGET_DEFAULTS[key]
  }
  return { needs_scheduling: pick('needs_scheduling'), waiting_payment: pick('waiting_payment') }
}

export type RowAging = { days: number | null; level: 'none' | 'amber' | 'red'; label: string }
const NO_AGING: RowAging = { days: null, level: 'none', label: '' }
const LEVEL_RANK = { red: 2, amber: 1, none: 0 } as const

type AgingJob = Pick<OpsBoardJob, 'status' | 'scheduled_date' | 'sale_date' | 'started_at' | 'completed_at'> & { catch_up?: { idleWorkingDays: number | null } | null }
const ymd = (v: string | null | undefined) => (v ? v.slice(0, 10) : null)
const dayWord = (n: number) => `${n} day${n === 1 ? '' : 's'}`

function overTarget(days: number, t: AgingTarget): RowAging['level'] {
  return days >= t.red ? 'red' : days >= t.amber ? 'amber' : 'none'
}

/** Days in the stage the job is in, from what the job row already proves (sale date, start, finish). `todayYmd` is the company's day. */
export function rowAging(job: AgingJob, group: WorkGroupOrDone | null, todayYmd: string, targets: WorkBoardTargets = WORK_BOARD_TARGET_DEFAULTS): RowAging {
  const since = (d: string | null | undefined) => {
    const day = ymd(d)
    return day ? Math.max(0, daysBetweenYmd(day, todayYmd)) : null
  }
  if (group === 'needs_scheduling') {
    const n = since(job.sale_date)
    return n === null ? NO_AGING : { days: n, level: overTarget(n, targets.needs_scheduling), label: `${dayWord(n)} since sold` }
  }
  if (group === 'scheduled') {
    const day = ymd(job.scheduled_date)
    if (day && day < todayYmd) {
      const n = daysBetweenYmd(day, todayYmd)
      return { days: n, level: 'red', label: `Date passed ${dayWord(n)} ago` }
    }
    return NO_AGING
  }
  if (group === 'in_progress') {
    const n = since(job.started_at)
    return n === null ? NO_AGING : { days: n, level: 'none', label: `${dayWord(n)} in progress` }
  }
  if (group === 'waiting_payment' || group === 'close_out') {
    const n = since(job.completed_at)
    return n === null ? NO_AGING : { days: n, level: group === 'waiting_payment' ? overTarget(n, targets.waiting_payment) : 'none', label: `${dayWord(n)} since complete` }
  }
  if (group === 'needs_step') {
    const n = job.catch_up?.idleWorkingDays ?? null
    return n === null ? NO_AGING : { days: n, level: 'red', label: `${dayWord(n)} idle` }
  }
  return NO_AGING
}

/** Most overdue first: red before amber before none, then more days, then (stable) the job's place in the input. */
function byOverdue<J extends AgingJob & GroupJob>(group: WorkGroupKey, todayYmd: string, targets: WorkBoardTargets) {
  return (a: J, b: J) => {
    if (group === 'scheduled') return String(a.scheduled_date ?? '9999').localeCompare(String(b.scheduled_date ?? '9999'))
    const x = rowAging(a, group, todayYmd, targets)
    const y = rowAging(b, group, todayYmd, targets)
    return LEVEL_RANK[y.level] - LEVEL_RANK[x.level] || (y.days ?? -1) - (x.days ?? -1)
  }
}

/* ------------------------------------------------------------------------ *
 * Owner of the next step
 * ------------------------------------------------------------------------ */

/** Who has the next move, from fields the job already has: the explicit job owner (job catch-up) and the crew / sub on it. */
export function nextStepOwner(job: Pick<OpsBoardJob, 'assigned_crew' | 'assigned_sub' | 'catch_up'>): string | null {
  const c = job.catch_up
  const person = c && c.ownerKind === 'assigned' && c.owner ? c.owner : null
  const crew = job.assigned_crew?.name ?? job.assigned_sub?.company_name ?? null
  if (person && crew) return `${person} · ${crew}`
  return person ?? crew ?? (c && c.ownerKind === 'unassigned' ? 'No owner' : null)
}

/* ------------------------------------------------------------------------ *
 * Grouping
 * ------------------------------------------------------------------------ */

export type WorkGroup<J> = { key: WorkGroupKey; label: string; jobs: J[] }

/**
 * Splits jobs into the groups (non-empty only, in order) and the folded "Done" list. With `aging` the jobs inside each group
 * come most-overdue first; without it the input order is kept.
 */
export function groupWorkJobs<J extends GroupJob & AgingJob>(
  jobs: readonly J[],
  materialsOn: boolean,
  aging?: { todayYmd: string; targets?: WorkBoardTargets }
): { groups: WorkGroup<J>[]; done: J[] } {
  const byKey = new Map<WorkGroupKey, J[]>()
  const done: J[] = []
  for (const job of jobs) {
    const key = jobGroup(job, materialsOn)
    if (key === null) continue
    if (key === 'done') done.push(job)
    else byKey.set(key, [...(byKey.get(key) ?? []), job])
  }
  return {
    groups: WORK_GROUPS.filter((g) => (byKey.get(g.key)?.length ?? 0) > 0).map((g) => {
      const list = byKey.get(g.key) as J[]
      return { key: g.key, label: g.label, jobs: aging ? [...list].sort(byOverdue<J>(g.key, aging.todayYmd, aging.targets ?? WORK_BOARD_TARGET_DEFAULTS)) : list }
    }),
    done,
  }
}

/* ------------------------------------------------------------------------ *
 * Scheduled: the next 14 days
 * ------------------------------------------------------------------------ */

export const SCHEDULE_STRIP_DAYS = 14

function addDays(ymdValue: string, n: number): string {
  const [y, m, d] = ymdValue.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** Counts of scheduled jobs per day for today and the 13 days after (the company's `todayYmd`). */
export function scheduleStrip(jobs: ReadonlyArray<{ scheduled_date: string | null }>, todayYmd: string): Array<{ day: string; count: number }> {
  return Array.from({ length: SCHEDULE_STRIP_DAYS }, (_, i) => {
    const day = addDays(todayYmd, i)
    return { day, count: jobs.filter((j) => ymd(j.scheduled_date) === day).length }
  })
}
