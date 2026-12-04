import { NextRequest, NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { orderCompaniesForSweep, runRecurringCommissionSweep, SWEEP_BUDGET_MS } from '@/lib/payroll-recurring-commission'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Daily: brings every company's recent plan invoices in line with their paid state (a payment that cleared late, a refund, a week that was
 * approved when the money came, a plan that has now started) and stores what is still waiting for Pay this week to read. Its own cron so it
 * can never eat the morning email's time budget. A company with no recurring-commission rule costs two empty reads.
 *
 * Time budget (SWEEP_BUDGET_MS of the 300 s limit): companies run longest-since-last-run first; a company that runs out of time stores its
 * cursor and resumes there next run; companies not reached keep their old run time and go first next time. One company failing never stops
 * the others, and any failure answers 500 so the schedule shows it.
 */
export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'recurring-commission')
  if (authFailure) return authFailure

  const admin = createServiceClient()
  const startedAt = Date.now()
  const deadlineMs = startedAt + SWEEP_BUDGET_MS
  const now = new Date(startedAt)
  let orgs
  try {
    orgs = await loadCronOrgs(admin)
  } catch (e) {
    console.error('[cron/recurring-commission] orgs fetch failed', e)
    return NextResponse.json({ error: 'orgs fetch failed' }, { status: 500 })
  }
  const order = await orderCompaniesForSweep(admin, orgs.map((o) => o.id))
  let written = 0
  const failed: string[] = []
  const stopped: string[] = []
  const notReached: string[] = []
  for (const orgId of order) {
    if (Date.now() >= deadlineMs) {
      notReached.push(orgId)
      continue
    }
    try {
      const r = await runRecurringCommissionSweep(admin, orgId, now, { deadlineMs })
      written += r.written
      if (r.failed) {
        failed.push(orgId)
        console.error('[cron/recurring-commission] company had failures', { orgId, failed: r.failed, error: r.error })
      }
      if (r.stoppedEarly) stopped.push(orgId)
    } catch (e) {
      failed.push(orgId)
      console.error('[cron/recurring-commission] company failed', { orgId, e })
    }
  }
  return NextResponse.json({ orgs: order.length, written, failed, stopped, notReached }, { status: failed.length ? 500 : 200 })
}
