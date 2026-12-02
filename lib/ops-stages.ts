import { boardColumnForStatus, boardColumnStatuses, type JobStatus } from '@/lib/job-status'

/**
 * The Work board's stage strip: every OPEN job (not collected, not cancelled) is in exactly one stage, so a job can never be
 * missing between steps. Stages are the board's columns, plus "On hold", plus "Other" for a status the board does not know
 * (never silently dropped).
 */
export type StageKey = ReturnType<typeof boardColumnStatuses>[number] | 'on_hold' | 'other'

export function stageOf(status: string, materialsOn: boolean): StageKey {
  if (status === 'on_hold') return 'on_hold'
  return boardColumnForStatus(status, materialsOn) ?? 'other'
}

export type StageTile = { key: StageKey; count: number; /** null = stuck is not known (catch-up off or failed to load): show no stuck line. */ stuck: number | null }

type StripJob = { status: JobStatus | string; catch_up?: { stuck: boolean } | null }

/** Counts per stage in board order (On hold and Other only when they hold a job), with "stuck" from the job catch-up. */
export function stageStrip(jobs: StripJob[], o: { materialsOn: boolean; catchUpOn: boolean; catchUpFailed?: boolean }): StageTile[] {
  const open = jobs.filter((j) => j.status !== 'collected' && j.status !== 'cancelled')
  const showStuck = o.catchUpOn && !o.catchUpFailed
  const keys: StageKey[] = [...boardColumnStatuses(o.materialsOn), 'on_hold', 'other']
  return keys
    .map((key) => {
      const inStage = open.filter((j) => stageOf(j.status, o.materialsOn) === key)
      return { key, count: inStage.length, stuck: showStuck ? inStage.filter((j) => j.catch_up?.stuck === true).length : null }
    })
    .filter((t) => (t.key !== 'on_hold' && t.key !== 'other') || t.count > 0)
}
