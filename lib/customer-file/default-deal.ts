/** The deal a customer's file opens on, and so whose owner the Customer File shows: the active one (won / in progress), else the newest. Rows come newest first. */
export function pickDefaultDealRow<T extends { status: string | null }>(newestFirst: readonly T[]): T | null {
  if (newestFirst.length === 0) return null
  return newestFirst.find((d) => d.status === 'won' || d.status === 'in_progress') ?? newestFirst[0]
}
