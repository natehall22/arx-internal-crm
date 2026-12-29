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
import { DAY_PASSED } from '@/lib/dispatch-week'
import { orgTodayYmd } from '@/lib/project-tools/org-today'

import { loadTradeWithJob, syncTradeCalendar } from '@/lib/job-trade-calendar'
import { recordJobChanges, tradeScheduleChanges } from '@/lib/job-changes'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { JOB_TRADE_COLUMNS, newCrewLinkToken, parseInstallDays, type JobTradeRow } from '@/lib/job-trades'
import { lastWorkDay } from '@/lib/trade-papers'
import { papersRefusal } from '@/lib/trade-papers-db'
import { syncJobScheduleFromTrades } from '@/lib/job-trades-db'
import { markMaterialsOrdered } from '@/lib/job-status-events'
import { writeJobNote } from '@/lib/threads/job-notes'
import { refreshMaterialsOrderedFromSuppliers } from '@/lib/supplier-orders'
import { deferTradeCalendar } from '@/lib/schedule-calendar-batch'
import { heldCrewToken, notifyScheduleChange } from '@/lib/schedule-notices'
import { orgDb } from '@/lib/supabase/org-db'
import { justMoved, recordWorkOrderMoves } from '@/lib/work-order-moves-db'
import type { MoveKind, RollReason } from '@/lib/work-order-rolls'

export type AssignInput = {
  workOrderId: string
  /** null = put it on the day with no crew yet (only a trade with none; taking a crew off a dated trade is the unassign writer). */
  subId: string | null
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
  expect?: { /** null = still not on a day. */ scheduledDate: string | null; /** Also the crew it must still be on (the Schedule); null = still no crew. */ subId?: string | null }
}

export type AssignCtx = {
  orgId: string
  /** Whose Google / Outlook connection the invite falls back to (the org's nominated account is preferred). '' = none. */
  schedulingUserId: string
  /** Who moved it: a staff user, or a crew (phone link; `crewUserId` = the signed-in crew member, when known, so they are not pushed about it). */
  by?: { userId: string | null; subId: string | null; crewUserId?: string | null }
  /** The clock (tests, the nightly run). */
  now?: Date
  /** Set by the staff door: no booking onto a past day of the company's calendar (`pastDayRefused`). */
  refusePastDay?: boolean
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
  const stopped = await papersStop(adminClient, actor.profile.org_id, input)
  if (stopped) return stopped
  return assignInstallTrade(adminClient, { orgId: actor.profile.org_id, schedulingUserId: actor.userId, by: { userId: actor.userId, subId: null }, refusePastDay: true }, input)
}

/**
 * An owner's setting may refuse a crew whose papers run out before the work is done (off by default; lib/trade-papers-db.ts). Asked
 * only when the crew or the day changes, and only of a person: a crew's phone roll and the nightly carry-over never stop on it.
 */
async function papersStop(admin: SupabaseClient, orgId: string, input: AssignInput): Promise<AssignResult | null> {
  const { subId } = input
  if (!subId) return null
  const no = await papersRefusal(admin, orgId, subId, async () => {
    const trade = (await loadTradeWithJob(admin, orgId, input.workOrderId))?.trade
    const day = input.scheduledDate ?? trade?.scheduled_date
    return !trade || !day || (trade.assigned_sub_id === subId && trade.scheduled_date === day) ? null : lastWorkDay(day, input.installDays ?? trade.install_days)
  })
  return no ? { status: no.status, body: { error: no.error, code: 'papers_out_of_date' } } : null
}

/**
 * Would this put the trade on a day that is over (the company's calendar)? Two things stay allowed: work that already sits on a
 * past day (the job page's scheduler corrects the record), and putting back a move made moments ago (Undo).
 */
export async function pastDayRefused(admin: SupabaseClient, orgId: string, trade: { id: string; scheduled_date: string | null }, day: string, now: Date): Promise<boolean> {
  const today = await orgTodayYmd(admin, orgId, now)
  if (day >= today) return false
  const was = trade.scheduled_date
  if (!was) return true
  return was >= today && !(await justMoved(admin, orgId, trade.id, day, was, now))
}

/** 409 for a board move that lost the race: who last changed the job's schedule, when that can be told. */
async function movedSince(admin: SupabaseClient, orgId: string, jobId: string, actorId: string | null, named: boolean): Promise<AssignResult> {
  let who: string | null = null
  if (named) {
    try {
      const db = orgDb(admin, orgId)
      const { data } = await db.from('production_job_changes').select('changed_by').eq('job_id', jobId).eq('source', 'schedule').order('changed_at', { ascending: false }).limit(1).maybeSingle()
      const by = (data as { changed_by?: string | null } | null)?.changed_by
      if (by && by !== actorId) {
        const { data: u } = await db.from('users').select('full_name').eq('id', by).maybeSingle()
        who = (u as { full_name?: string | null } | null)?.full_name?.trim().split(/\s+/)[0] ?? null
      }
    } catch {
      // The name is a nicety; the refusal is not.
    }
  }
  return { status: 409, body: { error: named ? `${who ?? 'Someone'} just moved this` : 'Already moved', code: 'changed_since' } }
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

  const { data: sub } = subId ? await adminClient.from('sub_contractors').select('id, company_name').eq('id', subId).eq('org_id', orgId).maybeSingle() : { data: null }
  if (subId && !sub) return { status: 404, body: { error: 'Subcontractor not found' } }
  if (!subId && trade.assigned_sub_id && trade.scheduled_date) return { status: 409, body: { error: 'A crew is on it now. Take it off the schedule to remove them.', code: 'changed_since' } }

  // A reassignment posts no date and keeps the one already on the trade.
  const effectiveDate = hasDate ? (input.scheduledDate as string) : trade.scheduled_date
  if (!effectiveDate) {
    return { status: 400, body: { error: 'scheduledDate is required — this trade has no date to reassign against' } }
  }

  if (ctx.refusePastDay && (await pastDayRefused(adminClient, orgId, trade, effectiveDate, ctx.now ?? new Date()))) {
    return { status: 400, body: { error: DAY_PASSED, code: 'in_past' } }
  }

  const updatePayload: Record<string, unknown> = {
    scheduled_date: effectiveDate,
    // A reassignment that says nothing about length must not silently change it.
    install_days: installDays ?? parseInstallDays(trade.install_days) ?? 1,
    assigned_sub_id: subId,
    assigned_user_id: null, // work_order_single_assignee
    // No crew yet: it keeps its status (pending), so nothing treats it as booked.
    ...(subId ? { status: 'scheduled' } : {}),
  }
  if (hasTime) {
    updatePayload.scheduled_time_start = input.scheduledTimeStart
  } else if (updatePayload.install_days === 0.5 && !trade.scheduled_time_start) {
    // A ½-day block is a timed event; store the start the invite will use.
    updatePayload.scheduled_time_start = '08:00'
  }
  // A new crew gets a new photo link, so the previous crew's link stops working. Putting a crew back before it was told keeps its own.
  if (subId && (trade.assigned_sub_id !== subId || !trade.crew_link_token)) {
    updatePayload.crew_link_token = (await heldCrewToken(adminClient, orgId, trade.id, subId)) ?? newCrewLinkToken()
  }

  // Compare-and-set. A board move says where it saw the trade; a roll says only the day (and the trade must still be scheduled).
  const expect = input.expect
  const expectStatuses = !expect ? [] : expect.scheduledDate === null ? ['pending'] : expect.subId !== undefined ? ['pending', 'scheduled'] : ['scheduled']
  if (expect && ((trade.scheduled_date ?? null) !== expect.scheduledDate || !expectStatuses.includes(trade.status) || (expect.subId !== undefined && (trade.assigned_sub_id ?? null) !== expect.subId))) {
    return movedSince(adminClient, orgId, job.id, ctx.by?.userId ?? null, expect.subId !== undefined || expect.scheduledDate === null)
  }
  let q = adminClient.from('work_orders').update(updatePayload).eq('id', trade.id).eq('org_id', orgId)
  if (expect) {
    q = expect.scheduledDate === null ? q.is('scheduled_date', null) : q.eq('scheduled_date', expect.scheduledDate)
    q = q.in('status', expectStatuses)
    if (expect.subId !== undefined) q = expect.subId === null ? q.is('assigned_sub_id', null) : q.eq('assigned_sub_id', expect.subId)
  }
  // A no-crew write never takes off a crew someone added a moment ago.
  if (!subId && !trade.assigned_sub_id) q = q.is('assigned_sub_id', null)
  if (!subId && trade.assigned_sub_id) updatePayload.assigned_sub_id = null
  const { data: updated, error: updateError } = await q.select(JOB_TRADE_COLUMNS).maybeSingle()

  if (updateError) {
    console.error('[install-schedule assign] update failed:', updateError)
    return { status: 500, body: { error: 'Failed to assign install' } }
  }
  // Zero rows with a compare-and-set: someone else moved it between our read and write.
  if (!updated) {
    return expect || !subId ? movedSince(adminClient, orgId, job.id, ctx.by?.userId ?? null, expect?.subId !== undefined) : { status: 500, body: { error: 'Failed to assign install' } }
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
    } else if (trade.assigned_sub_id && sub) {
      oldCrew = (sub as { company_name?: string | null }).company_name ?? null
    }
    const name = tradeLabel(trade.trade, await loadOrgTrades(adminClient, orgId))
    const changes = tradeScheduleChanges(
      name,
      { scheduled_date: trade.scheduled_date, install_days: trade.install_days, crew: oldCrew },
      { scheduled_date: effectiveDate, install_days: updatePayload.install_days as number, crew: (sub as { company_name?: string | null } | null)?.company_name ?? null }
    )
    await recordJobChanges(adminClient, orgId, job.id, ctx.by?.userId ?? null, 'schedule', changes, ctx.by?.subId && !ctx.by.userId ? 'Moved by the crew (phone link)' : null)
  } catch (e) {
    console.error('[install-schedule assign] history failed', e)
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

  // Every change, whoever made it (a person, a crew's phone roll, the nightly auto-roll), goes through the one notify path first:
  // its answer says whether the batched notices have it (calendar updated with the least noise) or not yet (the old invite email).
  const next = updated as JobTradeRow
  const notice = await notifyScheduleChange(adminClient, orgId, ctx.by?.userId ?? ctx.by?.crewUserId ?? null, {
    workOrderId: trade.id, fromCrew: trade.assigned_sub_id ?? null, fromDay: trade.scheduled_date ?? null, toCrew: subId, toDay: effectiveDate,
    fromDays: parseInstallDays(trade.install_days), toDays: parseInstallDays(next.install_days), fromToken: trade.crew_link_token,
    bySubId: ctx.by?.userId ? null : (ctx.by?.subId ?? null),
  }, ctx.now)
  // The crew's calendar always moves. Once the notices are ready it is batched like the push (lib/schedule-calendar-batch.ts: one
  // write after the company delay, none after an Undo); before that, at once with the old invite email. With no crew there is
  // nobody to invite, so only an existing event is moved.
  const none = { outcome: 'none' as const, eventId: next.install_google_event_id ?? null, calendarId: next.install_calendar_id ?? null, error: null, subNotified: false, subHasSchedulingEmail: false }
  const touchesCalendar = Boolean(subId || trade.install_google_event_id)
  const deferred = touchesCalendar && notice.ready && (await deferTradeCalendar(adminClient, orgId, trade, ctx.schedulingUserId || null, ctx.now))
  const sync = !touchesCalendar
    ? none
    : deferred
      ? { ...none, outcome: 'pending' as const }
      : await syncTradeCalendar(adminClient, { trade: next, job, schedulingUserId: ctx.schedulingUserId, quiet: notice.ready })

  // A crew's phone roll has no staff connection to fall back on. If the company has no nominated account the invite could not be
  // moved: say so on the job instead of leaving a silently wrong calendar.
  if ((input.kind === 'roll' || input.kind === 'auto_roll') && trade.install_google_event_id && sync.outcome !== 'synced' && sync.outcome !== 'pending') {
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
      /** The crew is told by the batched notices / "Send schedule"; the calendar moved with the least noise it allows. */
      quiet: notice.ready,
      subHasSchedulingEmail: sync.subHasSchedulingEmail,
    },
  }
}
