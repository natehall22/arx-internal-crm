/**
 * Which pay line a "Something's wrong?" question belongs to. A question stores the job, the week and the label the rep tapped (no kind
 * column, so the kind rides in the label as its "Kind · " prefix, exactly as the row prints it). A line with a job matches on job + week + kind, so a
 * renamed customer or street never detaches it and a job's commission and its fix stay separate lines; with no job it falls back to the label. Pure.
 */
export const DISPUTE_KINDS = ['Adjustment', 'Hourly', 'Units', 'Bonus', 'Minimum'] as const

/** What is stored as the question's label: the row's own text ("Adjustment · 26-0141 · Jane Smith · 12 Elm St"; commission has no prefix). */
export const disputeLabelFor = (lineKind: string, title: string): string => (lineKind && lineKind !== 'Commission' ? `${lineKind} · ${title}` : title)

export function disputeKindOf(label: string): string {
  const k = DISPUTE_KINDS.find((x) => label.startsWith(`${x} · `))
  return k ?? 'Commission'
}

export type DisputeKey = { label: string; jobId?: string | null; periodId?: string | null }

/** True when a stored question and a line (as `disputeLabelFor` names it) are the same line. */
export function sameDisputeLine(stored: DisputeKey, line: DisputeKey): boolean {
  if (stored.jobId && line.jobId) return stored.jobId === line.jobId && (stored.periodId ?? null) === (line.periodId ?? null) && disputeKindOf(stored.label) === disputeKindOf(line.label)
  return stored.label === line.label
}
