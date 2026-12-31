import type { SupabaseClient } from '@supabase/supabase-js'

import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { countUserDoors, countUserInspectionsSet, countUserSales, loadUserSaleSignedAts } from '@/lib/reporting/period-metrics'
import type { BadgeCounter, BadgeCounts } from '@/lib/sisu-badges'

/**
 * Badge counters (Sisu "doors this week" and "sales this month" milestone badges), in the COMPANY's zone. Same
 * definitions as every board (lib/reporting/period-metrics.ts). "Best of this period and the last full one" covers a rep
 * who hit the mark before the reset but opens the app after it. (Replaces lib/sisu-weekly-doors.ts and
 * lib/sisu-monthly-closed-sales.ts, which hard-coded one zone.)
 */
export async function countDoorsForBadgeAward(admin: SupabaseClient, orgId: string, userId: string, timeZone: string): Promise<number> {
  const [thisWeek, lastWeek] = await Promise.all([
    countUserDoors(admin, orgId, userId, getDateRangeForTimeFrame('week', timeZone)),
    countUserDoors(admin, orgId, userId, getDateRangeForTimeFrame('last_week', timeZone)),
  ])
  return Math.max(thisWeek, lastWeek)
}

export async function countSalesForBadgeAward(admin: SupabaseClient, orgId: string, userId: string, timeZone: string): Promise<number> {
  const [thisMonth, lastMonth] = await Promise.all([
    countUserSales(admin, orgId, userId, getDateRangeForTimeFrame('month', timeZone)),
    countUserSales(admin, orgId, userId, getDateRangeForTimeFrame('last_month', timeZone)),
  ])
  return Math.max(thisMonth, lastMonth)
}

/**
 * How far along someone is toward the badges still to get: the RUNNING week and month (a finished one can no longer reach
 * a mark), and all time for the firsts. Only the counters asked for are read.
 */
export async function loadBadgeProgressCounts(admin: SupabaseClient, orgId: string, userId: string, timeZone: string, wanted: ReadonlySet<BadgeCounter>): Promise<BadgeCounts> {
  const ever = () => ({ start: new Date(0), end: new Date(Date.now() + 24 * 60 * 60 * 1000) })
  const read: Record<BadgeCounter, () => Promise<number>> = {
    doorsWeek: () => countUserDoors(admin, orgId, userId, getDateRangeForTimeFrame('week', timeZone)),
    salesMonth: () => countUserSales(admin, orgId, userId, getDateRangeForTimeFrame('month', timeZone)),
    salesEver: async () => (await loadUserSaleSignedAts(admin, orgId, userId)).length,
    apptsEver: () => countUserInspectionsSet(admin, orgId, userId, ever()),
  }
  return Object.fromEntries(await Promise.all(Array.from(wanted).map(async (k) => [k, await read[k]()] as const))) as BadgeCounts
}
