import { NextRequest, NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { runGopherForOrg, type GopherRun } from '@/lib/gopher/suggestions'
import { createServiceClient } from '@/lib/supabase/service'
import { hourInZone } from '@/lib/timezone'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** The company-local hour suggestions go out: after the day has started, never at night. */
const LOCAL_HOUR = 10

/**
 * Hourly; each company is looked at once a day, at 10 am its own time. Only companies with the paid add-on cost more than the switch
 * read (lib/gopher/suggestions.ts). One company failing never stops the others.
 */
export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'gopher-watchers')
  if (authFailure) return authFailure

  const admin = createServiceClient()
  const now = new Date()
  let orgs
  try {
    orgs = await loadCronOrgs(admin)
  } catch (e) {
    console.error('[cron/gopher-watchers] orgs fetch failed', e)
    return NextResponse.json({ error: 'orgs fetch failed' }, { status: 500 })
  }
  const results: GopherRun[] = []
  let failed = false
  for (const org of orgs) {
    if (hourInZone(now, org.timezone) !== LOCAL_HOUR) continue
    try {
      const run = await runGopherForOrg(admin, org.id, now)
      if (run.skipped !== 'off') results.push(run)
    } catch (e) {
      failed = true
      console.error('[cron/gopher-watchers] company failed', { orgId: org.id, e })
    }
  }
  return NextResponse.json({ results }, { status: failed ? 500 : 200 })
}
