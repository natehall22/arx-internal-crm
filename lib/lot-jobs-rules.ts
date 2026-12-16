/** Limits of the lot-job maker (lib/lot-jobs-make.ts), shared with the board's Make jobs sheet. Pure and client-safe. */

/** At most this many lots per call (each lot is a project, a job and a crew per work type). */
export const MAKE_LOT_JOBS_MAX = 50
/** The board sheet sends this many lots per request. */
export const MAKE_LOT_JOBS_BATCH = 25
