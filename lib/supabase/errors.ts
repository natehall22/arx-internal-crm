/**
 * A column isn't there yet (migration not applied): Postgres "undefined column" on a read (42703) or PostgREST
 * "column not in the schema cache" on a write (PGRST204) naming that column. Anything else is a real error.
 * Client-safe (no imports).
 */
export function isMissingColumn(error: { code?: string; message?: string } | null | undefined, column: string): boolean {
  if (!error) return false
  return (error.code === '42703' || error.code === 'PGRST204') && String(error.message ?? '').includes(column)
}

/**
 * The table isn't there yet (migration not applied): Postgres "undefined table" (42P01) or PostgREST "table not in the
 * schema cache" (PGRST205). Older local copies of this check exist (payroll-*, org-trades, job-run-sheet,
 * threads/schema-guard); move them here when touched.
 */
export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205')
}

/**
 * A database function that isn't there yet (migration not applied): PostgREST "function not in the schema cache" (PGRST202) or
 * Postgres "undefined function" (42883) AND the message names that exact function. Never the name alone: a permission error
 * (42501) mentioning the function is a real error, not "not applied" (a lock that falls back to unlocked on it is silent).
 */
export function isMissingFunctionNamed(error: { code?: string; message?: string } | null | undefined, fn: string): boolean {
  if (!error || (error.code !== 'PGRST202' && error.code !== '42883')) return false
  return new RegExp(`(^|[^A-Za-z0-9_])${fn.replace(/[^A-Za-z0-9_]/g, '')}([^A-Za-z0-9_]|$)`).test(String(error.message ?? ''))
}

/**
 * The database refused what was written (bad value, a rule, a missing row, no permission): sending the same again gets the same answer.
 * Everything else (lock or statement timeout, deadlock, lost connection, no code at all) may pass on the next try.
 */
export function isRefusedWrite(error: { code?: string } | null | undefined): boolean {
  return /^(22|23|42|44|P0|PGRST[1-9])/.test(error?.code ?? '')
}

/**
 * A database function refused a save because the row changed since it was read (somebody else saved first): read again, never resend.
 * PT409 since migration 202612290530; 40001 before it (PostgREST repeats 40001 by itself without end, so a function never raises it).
 */
export function isChangedMeanwhile(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PT409' || error?.code === '40001'
}
