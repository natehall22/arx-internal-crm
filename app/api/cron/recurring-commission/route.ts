import { NextRequest, NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { runRecurringCommissionSweep } from '@/lib/payroll-recurring-commission'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Daily: brings every company's recent plan invoices in line with their paid state (a payment that cleared late, a refund, a week that was
 * approved when the money came, a plan that has now started) and stores what is still waiting for Pay this week to read. Its own cron so it
 * can never eat the morning email's time budget. A company with no recurring-commission rule costs two empty reads. One company failing
 * never stops the others.
 */
export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'recurring-commission')
  if (authFailure) return authFailure

  const admin = createServiceClient()
  const now = new Date()
  let orgs
  try {
    orgs = await loadCronOrgs(admin)
  } catch (e) {
    console.error('[cron/recurring-commission] orgs fetch failed', e)
    return NextResponse.json({ error: 'orgs fetch failed' }, { status: 500 })
  }
  let written = 0
  let failed = false
  for (const org of orgs) {
    try {
      written += (await runRecurringCommissionSweep(admin, org.id, now)).written
    } catch (e) {
      failed = true
      console.error('[cron/recurring-commission] company failed', { orgId: org.id, e })
    }
  }
  return NextResponse.json({ orgs: orgs.length, written }, { status: failed ? 500 : 200 })
}
