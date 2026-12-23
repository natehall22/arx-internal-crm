/** Today's date (YYYY-MM-DD) on the company's own clock (`orgs.timezone`), for the daily log and selection due dates. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { ymdInZone } from '@/lib/timezone'

export async function orgTodayYmd(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<string> {
  return ymdInZone(now, await loadOrgTimeZone(admin, orgId))
}
