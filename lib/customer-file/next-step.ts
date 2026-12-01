/**
 * Where the Sales tab's "schedule the work" step goes: this deal's own Job tab in the Customer File when the deal has a
 * job and the person's tab list includes it (the one tab rule, lib/customer-file/access.ts), else the whole board.
 * A cancelled job has nothing to schedule. Client-safe.
 */
export type WorkStep =
  | { kind: 'job'; href: string; label: string }
  | { kind: 'board'; href: string; label: string }
  | { kind: 'cancelled' }

export function workStepLink(opts: { hasJobTab: boolean; jobStatus: string | null; base: string; boardWord: string }): WorkStep {
  if (opts.jobStatus === 'cancelled') return { kind: 'cancelled' }
  if (opts.hasJobTab) return { kind: 'job', href: `${opts.base}/job`, label: 'Open this job' }
  return { kind: 'board', href: '/ops', label: `Go to ${opts.boardWord}` }
}
