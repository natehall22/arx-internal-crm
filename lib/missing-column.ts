/**
 * True when a Postgres/PostgREST error says a specific column does not exist yet (migration not applied):
 * 42703 (undefined_column) or PGRST204 (column not in the schema cache), and the message names the column.
 * Lets a writer retry without a new column so a deploy-order slip cannot stop a live flow.
 */
export function isMissingColumnError(
  error: { code?: string | null; message?: string | null } | null | undefined,
  column: string
): boolean {
  if (!error) return false
  const code = error.code ?? ''
  if (code !== '42703' && code !== 'PGRST204') return false
  return (error.message ?? '').includes(column)
}

/**
 * Write a row, and if the database says one of `optional` columns does not exist yet (its migration is not applied), drop
 * that key and write again. Columns not in `optional` are never dropped. `onSkip` names each dropped column (for a warning).
 */
export async function writeWithoutMissingColumns<T extends { error: { code?: string | null; message?: string | null } | null }>(
  row: Record<string, unknown>,
  optional: readonly string[],
  write: (row: Record<string, unknown>) => PromiseLike<T>,
  onSkip?: (column: string) => void
): Promise<T> {
  let current = row
  for (;;) {
    const result = await write(current)
    const missing = optional.find((c) => c in current && isMissingColumnError(result.error, c))
    if (!missing) return result
    onSkip?.(missing)
    const { [missing]: _skipped, ...rest } = current
    current = rest
  }
}
