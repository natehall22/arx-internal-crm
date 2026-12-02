import { boardColumnForStatus, boardColumnStatuses, type JobStatus } from '@/lib/job-status'

/**
 * The Work board's ONE stage rule. Every OPEN job (not collected, not cancelled) is in exactly one stage: the board's columns,
 * plus "On hold", plus "Other" for a status the board does not know (never silently dropped). The grouped list, the column
 * board and every filter read {@link jobStage} — nothing else decides where a job sits.
 */
export type StageKey = ReturnType<typeof boardColumnStatuses>[number] | 'on_hold' | 'other'

export function stageOf(status: string, materialsOn: boolean): StageKey {
  if (status === 'on_hold') return 'on_hold'
  return boardColumnForStatus(status, materialsOn) ?? 'other'
}

/**
 * A job's stage. A job with no materials step (`needs_materials === false`) never sits in Material Ordering, so a job already
 * marked `materials` waits in Sold there — the same answer on every screen.
 */
export function jobStage(job: { status: JobStatus | string; needs_materials?: boolean }, materialsOn: boolean): StageKey {
  return stageOf(job.status, materialsOn && job.needs_materials !== false)
}
