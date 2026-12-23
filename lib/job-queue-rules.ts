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

/** Booked, its day has passed, and it never started (the owner's "Installs past their date" queue). */
export function isInstallPastDue(job: { status: string; scheduled_date?: string | null }, todayYmd: string): boolean {
  return job.status === 'scheduled' && !!job.scheduled_date && job.scheduled_date < todayYmd
}

/** On an open job whose materials nobody has marked ordered (the "Orders to send" queue, before the company's materials switch). */
export const ORDER_MATERIALS_STATUSES = ['sold', 'materials', 'scheduled', 'in_progress'] as const
export function isJobAwaitingMaterials(job: { status: string; materials_status?: string | null }): boolean {
  return (ORDER_MATERIALS_STATUSES as readonly string[]).includes(job.status) && job.materials_status === 'not_ordered'
}

/**
 * A finished job with nothing to collect — no sale amount and not billed by the hour (a builder's lot job, lib/lots-db.ts) — is
 * done, never "waiting on payment". Reads the ONE collection answer (lib/job-collection.ts); Today's awaiting-payment card and
 * the Work board's To collect group both use it.
 */
export function jobHasNothingToCollect(c: { missingSaleAmount: boolean; timeAndMaterials: boolean }): boolean {
  return c.missingSaleAmount && !c.timeAndMaterials
}
