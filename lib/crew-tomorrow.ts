/**
 * The crew page's one-line "Tomorrow" peek (pure): how many stops the crew has tomorrow and which comes first, from the same
 * readers the page already uses for today (visits in route order, then project stops in stop order). No money, no notes:
 * only what the crew already sees for each stop on its own page (a lot label, else the address).
 */
export type TomorrowStop = { where: string | null; order: number | null }

export function tomorrowLine(visits: readonly TomorrowStop[], projects: readonly TomorrowStop[]): string | null {
  const stops = [...visits, ...projects]
  if (stops.length === 0) return null
  const first = [...visits].sort((a, b) => (a.order ?? 10_000) - (b.order ?? 10_000))[0] ?? [...projects].sort((a, b) => (a.order ?? 10_000) - (b.order ?? 10_000))[0]
  const n = `${stops.length} stop${stops.length === 1 ? '' : 's'}`
  return first?.where ? `Tomorrow: ${n}, first ${first.where}` : `Tomorrow: ${n}`
}
