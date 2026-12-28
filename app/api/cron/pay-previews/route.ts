import { NextRequest, NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { orgFeatureChecker } from '@/lib/org-features-server'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { runAutoPayPreviews } from '@/lib/payroll-pay-preview-email'
import { readPayPreviewSchedule } from '@/lib/payroll-pay-preview'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Hourly: companies whose owner turned on "Send pay previews automatically on <weekday> <time>" (default off) get their previews at
 * that local day and hour, once per week (lib/payroll-pay-preview-email.ts → runAutoPayPreviews → the same sendPayPreviews as the
 * button). Its own cron, so it never shares another job's time budget. A company with the setting off costs nothing (read from the
 * settings already loaded). One company failing never stops the others; any failure answers 500 so the schedule shows it.
 */
export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'pay-previews')
  if (authFailure) return authFailure
  if (!isPayWeekEnabled()) return NextResponse.json({ skipped: 'pay week off' })
  const admin = createServiceClient()
  const now = new Date()
  let orgs
  try {
    orgs = await loadCronOrgs(admin)
  } catch (e) {
    console.error('[cron/pay-previews] orgs fetch failed', e)
    return NextResponse.json({ error: 'orgs fetch failed' }, { status: 500 })
  }
  const ran: Array<{ orgId: string; sent?: number; failed?: number }> = []
  const failed: string[] = []
  const planUnread = new Set<string>()
  const payrollOn = orgFeatureChecker('payroll', planUnread)
  for (const org of orgs.filter((o) => readPayPreviewSchedule(o.settings).auto)) {
    // Payroll not in the plan, or switched off: no pay emails.
    if (!(await payrollOn(org.id))) continue
    try {
      const r = await runAutoPayPreviews(admin, org, now)
      if (r.status === 'ran') ran.push({ orgId: org.id, sent: r.sent, failed: r.failed })
      if (r.status === 'owner_gone') console.error('[cron/pay-previews] the owner who turned it on can no longer send; nothing sent', { orgId: org.id })
    } catch (e) {
      failed.push(org.id)
      console.error('[cron/pay-previews] company failed', { orgId: org.id, e })
    }
  }
  failed.push(...Array.from(planUnread)) // could not tell whether they have payroll: not sent, and the run says so
  return NextResponse.json({ ran, failed }, { status: failed.length ? 500 : 200 })
}
