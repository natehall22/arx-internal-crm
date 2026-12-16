/** Limits of the lot-job maker (lib/lot-jobs-make.ts), shared with the board's Make jobs sheet. Pure and client-safe. */

/** At most this many lots per call (each lot is a project, a job and a crew per work type). */
export const MAKE_LOT_JOBS_MAX = 50
/** The board sheet sends this many lots per request. */
export const MAKE_LOT_JOBS_BATCH = 25

/** The unique index of migration 202612160010: one live job per lot. */
export const LOT_LIVE_JOB_INDEX = 'production_jobs_one_live_lot_job'
export const LOT_HAS_LIVE_JOB = 'This lot already has a live job. Cancel that one first.'

/** A write that would make a second live job on a lot (insert of a new one, or bringing a cancelled one back). */
export function isLotLiveJobClash(error: { code?: string; message?: string } | null | undefined): boolean {
  return error?.code === '23505' && (error.message ?? '').includes(LOT_LIVE_JOB_INDEX)
}
