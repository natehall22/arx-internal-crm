/**
 * Where a builder's lot stands: THE one rule, read by the Development board and by the lot job page (lib/lot-job-info.ts).
 * Pure and client-safe; the facts come from lib/lot-stage-db.ts.
 *
 * Stage (worked out over EVERY live job and crew on the lot, never one job alone):
 *   Not started -> Scheduled -> In progress -> Done -> Invoiced -> Paid, and "Mowing until sold".
 * - No job and no crew = Not started. A job that has nothing booked yet is also Not started (it is "ready, not scheduled").
 * - Done = every crew (any trade or work type) on the lot is done; a job with crew rows is decided by its crews alone; a job with no crew rows is done when the job itself is.
 *   It never reads a list of trades, so a company's own work types (grade, sod, interior cleaning by its own crew) all count.
 * - Invoiced = done and every job has an issued invoice. Paid = done and every job is paid in full (lib/job-collection.ts).
 * - Mowing until sold = the lot's other work is done (not yet invoiced) and a recurring plan (not a one-off visit; a winter pause still counts) is still on the lot.
 */
import type { BoardCrew } from '@/lib/development-board'
import { isTradeActive, isTradeComplete } from '@/lib/job-trades'

export const LOT_STAGES = ['not_started', 'scheduled', 'in_progress', 'done', 'mowing', 'invoiced', 'paid'] as const
export type LotStage = (typeof LOT_STAGES)[number]

export const LOT_STAGE_LABELS: Record<LotStage, string> = {
  not_started: 'Not started',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  done: 'Done',
  mowing: 'Mowing until sold',
  invoiced: 'Invoiced',
  paid: 'Paid',
}

/** The steps the lot job page draws, in order ("Mowing until sold" is shown at Done: it is the same place on the path). */
export const LOT_STAGE_STEPS = ['not_started', 'scheduled', 'in_progress', 'done', 'invoiced', 'paid'] as const satisfies readonly LotStage[]
export const lotStepIndex = (s: LotStage): number => Math.max(0, LOT_STAGE_STEPS.indexOf(s === 'mowing' ? 'done' : (s as (typeof LOT_STAGE_STEPS)[number])))

export type LotJobFact = {
  id: string
  status: string | null
  scheduled_date: string | null
  started_at: string | null
  completed_at: string | null
  created_at: string | null
  /** At least one issued (not draft, not void) invoice. */
  invoiced: boolean
  /** The one paid-in-full answer (lib/job-collection.ts). */
  paid: boolean
  /** Issued invoices' total, cents. null = not read (no money access). */
  invoicedCents: number | null
}

export type LotFacts = {
  /** Jobs on the lot that are not cancelled. */
  jobs: LotJobFact[]
  /** Crew rows (work orders) on the lot that are not cancelled. */
  crews: BoardCrew[]
  /** A recurring plan (active, or only paused for the winter, not ended, not one-off) at the lot. */
  mowing: boolean
  /** Today's visits of those recurring plans at the lot, with the crew they are assigned to (the board's "Today by crew"). */
  mowingToday?: Array<{ id: string; assigned_sub_id: string | null }>
}

export const NO_FACTS: LotFacts = { jobs: [], crews: [], mowing: false }

const jobMarkedDone = (j: Pick<LotJobFact, 'status' | 'completed_at'>) => j.status === 'complete' || j.status === 'collected' || !!j.completed_at

const liveCrews = (f: LotFacts) => f.crews.filter((c) => isTradeActive(c))

/** A job with crew rows is done when ALL its (live) crews are; the job's own status counts only for a job with no crew rows (a marked-complete job never hides a crew still to do). */
export function jobIsDone(j: LotJobFact, crews: readonly BoardCrew[]): boolean {
  const mine = crews.filter((c) => c.job_id === j.id && isTradeActive(c))
  return mine.length > 0 ? mine.every((c) => isTradeComplete(c)) : jobMarkedDone(j)
}

/** Every crew and job on the lot is finished (and there is something on it). */
export function lotWorkDone(f: LotFacts): boolean {
  const crews = liveCrews(f)
  if (f.jobs.length === 0 && crews.length === 0) return false
  const jobIds = new Set(f.jobs.map((j) => j.id))
  const loose = crews.filter((c) => !c.job_id || !jobIds.has(c.job_id))
  return f.jobs.every((j) => jobIsDone(j, crews)) && loose.every((c) => isTradeComplete(c))
}

/** The stage before the mowing override: the work itself. */
export function lotWorkStage(f: LotFacts): LotStage {
  const crews = liveCrews(f)
  if (f.jobs.length === 0 && crews.length === 0) return 'not_started'
  if (lotWorkDone(f)) {
    if (f.jobs.length > 0 && f.jobs.every((j) => j.paid)) return 'paid'
    if (f.jobs.length > 0 && f.jobs.every((j) => j.invoiced || j.paid)) return 'invoiced'
    return 'done'
  }
  const started = crews.some((c) => isTradeComplete(c) || c.status === 'in_progress') || f.jobs.some((j) => j.status === 'in_progress' || !!j.started_at || jobIsDone(j, crews))
  if (started) return 'in_progress'
  const booked = crews.some((c) => !!c.scheduled_date) || f.jobs.some((j) => !!j.scheduled_date)
  return booked ? 'scheduled' : 'not_started'
}

/** THE lot stage. */
export function lotStage(f: LotFacts): LotStage {
  const s = lotWorkStage(f)
  return s === 'done' && f.mowing ? 'mowing' : s
}

export type DevelopmentProgress = {
  total: number
  counts: Record<LotStage, number>
  /** Lots whose work is finished: done, mowing until sold, invoiced or paid. */
  finished: number
  /** Whole percent of lots finished. */
  percent: number
}

/** Pure. Counts per stage for one development's ACTIVE lots (the loader only reads active lots) and the bar's percent. */
export function developmentProgress(lots: ReadonlyArray<{ stage: LotStage }>): DevelopmentProgress {
  const counts = Object.fromEntries(LOT_STAGES.map((s) => [s, 0])) as Record<LotStage, number>
  for (const l of lots) counts[l.stage] += 1
  const total = lots.length
  const finished = counts.done + counts.mowing + counts.invoiced + counts.paid
  return { total, counts, finished, percent: total === 0 ? 0 : Math.round((finished / total) * 100) }
}

/** "3 not started · 2 in progress · 8 done" (stages with lots, in path order). */
export function progressText(p: DevelopmentProgress): string {
  return LOT_STAGES.filter((s) => p.counts[s] > 0).map((s) => `${p.counts[s]} ${LOT_STAGE_LABELS[s].toLowerCase()}`).join(' · ')
}

/** "Lot: In progress · 3 of 4 crews done" (the lot-wide answer, shown under one job's own stage). */
export function lotLineOf(f: LotFacts): string {
  const crews = liveCrews(f)
  const done = crews.filter((c) => isTradeComplete(c)).length
  return `Lot: ${LOT_STAGE_LABELS[lotStage(f)]}${crews.length > 0 ? ` · ${done} of ${crews.length} crew${crews.length === 1 ? '' : 's'} done` : ''}`
}
