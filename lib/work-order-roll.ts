/**
 * "Not ready — roll": push ONE scheduled work order (a service visit or a trade work order) to its crew's next working day.
 * No write path of its own — it picks the date (lib/work-order-rolls.ts) and hands it to the existing move writer:
 *   service visit → applyVisitAction 'move'            (lib/service-plans-db.ts)
 *   trade order   → assignInstallTrade                 (lib/install-schedule-assign.ts, which re-syncs the job's schedule and the
 *                                                       Google / Outlook invite)
 * Both log the move (kind 'roll' — that log is the roll counter) and are compare-and-set on the day the caller saw (`expectFrom`). The crew phone link uses it too (`onlySubId` limits it to the crew's own work).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { assignInstallTrade } from '@/lib/install-schedule-assign'
import { installDaysOrDefault, type InstallDays } from '@/lib/job-trades'
import { SERVICE_VISIT_TYPE, ymdInZone } from '@/lib/service-plans'
import { applyVisitAction } from '@/lib/service-plans-db'
import { orgDb } from '@/lib/supabase/org-db'
import { papersStop } from '@/lib/trade-papers-stop'
import { loadWorkOrderRollCounts } from '@/lib/work-order-moves-db'
import { autoRollTargetDay, autoRollTradeTargetDay, canAutoRollTrade, canRollTrade, jobAllowsAutoRoll, needsDaysLeft, rollTargetDay, tradeLastDay, type MoveKind, type RollReason } from '@/lib/work-order-rolls'

export type RollResult = { ok: true; from: string; to: string; rolls: number } | { ok: false; status: 400 | 404 | 409 | 500; error: string }

export async function rollWorkOrder(
  admin: SupabaseClient,
  orgId: string,
  workOrderId: string,
  o: {
    reason: RollReason | null
    by: { userId: string | null; subId: string | null; crewUserId?: string | null }
    /** Staff user whose calendar connection the trade invite falls back to ('' = rely on the company's nominated account). */
    schedulingUserId: string
    onlySubId?: string
    /** The day the caller saw the work on. A different day now means someone already moved it: 409 "Already moved". */
    expectFrom: string
    now?: Date
    /** How many days of a multi-day crew are left, once its last day has passed (the office only). */
    daysLeft?: InstallDays | null
    /** This company is only offered Roll on a crew whose last day has passed (LATE_ROLL_FOR_EVERY_COMPANY). */
    lateOnly?: boolean
    /** The nightly carry-over (lib/schedule-nightly-db.ts): lands on today / the next working day and is logged as 'auto_roll' — never counted as a "Not ready" roll. */
    auto?: boolean
  }
): Promise<RollResult> {
  const now = o.now ?? new Date()
  const { data } = await orgDb(admin, orgId)
    .from('work_orders')
    .select('id, work_order_type, trade, job_id, status, scheduled_date, install_days, assigned_sub_id')
    .eq('id', workOrderId)
    .maybeSingle()
  const wo = data as { id: string; work_order_type: string | null; trade: string | null; job_id: string | null; status: string; scheduled_date: string | null; install_days: unknown; assigned_sub_id: string | null } | null
  if (!wo || (o.onlySubId && wo.assigned_sub_id !== o.onlySubId)) return { ok: false, status: 404, error: 'Work not found' }
  if (wo.status !== 'scheduled' || !wo.scheduled_date) return { ok: false, status: 409, error: 'Only scheduled work can be rolled' }
  if (wo.scheduled_date !== o.expectFrom) return { ok: false, status: 409, error: 'Already moved' }

  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const from = wo.scheduled_date
  const isVisit = wo.work_order_type === SERVICE_VISIT_TYPE
  const isTrade = !isVisit && !!wo.trade && !!wo.job_id
  if (!isVisit && !isTrade) return { ok: false, status: 400, error: 'This kind of work can’t be rolled here' }
  // A two-day crew already on its second day can't have its START rolled: the office moves it.
  if (isTrade && o.auto && !canAutoRollTrade(wo, today)) return { ok: false, status: 409, error: 'This crew is not finished with its days yet' }
  if (isTrade && !o.auto && !canRollTrade(wo, today)) return { ok: false, status: 409, error: 'This crew already started — ask the office to move it' }
  if (o.lateOnly && !(isTrade && tradeLastDay({ scheduled_date: from, install_days: wo.install_days }) < today)) return { ok: false, status: 409, error: 'Only a crew whose day has passed can be rolled' }
  let daysLeft: InstallDays | null = null
  if (isTrade && !o.auto && needsDaysLeft(wo, today)) {
    if (o.by.subId) return { ok: false, status: 409, error: 'This crew already started — ask the office to move it' }
    if (!o.daysLeft) return { ok: false, status: 409, error: 'Say how many days are left: open the job and tap Roll' }
    if (o.daysLeft > installDaysOrDefault(wo.install_days)) return { ok: false, status: 400, error: 'That is more days than the crew was booked for' }
    const { data: job } = await orgDb(admin, orgId).from('production_jobs').select('status, cancelled_at').eq('id', wo.job_id as string).maybeSingle()
    if (!job || !jobAllowsAutoRoll(job as { status: string | null; cancelled_at: string | null })) return { ok: false, status: 409, error: 'This job is not open: ask the office to move it' }
    daysLeft = o.daysLeft
  }
  const length = daysLeft ? { installDays: daysLeft } : {}
  const to = o.auto ? (isTrade ? autoRollTradeTargetDay(today) : autoRollTargetDay(today)) : rollTargetDay(from, today)
  const moveKind: MoveKind = o.auto ? 'auto_roll' : 'roll'

  if (isVisit) {
    const res = await applyVisitAction(admin, orgId, wo.id, { action: 'move', date: to, ...(o.reason ? { reason: o.reason } : {}) }, o.by, { onlySubId: o.onlySubId, now, moveKind, expectFrom: from })
    if (!res.ok) return { ok: false, status: res.status === 503 ? 500 : res.status, error: res.error }
  } else {
    if (!wo.assigned_sub_id) return { ok: false, status: 409, error: 'Only scheduled work can be rolled' }
    // The office's roll follows the owner's papers setting like any other booking; a crew's own roll and the nightly one never stop on it.
    const stopped = !o.auto && o.by.userId ? await papersStop(admin, orgId, { workOrderId: wo.id, subId: wo.assigned_sub_id, scheduledDate: to, ...length }, now) : null
    if (stopped) return { ok: false, status: stopped.status === 409 ? 409 : 500, error: stopped.error }
    const res = await assignInstallTrade(admin, { orgId, schedulingUserId: o.schedulingUserId, by: o.by, now }, { workOrderId: wo.id, subId: wo.assigned_sub_id, scheduledDate: to, ...length, reason: o.reason, kind: moveKind, expect: { scheduledDate: from } })
    if (res.status !== 200) return { ok: false, status: res.status === 404 ? 404 : res.status === 400 ? 400 : res.status === 409 ? 409 : 500, error: String(res.body.error ?? 'Could not roll') }
  }
  const rolls = (await loadWorkOrderRollCounts(admin, orgId, [wo.id])).get(wo.id) ?? 0
  return { ok: true, from, to, rolls }
}
