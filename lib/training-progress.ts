/**
 * New-rep training progress (the 2-week training site): the stored shape, its strict validator and the summary Sisu shows.
 * Pure and client-safe. The one writer is `saveOwnTrainingProgress` (lib/training-progress-db.ts) behind
 * PUT /api/me/training-progress. No money and no bonuses here.
 */

export const TRAINING_DAY_COUNT = 10
/** Largest PUT body accepted, in bytes. A full state is well under 1 KB. */
export const TRAINING_PROGRESS_MAX_BYTES = 8 * 1024
const MAX_CHECKS_PER_DAY = 10

export type TrainingProgress = {
  /** Completed day numbers 1..10, ascending, unique. */
  days: number[]
  /** Per day ("1".."10"), the checklist ticks in order. */
  checks: Record<string, boolean[]>
  /** Per day ("1".."10"), true when that day's quiz was passed. */
  quiz: Record<string, true>
}

export function emptyTrainingProgress(): TrainingProgress {
  return { days: [], checks: {}, quiz: {} }
}

const DAY_KEY_RE = /^(10|[1-9])$/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
}

export type TrainingProgressValidation =
  | { ok: true; value: TrainingProgress; baseUpdatedAt: string | null }
  | { ok: false; error: string }


/**
 * THE one timestamp format of this API: `YYYY-MM-DDTHH:mm:ss.sssZ` (UTC, milliseconds). Every updatedAt the API returns goes
 * through this, and every baseUpdatedAt is parsed through it before the compare. Stored values have millisecond precision
 * (the writer sets them; the column default truncates to ms), so a value the API sent back always matches its own row.
 * Null when unparseable.
 */
export function toApiTimestamp(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40) return null
  const t = Date.parse(v)
  // Years 2000–9999 only: anything else is not a stamp this API ever issued, and near JS's max date base + 1 ms would throw.
  if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t >= Date.UTC(10000, 0, 1)) return null
  return new Date(t).toISOString()
}

/**
 * Strict check of a PUT body: `days`, `checks`, `quiz` and `baseUpdatedAt` (the `updatedAt` the sender last saw, or null
 * when it has never seen a saved row) are required and checked strictly. Any other key (an echoed `updatedAt` / `userId`,
 * a field added later) is ignored, never stored and never used to pick a row (contract addendum 2026-12-12). days = unique integers 1..10; checks = keys "1".."10" → arrays of at most 10 booleans; quiz = keys
 * "1".."10" → true only.
 */
export function validateTrainingProgress(body: unknown): TrainingProgressValidation {
  if (!isPlainObject(body)) return { ok: false, error: 'Body must be an object with days, checks, quiz and baseUpdatedAt' }
  const { days, checks, quiz } = body

  if (!('baseUpdatedAt' in body)) return { ok: false, error: 'baseUpdatedAt is required (null when nothing was saved yet)' }
  let baseUpdatedAt: string | null = null
  if (body.baseUpdatedAt !== null) {
    baseUpdatedAt = toApiTimestamp(body.baseUpdatedAt)
    if (!baseUpdatedAt) return { ok: false, error: 'baseUpdatedAt must be an ISO time or null' }
  }

  if (!Array.isArray(days)) return { ok: false, error: 'days must be an array' }
  const seen = new Set<number>()
  for (const d of days) {
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > TRAINING_DAY_COUNT) {
      return { ok: false, error: 'days must hold whole numbers 1 to 10' }
    }
    if (seen.has(d)) return { ok: false, error: 'days must not repeat' }
    seen.add(d)
  }

  if (!isPlainObject(checks)) return { ok: false, error: 'checks must be an object' }
  const cleanChecks: Record<string, boolean[]> = {}
  for (const [k, v] of Object.entries(checks)) {
    if (!DAY_KEY_RE.test(k)) return { ok: false, error: 'checks keys must be "1" to "10"' }
    if (!Array.isArray(v) || v.length > MAX_CHECKS_PER_DAY || !v.every((b) => typeof b === 'boolean')) {
      return { ok: false, error: 'checks values must be lists of at most 10 true/false values' }
    }
    cleanChecks[k] = [...(v as boolean[])]
  }

  if (!isPlainObject(quiz)) return { ok: false, error: 'quiz must be an object' }
  const cleanQuiz: Record<string, true> = {}
  for (const [k, v] of Object.entries(quiz)) {
    if (!DAY_KEY_RE.test(k)) return { ok: false, error: 'quiz keys must be "1" to "10"' }
    if (v !== true) return { ok: false, error: 'quiz values must be true' }
    cleanQuiz[k] = true
  }

  return { ok: true, value: { days: Array.from(seen).sort((a, b) => a - b), checks: cleanChecks, quiz: cleanQuiz }, baseUpdatedAt }
}

/**
 * Reads a stored row back into the API shape, dropping anything that does not fit (the table's CHECKs are looser than the
 * validator, and a hand-edited row must never break a reader).
 */
export function progressFromRow(row: { days?: unknown; checks?: unknown; quiz?: unknown } | null | undefined): TrainingProgress {
  if (!row) return emptyTrainingProgress()
  const days = Array.isArray(row.days)
    ? Array.from(new Set(row.days.filter((d): d is number => Number.isInteger(d) && d >= 1 && d <= TRAINING_DAY_COUNT))).sort((a, b) => a - b)
    : []
  const checks: Record<string, boolean[]> = {}
  if (isPlainObject(row.checks)) {
    for (const [k, v] of Object.entries(row.checks)) {
      if (DAY_KEY_RE.test(k) && Array.isArray(v)) checks[k] = v.slice(0, MAX_CHECKS_PER_DAY).map((b) => b === true)
    }
  }
  const quiz: Record<string, true> = {}
  if (isPlainObject(row.quiz)) {
    for (const [k, v] of Object.entries(row.quiz)) if (DAY_KEY_RE.test(k) && v === true) quiz[k] = true
  }
  return { days, checks, quiz }
}

export type TrainingSummary = {
  /** Lowest day not done yet (1..10), or null when all 10 are done. */
  currentDay: number | null
  quizzesPassed: number
  allDaysDone: boolean
}

export function summarizeTrainingProgress(p: TrainingProgress): TrainingSummary {
  const done = new Set(p.days)
  let currentDay: number | null = null
  for (let d = 1; d <= TRAINING_DAY_COUNT; d++) {
    if (!done.has(d)) {
      currentDay = d
      break
    }
  }
  return { currentDay, quizzesPassed: Object.keys(p.quiz).length, allDaysDone: currentDay === null }
}

/** Graduated = all 10 days done AND at least one sale (the same sale definition as /api/me/training-stats). */
export function isTrainingGraduated(summary: TrainingSummary, saleCount: number): boolean {
  return summary.allDaysDone && saleCount > 0
}
