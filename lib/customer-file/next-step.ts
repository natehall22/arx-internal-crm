/**
 * Where the Sales tab's "schedule the work" button goes: THIS deal's job page when the deal has a job the person may
 * open (same people who see the Job tab), else the whole board. Client-safe.
 */
export function workStepLink(opts: { jobId: string | null; canOpenJob: boolean; boardWord: string }): { href: string; label: string } {
  if (opts.jobId && opts.canOpenJob) return { href: `/ops/jobs/${opts.jobId}`, label: 'Open this job' }
  return { href: '/ops', label: `Go to ${opts.boardWord}` }
}
