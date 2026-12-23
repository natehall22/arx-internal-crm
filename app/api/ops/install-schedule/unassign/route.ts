import { recordHiddenFrom, workOrderInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveOpsAccess } from '@/lib/ops-access'
import { removeInstallFromCalendar } from '@/lib/install-calendar'
import { loadTradeWithJob } from '@/lib/job-trade-calendar'
import { JOB_TRADE_COLUMNS } from '@/lib/job-trades'
import { syncJobScheduleFromTrades } from '@/lib/job-trades-db'
import { pastDayRefused } from '@/lib/install-schedule-assign'
import { DAY_PASSED } from '@/lib/dispatch-week'
import { recordJobChanges, tradeScheduleChanges } from '@/lib/job-changes'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { deferTradeCalendar } from '@/lib/schedule-calendar-batch'
import { notifyScheduleChange } from '@/lib/schedule-notices'

/**
 * POST /api/ops/install-schedule/unassign
 * body: { workOrderId }
 *
 * Pulls ONE trade back off the schedule: clears its date, length and sub, sets
 * it back to 'pending', kills its crew photo link, and removes its Google event
 * best-effort (a Google failure never blocks this write). The job-level columns
 * and status are then re-derived from the job's remaining trades — the job only
 * drops back to 'materials' when no trade is still booked.
 */
export async function POST(request: Request) {
  let authUser: { id: string }
  let profile: { id: string; org_id: string; role: string; custom_role_id?: string | null }
  try {
    const ctx = await requireAuthApi()
    authUser = ctx.authUser
    profile = ctx.profile as typeof profile
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()
  const { canEditJobs } = await resolveOpsAccess(adminClient, authUser.id, profile)
  if (!canEditJobs) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { workOrderId, expect: expectRaw, keepDate: keepDateRaw } = (body ?? {}) as { workOrderId?: unknown; expect?: unknown; keepDate?: unknown }
  // keepDate: take the crew off but keep the day (the Schedule's Undo of a dated, crewless trade that was dropped on a crew).
  const keepDate = keepDateRaw === true
  // With keepDate, the day it goes back to (its own day before the move); absent = the day it is on now.
  const backTo = (body as { scheduledDate?: unknown } | null)?.scheduledDate
  if (backTo !== undefined && (!keepDate || typeof backTo !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(backTo))) {
    return NextResponse.json({ error: 'scheduledDate (YYYY-MM-DD) only goes with keepDate' }, { status: 400 })
  }
  // With keepDate, the status it had before the move ('pending' default; 'scheduled' for a dated crewless trade that was scheduled).
  const backStatus = (body as { status?: unknown } | null)?.status
  if (backStatus !== undefined && (!keepDate || (backStatus !== 'pending' && backStatus !== 'scheduled'))) {
    return NextResponse.json({ error: "status ('pending' or 'scheduled') only goes with keepDate" }, { status: 400 })
  }
  // The Schedule's Undo of a first scheduling: only while the trade is still on that crew and day (else 409, code changed_since).
  const ex = (expectRaw ?? null) as { scheduledDate?: unknown; subId?: unknown } | null
  if (ex !== null && (typeof ex !== 'object' || typeof ex.scheduledDate !== 'string' || (ex.subId !== null && typeof ex.subId !== 'string'))) {
    return NextResponse.json({ error: 'expect must be { scheduledDate, subId }' }, { status: 400 })
  }
  if (typeof workOrderId !== 'string' || !workOrderId) {
    return NextResponse.json({ error: 'workOrderId is required' }, { status: 400 })
  }

  if (await recordHiddenFrom(adminClient, profile, workOrderId, workOrderInScope)) return NextResponse.json({ error: 'Trade not found' }, { status: 404 })
  const orgId = profile.org_id
  const loaded = await loadTradeWithJob(adminClient, orgId, workOrderId)
  if (!loaded) {
    return NextResponse.json({ error: 'Trade not found' }, { status: 404 })
  }
  const { trade, job } = loaded
  if (trade.status === 'completed') {
    return NextResponse.json({ error: 'This trade is already complete — reopen it first' }, { status: 400 })
  }

  // subId null = undoing a drop that had no crew: still no crew, and 'pending' (or 'scheduled').
  const expectStatuses = ex && ex.subId === null ? ['pending', 'scheduled'] : ['scheduled']
  if (ex && (trade.scheduled_date !== ex.scheduledDate || (trade.assigned_sub_id ?? null) !== ex.subId || !expectStatuses.includes(trade.status))) {
    return NextResponse.json({ error: 'Already moved', code: 'changed_since' }, { status: 409 })
  }
  // keepDate can write a day too: the same past-day rule as booking. Keeping the day it is already on writes nothing new.
  if (typeof backTo === 'string' && backTo !== trade.scheduled_date && (await pastDayRefused(adminClient, orgId, trade, backTo, new Date()))) {
    return NextResponse.json({ error: DAY_PASSED, code: 'in_past' }, { status: 400 })
  }
  let unassign = adminClient
    .from('work_orders')
    .update({
      ...(keepDate ? (typeof backTo === 'string' ? { scheduled_date: backTo } : {}) : { scheduled_date: null, install_days: null }),
      assigned_sub_id: null,
      crew_link_token: null,
      ...(trade.status === 'cancelled' ? {} : { status: backStatus === 'scheduled' ? 'scheduled' : 'pending' }),
    })
    .eq('id', trade.id)
    .eq('org_id', orgId)
  if (ex) {
    unassign = unassign.eq('scheduled_date', ex.scheduledDate as string).in('status', expectStatuses)
    unassign = ex.subId === null ? unassign.is('assigned_sub_id', null) : unassign.eq('assigned_sub_id', ex.subId as string)
  }
  const { data: updated, error: updateError } = await unassign.select(JOB_TRADE_COLUMNS).maybeSingle()

  if (ex && !updateError && !updated) return NextResponse.json({ error: 'Already moved', code: 'changed_since' }, { status: 409 })
  if (updateError || !updated) {
    console.error('[install-schedule unassign] update failed:', updateError)
    return NextResponse.json({ error: 'Failed to unassign install' }, { status: 500 })
  }

  await syncJobScheduleFromTrades(adminClient, orgId, job.id, { revertToMaterials: !keepDate && !(ex && ex.subId === null), changedBy: profile.id })

  // Put back on another day (Undo): that is a move, logged like every other (only now that the row really changed).
  if (keepDate && typeof backTo === 'string' && trade.scheduled_date && trade.scheduled_date !== backTo) {
    const { recordWorkOrderMoves } = await import('@/lib/work-order-moves-db')
    await recordWorkOrderMoves(adminClient, orgId, [{ workOrderId: trade.id, from: trade.scheduled_date, to: backTo, reason: null, kind: 'move', userId: authUser.id, subId: null }]).catch(() => undefined)
  }

  // The job's history (never blocks the unassign).
  try {
    let oldCrew: string | null = null
    if (trade.assigned_sub_id) {
      const { data: prev } = await adminClient.from('sub_contractors').select('company_name').eq('id', trade.assigned_sub_id).eq('org_id', orgId).maybeSingle()
      oldCrew = (prev as { company_name?: string | null } | null)?.company_name ?? 'A crew'
    }
    const name = tradeLabel(trade.trade, await loadOrgTrades(adminClient, orgId))
    await recordJobChanges(adminClient, orgId, job.id, profile.id, 'schedule', tradeScheduleChanges(name, { scheduled_date: trade.scheduled_date, install_days: trade.install_days, crew: oldCrew }, { scheduled_date: keepDate ? (typeof backTo === 'string' ? backTo : trade.scheduled_date) : null, install_days: keepDate ? trade.install_days : null, crew: null }))
  } catch (e) {
    console.error('[install-schedule unassign] history failed', e)
  }

  // A removal is a change: the same notify path as every move (app push batched, "Send schedule" for crews without the app).
  // Before the notices migration it answers not ready, and the calendar's own cancellation tells the crew as before.
  const notice = await notifyScheduleChange(adminClient, orgId, authUser.id, {
    workOrderId: trade.id, fromCrew: trade.assigned_sub_id ?? null, fromDay: trade.scheduled_date ?? null, toCrew: null,
    toDay: keepDate ? ((updated as typeof trade).scheduled_date ?? null) : null, fromDays: trade.install_days, fromToken: trade.crew_link_token,
  })

  // `trade` was read before the update, so it still carries the event ids to remove. The event is always deleted from the
  // crew's calendar; quiet = the least noise the calendar allows (INSTALL_QUIET_SEND_UPDATES).
  // Once the notices are ready, batched like every move (removed after the company delay; none if it is put back first).
  const deferred = notice.ready && !!trade.install_google_event_id && (await deferTradeCalendar(adminClient, orgId, trade, authUser.id))
  const removal = deferred
    ? { ok: true, warning: null, cleared: false }
    : await removeInstallFromCalendar(adminClient, {
        trade,
        quiet: notice.ready,
        schedulingUserId: authUser.id,
      })

  return NextResponse.json({
    trade: removal.cleared ? { ...updated, install_google_event_id: null, install_calendar_id: null } : updated,
    calendarWarning: removal.warning ?? null,
  })
}
