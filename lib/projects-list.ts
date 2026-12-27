/**
 * The /projects list rules (pure, client-safe): which status filter a project falls under, and which trades are on it.
 */
import { outstandingCents } from '@/lib/job-collection'
import { boardJobCollection, CANCELLED_JOB_STATUS, type BoardJobCollectionFields } from '@/lib/job-status'
import { crewLastDay, isTradeActive, isTradeComplete, tradesOnJob, type JobTradeCrew, type JobTradeFacts } from '@/lib/job-trades'
import { sortTradeSlugs, tradeLabel, type OrgTrade } from '@/lib/org-trades'

export const PROJECT_FILTERS = ['all', 'active', 'done', 'cancelled'] as const
export type ProjectFilter = (typeof PROJECT_FILTERS)[number]
export type ProjectBucket = Exclude<ProjectFilter, 'all'>

export function isProjectFilter(value: unknown): value is ProjectFilter {
  return (PROJECT_FILTERS as readonly unknown[]).includes(value)
}

/** What the four tiles narrow the list to. "Active" is the status filter itself. */
export const PROJECT_TILES = ['owed', 'stuck', 'week'] as const
export type ProjectTile = (typeof PROJECT_TILES)[number]
export type ProjectView = ProjectFilter | ProjectTile

export type ProjectJobRow = { id: string; status: string | null; job_type?: string | null }

export type ProjectTradeSource = {
  project_type?: string | null
  scope_of_work?: string | null
  production_jobs?: ProjectJobRow[] | ProjectJobRow | null
}

export type TradeChip = { slug: string; label: string }

export type ProjectListRow = {
  id: string
  customer: string
  address: string | null
  closer: string | null
  bucket: ProjectBucket
  /** The job's own stored status, else the project's. */
  status: string
  /** Whole days in that status, from recorded status changes only. null = not recorded. */
  days: number | null
  trades: TradeChip[]
  next: NextDate | null
  /** The next date is in the company's current week. */
  thisWeek: boolean
  /** Contract price in cents. null = none on file. Left out for a person who may not see job prices. */
  valueCents?: number | null
  /** What the job page shows as owed. null = nothing to say (no price, or it could not be read). Left out without job billing access. */
  owedCents?: number | null
}

function jobsOf<J extends ProjectJobRow>(project: { production_jobs?: J[] | J | null }): J[] {
  const jobs = project.production_jobs
  return Array.isArray(jobs) ? jobs : jobs ? [jobs] : []
}

const DONE = new Set(['complete', 'completed', 'collected'])

function bucketOf(status: string): ProjectBucket {
  if (status === CANCELLED_JOB_STATUS) return 'cancelled'
  return DONE.has(status) ? 'done' : 'active'
}

/** The jobs decide (any open job = active, else any finished one = done, else cancelled); with no job, the project's own status. `jobId` = the job that decided. */
export function projectState(project: ProjectTradeSource & { status?: string | null }): { bucket: ProjectBucket; status: string; jobId: string | null } {
  const jobs = jobsOf(project).filter((j) => j.status)
  for (const bucket of ['active', 'done', 'cancelled'] as const) {
    const job = jobs.find((j) => bucketOf(j.status as string) === bucket)
    if (job) return { bucket, status: job.status as string, jobId: job.id }
  }
  const own = String(project.status || 'open')
  return { bucket: bucketOf(own), status: own, jobId: null }
}

/** The jobs a project's trades and money are read from: cancelled ones count only when there is no other. */
export function countedJobs<J extends ProjectJobRow>(project: { production_jobs?: J[] | J | null }): J[] {
  const jobs = jobsOf(project)
  const live = jobs.filter((j) => j.status !== CANCELLED_JOB_STATUS)
  return live.length > 0 ? live : jobs
}

/** Every trade on the project's jobs (cancelled jobs count only when there is no other), as the company's own labels. */
export function projectTradeChips(
  project: ProjectTradeSource,
  factsByJob: ReadonlyMap<string, JobTradeFacts>,
  orgTrades: readonly OrgTrade[]
): TradeChip[] {
  const counted = countedJobs(project)
  const scopeText = project.scope_of_work
  const slugs =
    counted.length > 0
      ? counted.flatMap((j) => tradesOnJob({ ...factsByJob.get(j.id), jobType: j.job_type, scopeText }, orgTrades))
      : tradesOnJob({ jobType: project.project_type, scopeText }, orgTrades)
  return sortTradeSlugs(slugs, orgTrades).map((slug) => ({ slug, label: tradeLabel(slug, orgTrades) }))
}

/** `ahead` = today or later (a two-day booking counts through its last day). `passed` = gone by, and the job has not started. */
export type NextDate = { date: string; crew: string | null; ahead: boolean; passed: boolean }
export type DatedJob = ProjectJobRow & { scheduled_date?: string | null; crew?: string | null }

/**
 * The next day someone is booked on the project's open jobs, and who. Crew rows decide (a finished or removed one is over); a job with none
 * yet uses its own date. With nothing ahead, the last day booked. Pure; `today` is the company's day.
 */
export function nextDate(jobs: readonly DatedJob[], factsByJob: ReadonlyMap<string, { crews: readonly JobTradeCrew[] }>, today: string): NextDate | null {
  const booked = jobs.flatMap((job) => {
    if (!job.status || bucketOf(job.status) !== 'active') return []
    const started = job.status === 'in_progress'
    const rows = (factsByJob.get(job.id)?.crews ?? []).filter(isTradeActive)
    const dates = rows.length > 0
      ? rows.filter((c) => !isTradeComplete(c) && c.date).map((c) => ({ date: c.date as string, last: crewLastDay({ scheduled_date: c.date, install_days: c.days }) as string, crew: c.crew ?? null }))
      : job.scheduled_date ? [{ date: job.scheduled_date, last: job.scheduled_date, crew: job.crew ?? null }] : []
    return dates.map((d) => ({ ...d, started }))
  }).sort((a, b) => a.date.localeCompare(b.date))
  const pick = booked.find((d) => d.last >= today) ?? booked[booked.length - 1]
  return pick ? { date: pick.date, crew: pick.crew, ahead: pick.last >= today, passed: pick.last < today && !pick.started } : null
}

type MoneyJob = ProjectJobRow & Partial<BoardJobCollectionFields> & Pick<BoardJobCollectionFields, 'sale_amount'>

/** The contract price (`sale_amount`, as the Jobs board shows it), in cents. */
export function projectValueCents(jobs: readonly MoneyJob[]): number | null {
  const cents = jobs.reduce((sum, j) => sum + Math.round((Number(j.sale_amount) || 0) * 100), 0)
  return cents > 0 ? cents : null
}

/** Still owed by THE collection rule, one job at a time (never one job's overpayment against another). A cancelled job owes nothing. */
export function projectOwedCents(jobs: readonly MoneyJob[]): number | null {
  const answers = jobs.filter((j) => j.status !== CANCELLED_JOB_STATUS).map((j) => boardJobCollection(j)).filter((c) => !c.missingSaleAmount)
  return answers.length > 0 ? answers.reduce((sum, c) => sum + outstandingCents(c), 0) : null
}

/** Days in one status before an open project counts as stuck. */
export const STUCK_DAYS = 7

/** On hold, or 7+ recorded days in one status with no day ahead (a job waiting for its booked date is not stuck). */
export function isStuckProject(r: Pick<ProjectListRow, 'bucket' | 'status' | 'days' | 'next'>): boolean {
  if (r.bucket !== 'active') return false
  return r.status === 'on_hold' || (r.days !== null && r.days >= STUCK_DAYS && !r.next?.ahead)
}

/** THE rule for what a filter or tile lists, so a tile's number is always the rows under it. */
export function inProjectView(r: ProjectListRow, view: ProjectView): boolean {
  if (view === 'all') return true
  if (view === 'owed') return (r.owedCents ?? 0) > 0
  if (view === 'stuck') return isStuckProject(r)
  if (view === 'week') return r.bucket === 'active' && r.thisWeek
  return r.bucket === view
}
