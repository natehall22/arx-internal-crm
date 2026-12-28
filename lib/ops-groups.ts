import type { StatusKey } from '@/lib/color-code'
import { DEFAULT_WEEK_START_DAY, weekStartOf } from '@/lib/dispatch-week'
import { effectiveOwnerId, jobNextStepGap } from '@/lib/job-catch-up'
import { isJobToSchedule, jobHasNothingToCollect } from '@/lib/job-queue-rules'
import { jobStage } from '@/lib/ops-stages'
import { boardJobCollection, resumeStatusForJob, type BoardJobCollectionFields } from '@/lib/job-status'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { addDaysYmd, daysBetweenYmd, ymdInZone } from '@/lib/service-plans'

/**
 * The Work board's groups: ONE list by stage, every job in exactly one group. "On hold" is a filter, not a group: a paused job
 * sits in the stage it will resume to (lib/job-status.ts `resumeStatusForJob`) with an "On hold" flag. Cancelled jobs have no group.
 *
 * Today's Needs doing and this board read the same rules (lib/job-queue-rules.ts: jobs to schedule, awaiting payment, nothing to
 * collect), but they are different lists: the board gives each job ONE home, Today lists a job under every card it fits, so their
 * counts are not meant to be added or compared line by line. Pure.
 */
export const WORK_GROUPS = [
  { key: 'to_schedule', label: 'Sold / To schedule' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'to_collect', label: 'To collect' },
  { key: 'done', label: 'Done' },
] as const

export type WorkGroupKey = (typeof WORK_GROUPS)[number]['key']
/** The color each stage wears (lib/color-code.ts), on the board and on the dashboard's bar. */
export const STAGE_STATUS: Record<WorkGroupKey, StatusKey> = { to_schedule: 'sold', scheduled: 'scheduled', in_progress: 'in_progress', to_collect: 'done', done: 'paid' }
export const OPEN_GROUP_KEYS = ['to_schedule', 'scheduled', 'in_progress', 'to_collect'] as const

type GroupJob = Pick<OpsBoardJob, 'status' | 'needs_materials' | 'scheduled_date' | 'assigned_crew' | 'assigned_sub' | 'catch_up' | 'started_at' | 'materials_status'> & Partial<BoardJobCollectionFields> & Pick<BoardJobCollectionFields, 'sale_amount'>

/** Paid in full by the ONE collection rule (lib/job-collection.ts). */
export function isPaidUp(job: Partial<BoardJobCollectionFields> & Pick<BoardJobCollectionFields, 'sale_amount'>): boolean {
  return boardJobCollection(job).paidInFull
}

/** Which group a job is in. Cancelled jobs have no group (null): they are not on the board. */
export function jobGroup(job: GroupJob, materialsOn: boolean): WorkGroupKey | null {
  if (job.status === 'cancelled') return null
  if (job.status === 'collected') return 'done'
  if (job.status === 'on_hold') {
    const resume = resumeStatusForJob(job)
    return resume === 'in_progress' ? 'in_progress' : resume === 'scheduled' ? 'scheduled' : 'to_schedule'
  }
  const stage = jobStage(job, materialsOn)
  // A status the board does not know waits in the first group (a person has to look at it) — never dropped.
  if (stage === 'other') return 'to_schedule'
  if (isJobToSchedule(job)) return 'to_schedule'
  // A sold / materials job that already has an install date is scheduled (Today's "jobs to schedule" leaves it out too).
  if (stage === 'sold' || stage === 'materials' || stage === 'scheduled') return 'scheduled'
  if (stage === 'in_progress') return 'in_progress'
  // Complete. Nothing to collect (no sale amount, not billed by the hour — a builder's lot job) = done; it never waits on payment.
  return jobHasNothingToCollect(boardJobCollection(job)) ? 'done' : 'to_collect'
}

/* ------------------------------------------------------------------------ *
 * Aging: days in the current stage, "stuck after N days"
 * ------------------------------------------------------------------------ */

/** Days after which a job in the stage is "stuck" (Settings → Job setup → Work board). Scheduled has none: a passed date is stuck. */
export type WorkBoardTargets = { to_schedule: number; in_progress: number; to_collect: number }

/** THE defaults. A company's own are `orgs.settings.workBoardTargets` (validated by {@link parseWorkBoardTargets}). */
export const WORK_BOARD_TARGET_DEFAULTS: WorkBoardTargets = { to_schedule: 7, in_progress: 30, to_collect: 14 }
export const TARGET_KEYS = ['to_schedule', 'in_progress', 'to_collect'] as const

/** A stored value that is not a whole number of days from 1 to 365 falls back to the default for that stage. */
export function parseWorkBoardTargets(raw: unknown): WorkBoardTargets {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pick = (key: keyof WorkBoardTargets): number => {
    const v = src[key]
    return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 365 ? v : WORK_BOARD_TARGET_DEFAULTS[key]
  }
  return { to_schedule: pick('to_schedule'), in_progress: pick('in_progress'), to_collect: pick('to_collect') }
}

/** Amber starts at half the stuck-after days. */
const amberAfter = (stuckAfter: number) => Math.max(1, Math.floor(stuckAfter / 2))

/** `level` plus a WORD, so the chip never relies on colour alone: "Slow" (amber) / "Stuck" (red). */
export type RowAging = { days: number | null; level: 'none' | 'amber' | 'red'; label: string }
const NO_AGING: RowAging = { days: null, level: 'none', label: '' }
const LEVEL_RANK = { red: 2, amber: 1, none: 0 } as const

type AgingJob = Pick<OpsBoardJob, 'status' | 'scheduled_date' | 'sale_date' | 'started_at' | 'completed_at'>
const ymd = (v: string | null | undefined) => (v ? v.slice(0, 10) : null)

/** The company's day (`orgs.timezone`), today in it, and the day its week starts on (`orgs.settings.scheduling.weekStartDay`). */
export type WorkClock = { todayYmd: string; timeZone: string; weekStartDay?: number }
export const workClock = (now: Date, timeZone: string, weekStartDay: number = DEFAULT_WEEK_START_DAY): WorkClock => ({ todayYmd: ymdInZone(now, timeZone), timeZone, weekStartDay })

/** A timestamp's calendar day in the company's zone (never a UTC slice). Not a valid instant = null. */
function dayOfInstant(t: string | null | undefined, timeZone: string): string | null {
  if (!t) return null
  const d = new Date(t)
  return Number.isNaN(d.getTime()) ? null : ymdInZone(d, timeZone)
}
const dayWord = (n: number) => `${n} day${n === 1 ? '' : 's'}`

function ageChip(days: number, stuckAfter: number): RowAging {
  const level = days >= stuckAfter ? 'red' : days >= amberAfter(stuckAfter) ? 'amber' : 'none'
  return { days, level, label: `${dayWord(days)}${level === 'red' ? ' · Stuck' : level === 'amber' ? ' · Slow' : ''}` }
}

/** Days in the stage the job is in, from what the job row already proves (sale date, start, finish). `todayYmd` is the company's day. */
export function rowAging(job: AgingJob, group: WorkGroupKey | null, clock: WorkClock, targets: WorkBoardTargets = WORK_BOARD_TARGET_DEFAULTS): RowAging {
  const todayYmd = clock.todayYmd
  const sinceDay = (day: string | null) => (day ? Math.max(0, daysBetweenYmd(day, todayYmd)) : null)
  // sale_date is a DATE; started_at / completed_at are instants, so they are read as the company's calendar day (a 9 PM finish is that evening's day).
  const since = (d: string | null | undefined) => sinceDay(ymd(d))
  const sinceInstant = (t: string | null | undefined) => sinceDay(dayOfInstant(t, clock.timeZone))
  if (job.status === 'on_hold') return NO_AGING
  if (group === 'to_schedule') {
    const n = since(job.sale_date)
    return n === null ? NO_AGING : ageChip(n, targets.to_schedule)
  }
  if (group === 'scheduled') {
    const day = ymd(job.scheduled_date)
    if (day && day < todayYmd) {
      const n = daysBetweenYmd(day, todayYmd)
      return { days: n, level: 'red', label: `Date passed ${dayWord(n)} ago · Stuck` }
    }
    return NO_AGING
  }
  if (group === 'in_progress') {
    const n = sinceInstant(job.started_at)
    return n === null ? NO_AGING : ageChip(n, targets.in_progress)
  }
  if (group === 'to_collect') {
    const n = sinceInstant(job.completed_at)
    return n === null ? NO_AGING : ageChip(n, targets.to_collect)
  }
  return NO_AGING
}

/** "Stuck": over its stage's stuck-after days (or a passed install date), or job catch-up / a missing date or crew says so. One rule for the strip, the chip and the filter. */
export function isStuck(job: GroupJob & AgingJob, group: WorkGroupKey | null, clock: WorkClock, targets: WorkBoardTargets): boolean {
  if (job.status === 'on_hold' || group === 'done' || group === null) return false
  return rowAging(job, group, clock, targets).level === 'red' || jobNextStepGap(job) !== null
}

/* ------------------------------------------------------------------------ *
 * Job owner: the job's own, else the company default
 * ------------------------------------------------------------------------ */

export function ownerInitials(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[words.length - 1][0]).toUpperCase()
}

/* ------------------------------------------------------------------------ *
 * Grouping
 * ------------------------------------------------------------------------ */

export type WorkGroup<J> = { key: WorkGroupKey; label: string; jobs: J[] }

/**
 * Done keeps only jobs closed out in the last 30 days; older ones are found by search. The close-out day is the newest of the
 * forced-close time and the last payment for a collected job (that is when it was paid up), else the finish time
 * (`completed_at`), else the sale day — a job with none of them stays visible rather than vanishing.
 */
export const DONE_DAYS = 30
export function closeOutInstant(job: Pick<OpsBoardJob, 'status' | 'completed_at' | 'close_balance_at' | 'last_payment_at'>): string | null {
  if (job.status === 'collected') {
    const stamps = [job.close_balance_at, job.last_payment_at].filter((v): v is string => !!v).sort()
    if (stamps.length > 0) return stamps[stamps.length - 1]
  }
  return job.completed_at ?? null
}
export function isRecentDone(job: Pick<OpsBoardJob, 'status' | 'completed_at' | 'sale_date' | 'close_balance_at' | 'last_payment_at'>, clock: WorkClock): boolean {
  const day = dayOfInstant(closeOutInstant(job), clock.timeZone) ?? ymd(job.sale_date)
  return !day || daysBetweenYmd(day, clock.todayYmd) <= DONE_DAYS
}

/**
 * Splits jobs into the five groups (all of them, in order; empty ones keep their place so the strip never loses a stage). With
 * `aging` the jobs inside each open group come most-overdue first; without it the input order is kept.
 */
export function groupWorkJobs<J extends GroupJob & AgingJob>(
  jobs: readonly J[],
  materialsOn: boolean,
  aging?: { clock: WorkClock; targets?: WorkBoardTargets }
): WorkGroup<J>[] {
  const byKey = new Map<WorkGroupKey, J[]>()
  for (const job of jobs) {
    const key = jobGroup(job, materialsOn)
    if (key !== null) byKey.set(key, [...(byKey.get(key) ?? []), job])
  }
  const targets = aging?.targets ?? WORK_BOARD_TARGET_DEFAULTS
  return WORK_GROUPS.map((g) => {
    const list = byKey.get(g.key) ?? []
    if (!aging || g.key === 'done') return { key: g.key, label: g.label, jobs: list }
    const cmp = (a: J, b: J) => {
      if (g.key === 'scheduled') return String(a.scheduled_date ?? '9999').localeCompare(String(b.scheduled_date ?? '9999'))
      const x = rowAging(a, g.key, aging.clock, targets)
      const y = rowAging(b, g.key, aging.clock, targets)
      return LEVEL_RANK[y.level] - LEVEL_RANK[x.level] || (y.days ?? -1) - (x.days ?? -1)
    }
    return { key: g.key, label: g.label, jobs: [...list].sort(cmp) }
  })
}

/* ------------------------------------------------------------------------ *
 * When the work is booked (the board's date filter and week bars)
 * ------------------------------------------------------------------------ */

export const WHEN_KEYS = ['past', 'w0', 'w1', 'w2', 'w3', 'later', 'none'] as const
export type WhenKey = (typeof WHEN_KEYS)[number]

/** Which bucket an install date falls in, counted from the company's today: before today, this week, the next three, later, or no date. */
export function whenBucket(scheduledDate: string | null | undefined, clock: WorkClock): WhenKey {
  const day = ymd(scheduledDate)
  if (!day) return 'none'
  if (day < clock.todayYmd) return 'past'
  const weeks = Math.floor(daysBetweenYmd(weekStartOf(clock.todayYmd, clock.weekStartDay ?? DEFAULT_WEEK_START_DAY), day) / 7)
  return weeks <= 0 ? 'w0' : weeks === 1 ? 'w1' : weeks === 2 ? 'w2' : weeks === 3 ? 'w3' : 'later'
}

/** `long` for the menu, hover and screen readers; `short` fits under a bar. */
export function whenLabels(clock: WorkClock): Record<WhenKey, { long: string; short: string }> {
  const first = weekStartOf(clock.todayYmd, clock.weekStartDay ?? DEFAULT_WEEK_START_DAY)
  const at = (weeks: number) => new Date(`${addDaysYmd(first, weeks * 7)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return {
    past: { long: 'Date passed', short: 'Late' },
    w0: { long: 'This week', short: 'This wk' },
    w1: { long: 'Next week', short: 'Next wk' },
    w2: { long: `Week of ${at(2)}`, short: at(2).replace(' ', '\u00a0') },
    w3: { long: `Week of ${at(3)}`, short: at(3).replace(' ', '\u00a0') },
    later: { long: 'Later', short: 'Later' },
    none: { long: 'No date yet', short: 'No date' },
  }
}
