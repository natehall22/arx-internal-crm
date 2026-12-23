import { jobHiddenFrom } from '@/lib/category-scope'
import { enqueueRecordEvent } from '@/lib/integrations'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveOpsAccess } from '@/lib/ops-access'
import { LOT_HAS_LIVE_JOB, isLotLiveJobClash } from '@/lib/lot-jobs-rules'
import { removeInstallFromCalendar } from '@/lib/install-calendar'
import { isJobCancellationReason, jobCancellationReasonLabel } from '@/lib/job-status'
import { jobStatusWord, recordJobChanges } from '@/lib/job-changes'
import { JOB_TRADE_COLUMNS, type JobTradeRow } from '@/lib/job-trades'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { voidOpenInvoicesForCancelledJob } from '@/lib/invoices'

const MAX_NOTES_LENGTH = 500

type CancelResult = {
  job_id: string
  job_number: string
  previous_status: string
  contracts_voided: number
  address_text: string
  scheduled_date: string | null
  install_days: number | null
  install_google_event_id: string | null
  install_calendar_id: string | null
}

type AuthContext = {
  authUser: { id: string }
  profile: { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }
}

async function authenticate(): Promise<AuthContext | null> {
  try {
    const ctx = await requireAuthApi()
    return { authUser: ctx.authUser, profile: ctx.profile as AuthContext['profile'] }
  } catch {
    return null
  }
}

/** Map a guard raised inside the cancel/uncancel SQL functions to an HTTP response. */
function rpcErrorResponse(error: { code?: string; message: string }, fallback: string) {
  if (error.code === 'P0002') {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  }
  // P0001 = a guard refused (already cancelled, installed, already in payroll,
  // missing reason). Its message is written for ops to read.
  if (error.code === 'P0001') {
    return NextResponse.json({ error: error.message }, { status: 409 })
  }
  console.error(`[jobs cancel] ${fallback}:`, error)
  return NextResponse.json({ error: fallback }, { status: 500 })
}

/**
 * POST /api/ops/jobs/[id]/cancel
 * body: { reason: JobCancellationReason, notes?: string }
 *
 * Cancels a sold job that will never be installed. Every database write —
 * job → cancelled (with the required reason), project → cancelled, sale
 * agreement → voided (which is what removes it from every sales count), plus a
 * job note — happens atomically in `cancel_production_job`, which also refuses
 * installed jobs and jobs whose commission has already gone to payroll. The
 * opportunity is left alone.
 *
 * A scheduled install's Google invite is then removed best-effort, the same way
 * `/api/ops/install-schedule/unassign` does it; a Google failure is returned as
 * a warning and never undoes the cancel.
 *
 * Admins and owners only (`canCancelJob`, owner decision 2026-12-02): ops with
 * `jobs:edit` can no longer cancel a sold job.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const ctx = await authenticate()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { authUser, profile } = ctx
  if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })

  const adminClient = createServiceClient()
  const { canCancelJob } = await resolveOpsAccess(adminClient, authUser.id, profile)
  if (!canCancelJob) {
    return NextResponse.json({ error: 'Only an admin or owner can cancel a sold job' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { reason, notes: rawNotes, void_invoices: voidInvoicesAsked } = (body ?? {}) as { reason?: unknown; notes?: unknown; void_invoices?: unknown }
  if (!isJobCancellationReason(reason)) {
    return NextResponse.json({ error: 'Pick a cancellation reason' }, { status: 400 })
  }
  const notes = typeof rawNotes === 'string' ? rawNotes.trim() : ''
  if (reason === 'other' && !notes) {
    return NextResponse.json({ error: 'Describe the reason when it is "Other"' }, { status: 400 })
  }
  if (notes.length > MAX_NOTES_LENGTH) {
    return NextResponse.json(
      { error: `Keep the notes under ${MAX_NOTES_LENGTH} characters` },
      { status: 400 }
    )
  }

  const { data, error } = await adminClient.rpc('cancel_production_job', {
    p_org_id: profile.org_id,
    p_job_id: params.id,
    p_user_id: profile.id,
    p_reason: reason,
    p_notes: notes || null,
  })
  if (error) return rpcErrorResponse(error, 'Failed to cancel job')

  const result = data as CancelResult

  await recordJobChanges(
    adminClient,
    profile.org_id,
    result.job_id,
    profile.id,
    'cancel',
    [{ field: 'status', label: 'Status', old: jobStatusWord(result.previous_status), new: jobStatusWord('cancelled') }],
    `${jobCancellationReasonLabel(reason)}${notes ? ` — ${notes}` : ''}`
  )

  // QuickBooks: a cancelled sale's invoice is voided there (void keeps the record; never deleted). Never blocks the cancel.
  await enqueueRecordEvent(adminClient, profile.org_id, { eventType: 'invoice.voided', table: 'production_jobs', id: result.job_id, version: Date.now() })

  // Take every booked crew off the schedule, exactly as unassign does for one:
  // clear its date/length/sub, kill its crew photo link, and remove its Google
  // invite (best-effort — a Google failure never undoes the cancel). Trades go
  // back to 'pending', not 'cancelled', so an undo leaves them ready to rebook.
  const { data: bookedTrades } = await adminClient
    .from('work_orders')
    .select(JOB_TRADE_COLUMNS)
    .eq('org_id', profile.org_id)
    .eq('job_id', result.job_id)
    .eq('work_order_type', 'install')
    .not('status', 'in', '(completed,cancelled)')

  const calendarWarnings: string[] = []
  for (const trade of (bookedTrades ?? []) as unknown as JobTradeRow[]) {
    if (!trade.scheduled_date && !trade.assigned_sub_id && !trade.install_google_event_id && !trade.crew_link_token) {
      continue
    }
    const { error: tradeError } = await adminClient
      .from('work_orders')
      .update({
        scheduled_date: null,
        install_days: null,
        assigned_sub_id: null,
        crew_link_token: null,
        status: 'pending',
      })
      .eq('id', trade.id)
      .eq('org_id', profile.org_id)
    if (tradeError) {
      console.error('[jobs cancel] clearing trade failed:', tradeError)
      calendarWarnings.push(`Could not clear the ${trade.trade} crew`)
      continue
    }
    // `trade` was read before the update, so it still carries the event ids to remove.
    const removal = await removeInstallFromCalendar(adminClient, { trade, schedulingUserId: authUser.id })
    if (removal.warning) calendarWarnings.push(removal.warning)
  }

  // "Also void its unpaid invoices" (the cancel sheet asks): through the one void path, and only for someone who may bill
  // the job. Never undoes the cancel; what could not be voided is listed back.
  let invoices: { voided: string[]; kept: string[] } | null = null
  if (voidInvoicesAsked === true) {
    if (!(await callerCanAccessJobBilling(adminClient, profile))) {
      invoices = { voided: [], kept: [] }
    } else {
      try {
        invoices = await voidOpenInvoicesForCancelledJob(adminClient, profile.org_id, result.job_id, profile.id, `Job cancelled: ${jobCancellationReasonLabel(reason)}`)
      } catch (e) {
        console.error('[jobs cancel] voiding invoices failed:', e)
        invoices = null
      }
    }
  }

  return NextResponse.json({
    jobId: result.job_id,
    contractsVoided: result.contracts_voided,
    calendarWarning: calendarWarnings.length > 0 ? calendarWarnings.join(' · ') : null,
    invoicesVoided: invoices?.voided ?? [],
    invoicesKept: invoices?.kept ?? [],
    invoiceVoidFailed: voidInvoicesAsked === true && invoices === null,
  })
}

/**
 * DELETE /api/ops/jobs/[id]/cancel — undo a cancel made by mistake.
 *
 * Admin/owner only — the same gate as cancelling (`canCancelJob`). `uncancel_production_job` returns the job to
 * `sold` and restores the agreement(s) that cancel voided. The install schedule
 * cleared by the cancel is not restored; ops reschedules it.
 */
export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const ctx = await authenticate()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { authUser, profile } = ctx
  if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })

  const adminClient = createServiceClient()
  const { canCancelJob } = await resolveOpsAccess(adminClient, authUser.id, profile)
  if (!canCancelJob) {
    return NextResponse.json({ error: 'Only an admin or owner can undo a cancellation' }, { status: 403 })
  }

  const { data, error } = await adminClient.rpc('uncancel_production_job', {
    p_org_id: profile.org_id,
    p_job_id: params.id,
    p_user_id: profile.id,
  })
  if (error) {
    // Migration 202612160010: one live job per lot (unique index). Bringing this one back while a newer job is live on the lot is refused.
    if (isLotLiveJobClash(error)) {
      return NextResponse.json({ error: LOT_HAS_LIVE_JOB }, { status: 409 })
    }
    return rpcErrorResponse(error, 'Failed to undo cancellation')
  }

  const result = data as { job_id: string; contracts_restored: number }
  // The function returns the job to sold (see above), so that is what the history says.
  await recordJobChanges(adminClient, profile.org_id, result.job_id, profile.id, 'uncancel', [{ field: 'status', label: 'Status', old: jobStatusWord('cancelled'), new: jobStatusWord('sold') }], 'Cancellation undone')
  // QuickBooks: the voided invoice cannot be un-voided there, so the restored sale is sent again as a new invoice (never blocks the undo).
  await enqueueRecordEvent(adminClient, profile.org_id, { eventType: 'invoice.upserted', table: 'production_jobs', id: result.job_id, version: Date.now() })
  return NextResponse.json({ jobId: result.job_id, contractsRestored: result.contracts_restored })
}
