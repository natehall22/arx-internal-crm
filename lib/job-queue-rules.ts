/**
 * The two job rules Today's "Needs doing" queues (lib/today.ts) and the Work list's groups both read, so the two can never
 * disagree: a job to schedule is sold / materials with NO install date; a job waiting on payment is `complete` and not paid in
 * full (lib/job-collection.ts). Pure and client-safe.
 */
export const JOBS_TO_SCHEDULE_STATUSES = ['sold', 'materials'] as const
export const AWAITING_PAYMENT_STATUS = 'complete'

export function isJobToSchedule(job: { status: string; scheduled_date?: string | null }): boolean {
  return (JOBS_TO_SCHEDULE_STATUSES as readonly string[]).includes(job.status) && !job.scheduled_date
}
