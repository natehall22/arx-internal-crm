import { NextRequest, NextResponse } from 'next/server'
import { orgFeatureChecker } from '@/lib/org-features-server'
import { getOrgEmailBlastSettings } from '@/lib/admin-email-blasts'
import { ensureCheckups } from '@/lib/checkups'
import { notifyDueReminders } from '@/lib/reminders'
import { ensureEquipmentServiceTasks } from '@/lib/equipment-db'
import { notifyPayWeekReady } from '@/lib/payroll-approve-link'
import { retryDueCommissionChanges } from '@/lib/payroll-commission-change'
import { ensureServiceVisits } from '@/lib/service-plans-db'
import { runCrewIncentives } from '@/lib/crew-incentives-db'
import { runAutopayRetries } from '@/lib/online-payments/autopay'
import { autoCloseForgotten } from '@/lib/time-tracking-db'
import { getBlastSendDate, runClaimedBlast, type BlastResult } from '@/lib/email-blast-ledger'
import { sendMorningUpdateEmail } from '@/lib/morning-update-email'
import { sendSetterFieldUpdateEmail } from '@/lib/setter-field-update-email'
import { isMorningUpdateDailyWindow, isMorningUpdateSendWindow } from '@/lib/morning-update-schedule'
import { createServiceClient } from '@/lib/supabase/service'
import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs, type CronOrg } from '@/lib/cron-orgs'
import { sendScheduledReports } from '@/lib/reporting/scheduled'

export const dynamic = 'force-dynamic'
// Runs every company's morning work, incl. the forgotten-clock check that re-syncs payroll hours (lease waits up to ~12 s).
export const maxDuration = 300

type SupabaseAdmin = ReturnType<typeof createServiceClient>

/**
 * The orgs fetch is the single call that takes the whole blast down when Postgres blips,
 * so it gets a few in-request attempts before we fall back to the next cron fire.
 * Only companies a background job may run for (lib/cron-orgs: active users, inside the deployment fence).
 */
async function fetchOrgsWithRetry(admin: SupabaseAdmin, attempts = 3): Promise<{ data: CronOrg[] | null; error: { message: string } | null }> {
  let lastError: { message: string } | null = null

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return { data: await loadCronOrgs(admin), error: null }
    } catch (error) {
      lastError = { message: error instanceof Error ? error.message : String(error) }
    }
    console.error(`[cron/morning-update] orgs fetch attempt ${attempt} failed:`, lastError.message)
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 750))
    }
  }

  return { data: null, error: lastError }
}

export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'morning-update')
  if (authFailure) return authFailure

  const now = new Date()
  const admin = createServiceClient()
  const { data: orgRows, error: orgError } = await fetchOrgsWithRetry(admin)

  if (orgError) {
    console.error('[cron/morning-update] Failed to fetch orgs:', orgError.message)
    return NextResponse.json({ error: orgError.message }, { status: 500 })
  }

  const results: Array<{ org_id: string; sent: number; skipped: boolean; reason?: string }> = []
  let hadError = false

  // Companies skipped only because their plan could not be read: this run ends as failed.
  const planUnread = new Set<string>()
  const canvassingOn = orgFeatureChecker('canvassing', planUnread)
  const servicePlansOn = orgFeatureChecker('servicePlans', planUnread)
  const payrollOn = orgFeatureChecker('payroll', planUnread)
  const onlinePaymentsOn = orgFeatureChecker('onlinePayments', planUnread)
  const remindersOn = orgFeatureChecker('reminders', planUnread)
  const equipmentOn = orgFeatureChecker('equipment', planUnread)
  for (const org of orgRows || []) {
    const orgId = org.id
    // Each company's morning is its own: 5:30am in `orgs.timezone`, and the once-a-day claim is keyed to
    // that company's calendar date (the manual resend uses the same date, see resend-today).
    // The daily jobs below run EVERY day (Sunday included); only the emails (scheduled reports, pay-week notice, the blasts)
    // keep the Mon-Sat window (`isMorningUpdateSendWindow`).
    if (!isMorningUpdateDailyWindow(now, org.timezone)) {
      results.push({ org_id: orgId, sent: 0, skipped: true, reason: 'outside_send_window' })
      continue
    }
    const emailDay = isMorningUpdateSendWindow(now, org.timezone)
    const sendDate = getBlastSendDate(now, org.timezone)
    // Saved reports on a schedule go out with the morning update; independent of the blast switches.
    if (emailDay) {
      await sendScheduledReports(admin, orgId).catch((error) => {
        hadError = true
        console.error(`[cron/morning-update] scheduled reports failed for org ${orgId}:`, error)
      })
    }
    // Customer checkups coming due are created here, every morning, whether or not any email goes out
    // (idempotent; the assignee is told once about new ones). Off unless the org turned checkups on.
    await ensureCheckups(admin, orgId).catch((error) => {
      console.error(`[cron/morning-update] checkups failed for org ${orgId}:`, error)
    })
    // Equipment service that has come due becomes ONE Task for its service person (idempotent per piece and due day), made BEFORE
    // the due bells below so it rings this morning. Needs Tasks on too; the Today "Needs you" count shows it either way.
    if ((await equipmentOn(orgId)) && (await remindersOn(orgId))) {
      await ensureEquipmentServiceTasks(admin, orgId, now).catch((error) => {
        console.error(`[cron/morning-update] equipment service tasks failed for org ${orgId}:`, error)
      })
      // Every open fleet problem has its Task (a report whose Task step failed gets one now).
      await import('@/lib/equipment-logs-db').then((m) => m.ensureProblemTasks(admin, orgId, now)).catch((error) => {
        console.error(`[cron/morning-update] fleet problem tasks failed for org ${orgId}:`, error)
      })
    }
    // Reminders due today (or missed) ring their assignee's bell once (companies using reminders; each claimed once, so a re-run is quiet).
    if (await remindersOn(orgId)) {
      await notifyDueReminders(admin, orgId, now).catch((error) => {
        console.error(`[cron/morning-update] reminders failed for org ${orgId}:`, error)
      })
    }
    // Service plan visits for the next weeks, the same way (idempotent; only companies using service plans).
    if (await servicePlansOn(orgId)) {
      await ensureServiceVisits(admin, orgId, { now, timeZone: org.timezone }).catch((error) => {
        console.error(`[cron/morning-update] service visits failed for org ${orgId}:`, error)
      })
    }
    // Commission changes that couldn't be written yet (an approval was running, the new pay week isn't on, or an
    // unexpected database error): retried every morning (lib/payroll-commission-change.ts; nothing waiting = one empty
    // read). Not behind the hourly billing switch: pay already owed must not stop because the switch was turned off.
    await retryDueCommissionChanges(admin, orgId).catch((error) => {
      console.error(`[cron/morning-update] commission change retry failed for org ${orgId}:`, error)
    })
    // A pay week that is ready (ended, nothing needs anyone) is offered to each owner as a one-tap Approve (new payroll path only;
    // nothing happens while PAYROLL_PAY_WEEK_ENABLED is off).
    if (emailDay && (await payrollOn(orgId))) {
      await notifyPayWeekReady(admin, orgId, now).catch((error) => {
        console.error(`[cron/morning-update] pay week ready notice failed for org ${orgId}:`, error)
      })
    }
    // Clocks left running overnight are stopped at the last tap and flagged before anyone's morning (time clock companies).
    // Not behind the time clock switch: people may have been clocked in when it was turned off (no clock running = one empty read).
    await autoCloseForgotten(admin, orgId, { now }).catch((error) => {
      console.error(`[cron/morning-update] time clock auto-close failed for org ${orgId}:`, error)
    })
    // Crew incentives (lawn_landscape companies that turned them on; any other company returns before reading a visit): bonus
    // lines proposed onto the open pay week, pending until an owner approves them. Idempotent. AFTER the forgotten-clock close
    // above, so a visit whose clock was left running is closed first (a visit with a clock still open is skipped).
    await runCrewIncentives(admin, orgId, { now }).catch((error) => {
      console.error(`[cron/morning-update] crew incentives failed for org ${orgId}:`, error)
    })
    // Automatic payments whose retry day has come are tried again (online payments companies; each retry claimed once).
    if (await onlinePaymentsOn(orgId)) {
      await runAutopayRetries(admin, orgId, now).catch((error) => {
        console.error(`[cron/morning-update] autopay retries failed for org ${orgId}:`, error)
      })
    }
    if (!emailDay) {
      results.push({ org_id: orgId, sent: 0, skipped: true, reason: 'no_email_on_sunday' })
      continue
    }
    const settings = getOrgEmailBlastSettings(org.settings)
    if (!settings.morning_update?.enabled && !settings.setter_field_update?.enabled) {
      results.push({ org_id: orgId, sent: 0, skipped: true, reason: 'disabled' })
      continue
    }

    // Settled independently: a failure in one blast must not block or re-send the other.
    const sends = await Promise.all([
      settings.morning_update?.enabled
        ? runClaimedBlast(admin, {
            orgId,
            blastType: 'morning_update',
            sendDate,
            send: () => sendMorningUpdateEmail(admin, { orgId }),
          })
        : Promise.resolve<BlastResult>({ sent: 0, skipped: true, reason: 'morning_update_disabled' }),
      // The setter field update is canvass knock data: not sent when door knocking is switched off.
      settings.setter_field_update?.enabled && (await canvassingOn(orgId))
        ? runClaimedBlast(admin, {
            orgId,
            blastType: 'setter_field_update',
            sendDate,
            send: () => sendSetterFieldUpdateEmail(admin, { orgId }),
          })
        : Promise.resolve<BlastResult>({ sent: 0, skipped: true, reason: 'setter_field_update_disabled' }),
    ].map((promise) =>
      promise.catch((error): BlastResult => {
        hadError = true
        console.error(`[cron/morning-update] Error for org ${orgId}:`, error)
        return {
          sent: 0,
          skipped: true,
          reason: error instanceof Error ? error.message : 'send_failed',
        }
      })
    ))

    results.push({
      org_id: orgId,
      sent: sends.reduce((sum, result) => sum + result.sent, 0),
      skipped: sends.every((result) => result.skipped),
      reason: sends.map((result) => result.reason).filter(Boolean).join(',') || undefined,
    })
  }

  const sentTotal = results.reduce((sum, row) => sum + row.sent, 0)
  return NextResponse.json(
    { orgs: results.length, sentTotal, results, ...(planUnread.size ? { planUnread: Array.from(planUnread) } : {}) },
    // Surface failures as a failed cron run in Vercel rather than a silent 200.
    { status: hadError || planUnread.size ? 500 : 200 }
  )
}
