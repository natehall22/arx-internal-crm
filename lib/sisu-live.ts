/**
 * The contest page's one live line: the newest real gain among the people in the contest, from the very rows and credit
 * rules the board counts (nothing is read for it). A first name, what they did and when: never a customer, address,
 * dollars or a loss. Sits are left out: `rpt_sits.sat_at` moves when an outcome is saved again, so an old sit would
 * read as new.
 */
import type { PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { creditedRows } from '@/lib/reporting/period-metrics'
import type { RankMetric } from '@/lib/reporting/rankings'

export type LiveGain = { id: string; name: string; did: string; at: string }

const DID: Partial<Record<RankMetric, string>> = {
  doors: 'knocked a door',
  contacts: 'made a contact',
  set: 'set an appointment',
  sales: 'sold a job',
}
const DAY_MS = 86_400_000

export function latestGain(
  rows: PeriodMetricRows,
  /** The people the board ranked, with the lane it counted them in. */
  ranked: ReadonlyArray<{ user_id: string; lane: string }>,
  metric: RankMetric,
  contactDispositionIdSet: Set<string>,
  names: Map<string, string>,
  now: Date
): LiveGain | null {
  const did = DID[metric]
  if (!did) return null
  let best: { id: string; at: number; closer: boolean } | null = null
  for (const r of ranked) {
    const mine = creditedRows(rows, new Set([r.user_id]), { setterLane: r.lane === 'setters', contactDispositionIdSet })
    const list = metric === 'doors' ? mine.doors : metric === 'contacts' ? mine.contacts : metric === 'set' ? mine.set : mine.sales
    for (const item of list) {
      const at = Date.parse(item.at)
      if (!(at <= now.getTime() && at > now.getTime() - DAY_MS)) continue
      // One sale credits two people: the closer is the one who "sold" it.
      const closer = 'closer_user_id' in item && item.closer_user_id === r.user_id
      if (!best || at > best.at || (at === best.at && closer && !best.closer)) best = { id: r.user_id, at, closer }
    }
  }
  const name = best ? names.get(best.id)?.trim().split(/\s+/)[0] : null
  return best && name ? { id: best.id, name, did, at: new Date(best.at).toISOString() } : null
}
