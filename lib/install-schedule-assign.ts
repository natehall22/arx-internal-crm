/**
 * The ONE writer that puts a trade work order on a crew's day (assign / reassign / move). The assign route and the one-tap
 * "Not ready — roll" (lib/work-order-roll.ts) both come through here, so a roll keeps the job's derived schedule, the materials
 * roll-up and the Google / Outlook invite exactly as a manual reschedule does. When an already-scheduled order lands on a
 * different day, the move is logged and counted (lib/work-order-moves-db.ts).
 *
 * Returns the route's own response shape: `{ status, body }`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { recordHiddenFrom, workOrderInScope } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'

import { loadTradeWithJob, syncTradeCalendar } from '@/lib/job-trade-calendar'
import { recordJobChanges, tradeScheduleChanges } from '@/lib/job-changes'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { JOB_TRADE_COLUMNS, newCrewLinkToken, parseInstallDays, type JobTradeRow } from '@/lib/job-trades'
import { syncJobScheduleFromTrades } from '@/lib/job-trades-db'
import { markMaterialsOrdered } from '@/lib/job-status-events'
import { writeJobNote } from '@/lib/threads/job-notes'
import { refreshMaterialsOrderedFromSuppliers } from '@/lib/supplier-orders'
import { recordWorkOrderMoves } from '@/lib/work-order-moves-db'
import type { MoveKind, RollReason } from '@/lib/work-order-rolls'

export type AssignInput = {
  workOrderId: string
  subId: string
  /** YYYY-MM-DD; absent = keep the trade's day (a reassignment). */
  scheduledDate?: string | null
  installDays?: number | null
  scheduledTimeStart?: string | null
  /** For the move log when the day changes. */
  reason?: RollReason | null
  kind?: MoveKind
  /**
   * Compare-and-set for one-tap rolls: the write only lands while the order is still scheduled on this day. A second tap, or an
   * office move a moment earlier, then gets 409 "Already moved" instead of rolling twice.
   */
  expect?: { scheduledDate: string; /** Also the crew it must still be on (the Schedule's Undo). */ subId?: string }
}

export type AssignCtx = {
  orgId: string
  /** Whose Google / Outlook connection the invite falls back to (the org's nominated account is preferred). '' = none. */
  schedulingUserId: string
  /** Who moved it: a staff user, or a crew (phone link). */
  by?: { userId: string | null; subId: string | null }
}

export type AssignResult = { status: number; body: Record<string, unknown> }

/** A signed-in staff member scheduling or assigning a crew (the assign route, so the job page, the schedule board and the Developments board). */
export type StaffActor = { userId: string; profile: { id?: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: unknown } }

/**
 * THE staff door to assignInstallTrade, with its permission check inside: job editing (`canEditJobs`) and the work order inside the
 * person's work categories (404 otherwise, same answer as not found). The crew phone link and the nightly carry-over come in through
 * rollWorkOrder with their own checks (the crew's token / the cron), never through here.
 */
/** Where the staff member is scheduling from. The Developments board is narrower than the job page (owner decision 2026-12-16). */
export type AssignSource = 'job' | 'development_board'
export const BOARD_ASSIGN_REFUSED = 'Only owners, admins and operations can schedule crews from the Developments board.'

/**
 * The staff door's role check alone, so a route can answer 403 before it reads the body (assignInstallTradeAsStaff runs it again).
 * Everywhere: job editing. From the Developments board: also the lot-job gate (`canMakeLotJobs`: owners, admins, operations), the same
 * rule that makes lot jobs; the job page keeps job editing alone.
 */
export async function staffAssignRefusal(adminClient: SupabaseClient, actor: StaffActor, source: AssignSource = 'job'): Promise<AssignResult | null> {
  const { canEditJobs, canMakeLotJobs } = await resolveOpsAccess(adminClient, actor.userId, actor.profile)
  if (!canEditJobs) return { status: 403, body: { error: 'Forbidden' } }
  if (source === 'development_board' && !canMakeLotJobs) return { status: 403, body: { error: BOARD_ASSIGN_REFUSED } }
  return null
}

export async function assignInstallTradeAsStaff(adminClient: SupabaseClient, actor: StaffActor, input: AssignInput, source: AssignSource = 'job'): Promise<AssignResult> {
  const refused = await staffAssignRefusal(adminClient, actor, source)
  if (refused) return refused
  if (await recordHiddenFrom(adminClient, actor.profile as never, input.workOrderId, workOrderInScope)) return { status: 404, body: { error: 'Trade not found' } }
  return assignInstallTrade(adminClient, { orgId: actor.profile.org_id, schedulingUserId: actor.userId, by: { userId: actor.userId, subId: null } }, input)
}

export async function assignInstallTrade(adminClient: SupabaseClient, ctx: AssignCtx, input: AssignInput): Promise<AssignResult> {
  const { orgId } = ctx
  const { workOrderId, subId } = input
  const hasDate = input.scheduledDate !== undefined && input.scheduledDate !== null
  const hasTime = input.scheduledTimeStart !== undefined && input.scheduledTimeStart !== null
  const installDays = input.installDays === undefined || input.installDays === null ? null : parseInstallDays(input.installDays)

  const loaded = await loadTradeWithJob(adminClient, orgId, workOrderId)
  if (!loaded) return { status: 404, body: { error: 'Trade not found' } }
  const { trade, job } = loaded
  if (job.cancelled_at) return { status: 400, body: { error: 'This job is cancelled' } }
  if (trade.status === 'completed' || trade.status === 'cancelled') {
    return { status: 400, body: { error: `This trade is ${trade.status} — reopen it before scheduling` } }
  }

  const { data: sub } = await adminClient.from('sub_contractors').select('id, company_name').eq('id', subId).eq('org_id', orgId).maybeSingle()
  if (!sub) return { status: 404, body: { error: 'Subcontractor not found' } }

  // A reassignment posts no date and keeps the one already on the trade.
  const effectiveDate = hasDate ? (input.scheduledDate as string) : trade.scheduled_date
  if (!effectiveDate) {
    return { status: 400, body: { error: 'scheduledDate is required — this trade has no date to reassign against' } }
  }

  const updatePayload: Record<string, unknown> = {
    scheduled_date: effectiveDate,
    // A reassignment that says nothing about length must not silently change it.
    install_days: installDays ?? parseInstallDays(trade.install_days) ?? 1,
    assigned_sub_id: subId,
    assigned_user_id: null, // work_order_single_assignee
    status: 'scheduled',
  }
  if (hasTime) {
    updatePayload.scheduled_time_start = input.scheduledTimeStart
  } else if (updatePayload.install_days === 0.5 && !trade.scheduled_time_start) {
    // A ½-day block is a timed event; store the start the invite will use.
    updatePayload.scheduled_time_start = '08:00'
  }
  // A new crew gets a new photo link, so the previous crew's link stops working.
  if (trade.assigned_sub_id !== subId || !trade.crew_link_token) {
    updatePayload.crew_link_token = newCrewLinkToken()
  }

  if (input.expect && (trade.scheduled_date !== input.expect.scheduledDate || trade.status !== 'scheduled' || (input.expect.subId !== undefined && trade.assigned_sub_id !== input.expect.subId))) {
    return { status: 409, body: { error: 'Already moved', code: 'changed_since' } }
  }
  let q = adminClient.from('work_orders').update(updatePayload).eq('id', trade.id).eq('org_id', orgId)
  if (input.expect) q = q.eq('scheduled_date', input.expect.scheduledDate).eq('status', 'scheduled')
  if (input.expect?.subId !== undefined) q = q.eq('assigned_sub_id', input.expect.subId)
  const { data: updated, error: updateError } = await q.select(JOB_TRADE_COLUMNS).maybeSingle()

  if (updateError) {
    console.error('[install-schedule assign] update failed:', updateError)
    return { status: 500, body: { error: 'Failed to assign install' } }
  }
  // Zero rows with a compare-and-set: someone else moved it between our read and write.
  if (!updated) {
    return input.expect ? { status: 409, body: { error: 'Already moved', code: 'changed_since' } } : { status: 500, body: { error: 'Failed to assign install' } }
  }

  // An already-scheduled order that lands on another day is a move: log it (only now that the row really changed).
  if (trade.scheduled_date && trade.scheduled_date !== effectiveDate) {
    await recordWorkOrderMoves(adminClient, orgId, [
      { workOrderId: trade.id, from: trade.scheduled_date, to: effectiveDate, reason: input.reason ?? null, kind: input.kind ?? 'move', userId: ctx.by?.userId ?? null, subId: ctx.by?.subId ?? null },
    ])
  }

  await syncJobScheduleFromTrades(adminClient, orgId, job.id, { changedBy: ctx.by?.userId ?? null })

  // The job's history: this trade's crew / day / length, when any of them changed. Never blocks the move.
  try {
    let oldCrew: string | null = null
    if (trade.assigned_sub_id && trade.assigned_sub_id !== subId) {
      const { data: prev } = await adminClient.from('sub_contractors').select('company_name').eq('id', trade.assigned_sub_id).eq('org_id', orgId).maybeSingle()
      oldCrew = (prev as { company_name?: string | null } | null)?.company_name ?? 'Another crew'
    } else if (trade.assigned_sub_id) {
      oldCrew = (sub as { company_name?: string | null }).company_name ?? null
    }
    const name = tradeLabel(trade.trade, await loadOrgTrades(adminClient, orgId))
    const changes = tradeScheduleChanges(
      name,
      { scheduled_date: trade.scheduled_date, install_days: trade.install_days, crew: oldCrew },
      { scheduled_date: effectiveDate, install_days: updatePayload.install_days as number, crew: (sub as { company_name?: string | null }).company_name ?? null }
    )
    await recordJobChanges(adminClient, orgId, job.id, ctx.by?.userId ?? null, 'schedule', changes, ctx.by?.subId && !ctx.by.userId ? 'Moved by the crew (phone link)' : null)
  } catch (e) {
    console.error('[install-schedule assign] history failed', e)
  }

  // The crew leads whose today / tomorrow this changed (a person's change only: not a crew's own roll or the nightly carry-over).
  if (ctx.by?.userId && !ctx.by.subId && input.kind !== 'auto_roll') {
    try {
      const { notifyCrewLeads } = await import('@/lib/schedule-crew-alerts')
      await notifyCrewLeads(adminClient, orgId, ctx.by.userId, { workOrderId: trade.id, fromCrew: trade.assigned_sub_id ?? null, fromDay: trade.scheduled_date ?? null, toCrew: subId, toDay: effectiveDate })
    } catch (e) {
      console.error('[install-schedule assign] crew alert failed', e)
    }
  }

  // An installer-supplied trade counts as covered once its crew is scheduled; if that completes
  // the job's materials, record it. Records a status only — never sends anything to a supplier.
  try {
    await refreshMaterialsOrderedFromSuppliers(adminClient, orgId, job.id, ({ orgId: o, jobId }) =>
      markMaterialsOrdered(adminClient, { orgId: o, jobId, source: 'board' })
    )
  } catch (e) {
    console.error('[install-schedule assign] materials roll-up failed', e)
  }

  const sync = await syncTradeCalendar(adminClient, {
    trade: updated as JobTradeRow,
    job,
    schedulingUserId: ctx.schedulingUserId,
  })

  // A crew's phone roll has no staff connection to fall back on. If the company has no nominated account the invite could not be
  // moved: say so on the job instead of leaving a silently wrong calendar.
  if ((input.kind === 'roll' || input.kind === 'auto_roll') && trade.install_google_event_id && sync.outcome !== 'synced') {
    await writeJobNote(adminClient, { orgId, jobId: job.id, userId: ctx.by?.userId ?? null, body: 'Calendar invite still shows the old day', kind: 'system' }).catch(() => undefined)
  }

  return {
    status: 200,
    body: {
      trade: {
        ...(updated as JobTradeRow),
        install_google_event_id: sync.eventId,
        install_calendar_id: sync.calendarId,
      },
      calendar: sync.outcome,
      calendarError: sync.error ?? null,
      subNotified: sync.subNotified,
      subHasSchedulingEmail: sync.subHasSchedulingEmail,
    },
  }
}
