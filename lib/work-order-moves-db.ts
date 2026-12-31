/**
 * Work-order move log (server). "Rolled N×" is DERIVED from it (kind 'roll' rows), never stored. Written by the EXISTING move writers (applyVisitAction 'move', bulkShiftVisits,
 * the install-schedule assign writer) through `recordWorkOrderMoves` — there is no other writer. Table and function:
 * migration 202611300170. Until it is applied everything here degrades to "no counts, nothing logged" and never fails a move.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgFeatures } from '@/lib/org-features'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { SERVICE_VISIT_TYPE, ymdInZone } from '@/lib/service-plans'
import { COUNTED_ROLL_KIND, isRollReason, personMoveKind, type MoveHistoryEntry, type MoveKind, type RollReason } from '@/lib/work-order-rolls'
import { orgDb } from '@/lib/supabase/org-db'

export type WorkOrderMove = {
  workOrderId: string
  from: string | null
  to: string | null
  reason?: RollReason | null
  kind: MoveKind
  userId?: string | null
  subId?: string | null
}

const CHUNK = 200

/**
 * Log date changes. Call it only AFTER the date write actually changed the row. Best effort by design: the date write already
 * stood, so a missing table / function (migration not applied) or a transient error is logged, never thrown.
 */
export async function recordWorkOrderMoves(admin: SupabaseClient, orgId: string, moves: WorkOrderMove[]): Promise<void> {
  const real = moves.filter((m) => m.from !== m.to)
  for (let i = 0; i < real.length; i += CHUNK) {
    try {
      const { error } = await admin.rpc('record_work_order_moves', {
        p_org_id: orgId,
        p_moves: real.slice(i, i + CHUNK).map((m) => ({
          work_order_id: m.workOrderId,
          from_date: m.from,
          to_date: m.to,
          reason: m.reason ?? null,
          kind: m.kind,
          moved_by: m.userId ?? null,
          moved_by_sub_id: m.userId ? null : (m.subId ?? null),
        })),
      })
      if (error && error.code !== '42883' && error.code !== 'PGRST202') console.error('[work-order-moves] record failed', error.message)
    } catch (e) {
      console.error('[work-order-moves] record failed', e)
    }
  }
}

/** Long enough for any Undo toast (it pauses under the pointer), short enough that an old tab cannot use it. */
const UNDO_WINDOW_MS = 15 * 60_000

/** Was this order moved `from` → `to` just now? Then putting it back is an Undo. False when the log cannot be read. */
export async function justMoved(admin: SupabaseClient, orgId: string, workOrderId: string, from: string, to: string, now: Date = new Date()): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId)
    .from('work_order_moves')
    .select('id')
    .eq('work_order_id', workOrderId)
    .eq('from_date', from)
    .eq('to_date', to)
    .gte('moved_at', new Date(now.getTime() - UNDO_WINDOW_MS).toISOString())
    .limit(1)
  return !error && (data ?? []).length > 0
}

/** THE answer to "does this date change count as a roll": the writer and the AI's preview both ask here. */
export async function moveCountsAsRoll(admin: SupabaseClient, orgId: string, from: string, to: string, now: Date = new Date()): Promise<boolean> {
  if (personMoveKind(from, to, await orgTodayYmd(admin, orgId, now)) !== 'roll') return false
  return !!(await loadOrgFeatures(admin, orgId).catch(() => null))?.lateRolls
}

type CountedMove = { id: string; work_order_id: string; reason: string | null; kind: string; from_date: string | null; to_date: string | null; moved_at: string }

/**
 * A change put straight back (the Schedule's Undo) never happened: neither move counts, whichever way round it was (a roll then
 * Undo, or a future day pulled to today by mistake then Undo, which looks like a roll). Both stay in the history. One work order
 * at a time, oldest first: a move that reverses the latest one still standing takes it off.
 */
function withoutUndone(rows: CountedMove[]): CountedMove[] {
  const byOrder = new Map<string, CountedMove[]>()
  for (const r of rows) {
    const list = byOrder.get(r.work_order_id)
    if (list) list.push(r)
    else byOrder.set(r.work_order_id, [r])
  }
  const counted: CountedMove[] = []
  for (const list of Array.from(byOrder.values())) {
    // Same instant: the roll came first.
    list.sort((a, b) => Date.parse(a.moved_at) - Date.parse(b.moved_at) || Number(b.kind === COUNTED_ROLL_KIND) - Number(a.kind === COUNTED_ROLL_KIND))
    const standing: CountedMove[] = []
    for (const m of list) {
      const last = standing[standing.length - 1]
      if (last && m.from_date === last.to_date && m.to_date === last.from_date && Date.parse(m.moved_at) - Date.parse(last.moved_at) <= UNDO_WINDOW_MS) standing.pop()
      else standing.push(m)
    }
    counted.push(...standing.filter((m) => m.kind === COUNTED_ROLL_KIND))
  }
  return counted
}

/** Roll moves (kind 'roll') of some work orders: the ONLY thing "Rolled N×" counts. Empty when the table is not there yet. */
async function readRollMoves(admin: SupabaseClient, orgId: string, workOrderIds: string[]): Promise<CountedMove[]> {
  // Without the company's `lateRolls` switch every 'roll' row counts, as before it: no Undo rule.
  const late = !!(await loadOrgFeatures(admin, orgId).catch(() => null))?.lateRolls
  const db = orgDb(admin, orgId)
  const rows = await selectIn<CountedMove>(workOrderIds, (ids, from, to) =>
    db.from('work_order_moves').select('id, work_order_id, reason, kind, from_date, to_date, moved_at').in('kind', late ? [COUNTED_ROLL_KIND, 'move'] : [COUNTED_ROLL_KIND]).in('work_order_id', ids).order('id').range(from, to)
  )
  return late ? withoutUndone(rows) : rows
}

async function loadRollMoves(admin: SupabaseClient, orgId: string, workOrderIds: string[]): Promise<CountedMove[]> {
  try {
    return await readRollMoves(admin, orgId, workOrderIds)
  } catch {
    return []
  }
}

/** The crew work orders of some jobs (service visits are not a job's crews). Empty on a failed read, unless `strict`. */
export async function loadJobWorkOrders(admin: SupabaseClient, orgId: string, jobIds: string[], opts: { strict?: boolean } = {}): Promise<Array<{ id: string; job_id: string; trade: string }>> {
  const db = orgDb(admin, orgId)
  try {
    const rows = await selectIn<{ id: string; job_id: string; trade: string; work_order_type: string | null }>(Array.from(new Set(jobIds.filter(Boolean))), (ids, from, to) =>
      db.from('work_orders').select('id, job_id, trade, work_order_type').in('job_id', ids).not('trade', 'is', null).order('id').range(from, to)
    )
    return rows.filter((w) => w.work_order_type !== SERVICE_VISIT_TYPE)
  } catch (e) {
    if (opts.strict) throw e
    console.error('[work-order-moves] job work orders not readable', e)
    return []
  }
}

/** job id → times rolled, all its crews together (only jobs with a count > 0): the same count as loadWorkOrderRollCounts, added up. */
export async function loadJobRollCounts(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Map<string, number>> {
  const orders = await loadJobWorkOrders(admin, orgId, jobIds)
  const byOrder = await loadWorkOrderRollCounts(admin, orgId, orders.map((w) => w.id))
  const out = new Map<string, number>()
  for (const w of orders) {
    const n = byOrder.get(w.id)
    if (n) out.set(w.job_id, (out.get(w.job_id) ?? 0) + n)
  }
  return out
}

/** work order id → times rolled with the "Not ready" button (only ids with a count > 0). Rain shifts and office moves are not counted. */
export async function loadWorkOrderRollCounts(admin: SupabaseClient, orgId: string, workOrderIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (const r of await loadRollMoves(admin, orgId, Array.from(new Set(workOrderIds.filter(Boolean))))) out.set(r.work_order_id, (out.get(r.work_order_id) ?? 0) + 1)
  return out
}

type HistoryRow = { id: string; work_order_id: string; from_date: string | null; to_date: string | null; reason: string | null; kind: string; moved_by: string | null; moved_by_sub_id: string | null; moved_at: string }

export const MOVE_HISTORY_LIMIT = 100

/**
 * The moves of one work order (or of a job's work orders), newest first: the latest `limit`, plus any older roll that is still
 * counted, so the counted rows always add up to "Rolled N×" (`counted` uses the same `withoutUndone` as the number). `cut` = older
 * changes were left off. null = the read failed (never "no moves"). Staff screens only (names of staff; a crew move shows the
 * crew's name). `timeZone` = the company's: each row then says which day it was moved. `trades` = work order id → trade label.
 */
export async function loadMoveHistory(admin: SupabaseClient, orgId: string, workOrderId: string | string[], limit = MOVE_HISTORY_LIMIT, opts: { timeZone?: string; trades?: Map<string, string>; /** The list as it was without `lateRolls`: nothing marked, nothing added past the cut. */ plain?: boolean } = {}): Promise<{ moves: MoveHistoryEntry[]; cut: boolean } | null> {
  const db = orgDb(admin, orgId)
  const orderIds = Array.isArray(workOrderId) ? workOrderId : [workOrderId]
  const COLUMNS = 'id, work_order_id, from_date, to_date, reason, kind, moved_by, moved_by_sub_id, moved_at'
  const max = Math.min(Math.max(limit, 1), 200)
  const { data, error } = await db
    .from('work_order_moves')
    .select(COLUMNS)
    .in('work_order_id', orderIds) // id-list-ok: one work order, or one job's crews
    .order('moved_at', { ascending: false })
    .limit(max + 1)
  if (error) return null
  const all = (data ?? []) as HistoryRow[]
  const cut = all.length > max
  const rows = all.slice(0, max)
  let counted = new Set<string>()
  if (!opts.plain) try {
    counted = new Set((await readRollMoves(admin, orgId, orderIds)).map((r) => r.id))
    const shown = new Set(rows.map((r) => r.id))
    const older = Array.from(counted).filter((id) => !shown.has(id))
    if (older.length) {
      const more = await selectIn<HistoryRow>(older, (ids, from, to) => db.from('work_order_moves').select(COLUMNS).in('id', ids).order('moved_at', { ascending: false }).range(from, to))
      rows.push(...more.sort((a, b) => Date.parse(b.moved_at) - Date.parse(a.moved_at)))
    }
  } catch (e) {
    console.error('[work-order-moves] history not readable', e)
    return null
  }
  const userIds = Array.from(new Set(rows.map((r) => r.moved_by).filter((x): x is string => !!x)))
  const subIds = Array.from(new Set(rows.map((r) => r.moved_by_sub_id).filter((x): x is string => !!x)))
  const [users, subs] = await Promise.all([
    userIds.length ? db.from('users').select('id, full_name').in('id', userIds) : Promise.resolve({ data: [] as unknown[] }),
    subIds.length ? db.from('sub_contractors').select('id, company_name').in('id', subIds) : Promise.resolve({ data: [] as unknown[] }),
  ])
  const who = new Map<string, string>()
  for (const u of (users.data ?? []) as Array<{ id: string; full_name: string | null }>) who.set(u.id, u.full_name ?? 'Staff')
  for (const s of (subs.data ?? []) as Array<{ id: string; company_name: string | null }>) who.set(s.id, s.company_name ?? 'Crew')
  const moves: MoveHistoryEntry[] = rows.map((r) => ({
    id: r.id,
    ...(opts.plain ? {} : { counted: counted.has(r.id) }),
    from: r.from_date,
    to: r.to_date,
    reason: isRollReason(r.reason) ? r.reason : null,
    kind: r.kind === 'roll' || r.kind === 'shift' || r.kind === 'auto_roll' ? r.kind : 'move',
    by: r.moved_by ? (who.get(r.moved_by) ?? null) : r.moved_by_sub_id ? (who.get(r.moved_by_sub_id) ?? null) : null,
    at: r.moved_at,
    ...(opts.timeZone ? { day: ymdInZone(new Date(r.moved_at), opts.timeZone) } : {}),
    ...(opts.trades?.has(r.work_order_id) ? { trade: opts.trades.get(r.work_order_id) } : {}),
  }))
  return { moves, cut }
}

/**
 * A crew's own roll of this work order from `from`, made in the last 3 days (newest first), or null. The crew day roll route
 * answers a repeat of the same roll (the phone's offline queue resending after a lost answer, or a double tap) with the
 * first roll's day instead of "Already moved". Scoped to the company and to THIS crew's own moves. A read failure (or the
 * log not there yet) = null: the route then answers as before.
 */
export async function findCrewRoll(admin: SupabaseClient, orgId: string, workOrderId: string, subId: string, from: string, now = new Date()): Promise<{ to: string } | null> {
  try {
    const { data, error } = await orgDb(admin, orgId)
      .from('work_order_moves')
      .select('to_date, moved_at')
      .eq('work_order_id', workOrderId)
      .eq('kind', COUNTED_ROLL_KIND)
      .eq('moved_by_sub_id', subId)
      .eq('from_date', from)
      .gte('moved_at', new Date(now.getTime() - 3 * 86_400_000).toISOString())
      .order('moved_at', { ascending: false })
      .limit(1)
    if (error) return null
    const row = ((data ?? []) as Array<{ to_date: string | null }>)[0]
    return row?.to_date ? { to: row.to_date } : null
  } catch {
    return null
  }
}
