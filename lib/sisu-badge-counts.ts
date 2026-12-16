import type { SupabaseClient } from '@supabase/supabase-js'

import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { countUserDoors, countUserSales } from '@/lib/reporting/period-metrics'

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
