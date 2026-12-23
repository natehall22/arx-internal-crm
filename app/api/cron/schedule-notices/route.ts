import { NextRequest, NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { flushScheduleCalendars } from '@/lib/schedule-calendar-batch'
import { flushSchedulePush, sendDailySchedule } from '@/lib/schedule-notices'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Every minute: the daily overview at each company's hour (first, so pushes held overnight fold into it), batched "your schedule
 * changed" app notices, and batched crew calendar updates.
 */
export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'schedule-notices')
  if (authFailure) return authFailure
  const admin = createServiceClient()
  let sent = 0
  let failed = 0
  for (const org of await loadCronOrgs(admin)) {
    for (const run of [sendDailySchedule, flushSchedulePush, flushScheduleCalendars]) {
      try {
        sent += (await run(admin, org.id)).sent
      } catch (e) {
        failed++
        console.error(`[cron/schedule-notices] failed for org ${org.id}:`, e)
      }
    }
  }
  return NextResponse.json({ sent, failed }, { status: failed ? 500 : 200 })
}
