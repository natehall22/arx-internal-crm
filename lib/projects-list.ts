/**
 * The /projects list rules (pure, client-safe): which status filter a project falls under, and which trades are on it.
 */
import { CANCELLED_JOB_STATUS, projectStatusLabelForJobStatus } from '@/lib/job-status'
import { tradesOnJob } from '@/lib/job-trades'
import { sortTradeSlugs, tradeLabel, type OrgTrade } from '@/lib/org-trades'

export const PROJECT_FILTERS = ['all', 'active', 'done', 'cancelled'] as const
export type ProjectFilter = (typeof PROJECT_FILTERS)[number]
export type ProjectBucket = Exclude<ProjectFilter, 'all'>

export function isProjectFilter(value: unknown): value is ProjectFilter {
  return (PROJECT_FILTERS as readonly unknown[]).includes(value)
}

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
  closer: string
  bucket: ProjectBucket
  status: string
  trades: TradeChip[]
}

function jobsOf(project: ProjectTradeSource): ProjectJobRow[] {
  const jobs = project.production_jobs
  return Array.isArray(jobs) ? jobs : jobs ? [jobs] : []
}

const DONE = new Set(['complete', 'completed', 'collected'])

function bucketOf(status: string): ProjectBucket {
  if (status === CANCELLED_JOB_STATUS) return 'cancelled'
  return DONE.has(status) ? 'done' : 'active'
}

/** The jobs decide (any open job = active, else any finished one = done, else cancelled); with no job, the project's own status. */
export function projectState(project: ProjectTradeSource & { status?: string | null }): { bucket: ProjectBucket; status: string } {
  const jobs = jobsOf(project).filter((j) => j.status)
  for (const bucket of ['active', 'done', 'cancelled'] as const) {
    const job = jobs.find((j) => bucketOf(j.status as string) === bucket)
    if (job) return { bucket, status: projectStatusLabelForJobStatus(job.status as string) }
  }
  const own = String(project.status || 'open')
  return { bucket: bucketOf(own), status: own.replace(/_/g, ' ') }
}

/** Every trade on the project's jobs (cancelled jobs count only when there is no other), as the company's own labels. */
export function projectTradeChips(
  project: ProjectTradeSource,
  crewsByJob: ReadonlyMap<string, readonly { trade: string; status: string }[]>,
  orgTrades: readonly OrgTrade[]
): TradeChip[] {
  const jobs = jobsOf(project)
  const live = jobs.filter((j) => j.status !== CANCELLED_JOB_STATUS)
  const counted = live.length > 0 ? live : jobs
  const scopeText = project.scope_of_work
  const slugs =
    counted.length > 0
      ? counted.flatMap((j) => tradesOnJob({ crews: crewsByJob.get(j.id), jobType: j.job_type, scopeText }, orgTrades))
      : tradesOnJob({ jobType: project.project_type, scopeText }, orgTrades)
  return sortTradeSlugs(slugs, orgTrades).map((slug) => ({ slug, label: tradeLabel(slug, orgTrades) }))
}
