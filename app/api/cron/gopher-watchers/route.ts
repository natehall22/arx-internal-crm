import { NextRequest, NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { gopherDue, markLooked, runGopherForOrg, type GopherRun } from '@/lib/gopher/suggestions'
import { createServiceClient } from '@/lib/supabase/service'
import { hourInZone } from '@/lib/timezone'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Company-local hours suggestions may go out. A company is looked at once a day; the later hours only finish what an earlier run missed. */
const FIRST_HOUR = 10
const LAST_HOUR = 13
/** Start no new company after this long, so the run ends by itself before maxDuration. */
const BUDGET_MS = 200_000

/**
 * Hourly; each company once a day, from 10 am its own time. Only companies with the paid add-on cost more than the switch read
 * (lib/gopher/suggestions.ts). One company failing never stops the others; it, and any the run had no time for, go again next hour.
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
  let leftForNextHour = 0
  const stopAt = Date.now() + BUDGET_MS
  for (const org of orgs) {
    const hour = hourInZone(now, org.timezone)
    if (hour < FIRST_HOUR || hour > LAST_HOUR || !gopherDue(org, now)) continue
    if (Date.now() >= stopAt) {
      leftForNextHour += 1
      continue
    }
    try {
      const run = await runGopherForOrg(admin, org.id, now)
      if (run.skipped === 'off') continue
      await markLooked(admin, org, now)
      results.push(run)
    } catch (e) {
      failed = true
      console.error('[cron/gopher-watchers] company failed', { orgId: org.id, e })
    }
  }
  return NextResponse.json({ results, leftForNextHour }, { status: failed ? 500 : 200 })
}
