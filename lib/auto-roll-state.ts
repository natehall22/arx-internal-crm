/**
 * What the nightly auto-roll already did to a piece of work (server). Shared by the nightly run (skip work already carried over
 * once), the end-of-day bell and Today's "Crew work not marked done" list, so all three agree on "carried over once and nobody
 * has acted since" (`autoRollSpent`, lib/work-order-rolls.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { addDaysYmd } from '@/lib/service-plans'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { autoRollSpent, jobAllowsAutoRoll, tradeLastDay } from '@/lib/work-order-rolls'

const CHUNK = 200
export const chunk200 = <T,>(xs: T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, i * CHUNK + CHUNK))

export type MoveState = { autoAt: string | null; personAt: string | null }

/** Latest nightly move and latest person move per work order (≤ 200 ids per query). Throws on a lookup error: callers fail closed. */
export async function loadAutoRollState(admin: SupabaseClient, orgId: string, ids: string[], floorIso: string): Promise<Map<string, MoveState>> {
  const db = orgDb(admin, orgId)
  const out = new Map<string, MoveState>()
  const slot = (id: string) => out.get(id) ?? out.set(id, { autoAt: null, personAt: null }).get(id)!
  for (const part of chunk200(ids)) {
    const a = await db.from('work_order_moves').select('work_order_id, moved_at').in('work_order_id', part).eq('kind', 'auto_roll')
    if (a.error) {
      if (isMissingTable(a.error)) continue
      throw a.error
    }
    let since = floorIso
    for (const r of (a.data ?? []) as Array<{ work_order_id: string; moved_at: string }>) {
      const s = slot(r.work_order_id)
      if (!s.autoAt || r.moved_at > s.autoAt) s.autoAt = r.moved_at
      if (r.moved_at < since) since = r.moved_at
    }
    const p = await db.from('work_order_moves').select('work_order_id, moved_at').in('work_order_id', part).neq('kind', 'auto_roll').gte('moved_at', since)
    if (p.error) {
      if (isMissingTable(p.error)) continue
      throw p.error
    }
    for (const r of (p.data ?? []) as Array<{ work_order_id: string; moved_at: string }>) {
      const s = slot(r.work_order_id)
      if (!s.personAt || r.moved_at > s.personAt) s.personAt = r.moved_at
    }
  }
  return out
}

export type CrewWorkRef = { workOrderId: string; jobId: string; subId: string | null; label: string }

/**
 * Crew work the nightly run already carried over once that is STILL not marked done: scheduled, its last day passed, the job in a
 * rollable state. Job numbers and trade names only. Throws on a lookup error (Today shows "couldn’t load", the bell says so).
 */
export async function loadCrewWorkNotDone(admin: SupabaseClient, orgId: string, today: string, floorIso: string, lookbackDays = 30): Promise<CrewWorkRef[]> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db
    .from('work_orders')
    .select('id, trade, job_id, assigned_sub_id, scheduled_date, install_days')
    .eq('work_order_type', 'install')
    .eq('status', 'scheduled')
    .lt('scheduled_date', today)
    .gte('scheduled_date', addDaysYmd(today, -lookbackDays))
    .not('trade', 'is', null)
    .not('job_id', 'is', null)
    .order('scheduled_date')
    .limit(500)
  if (error) throw error
  const rows = ((data ?? []) as Array<{ id: string; trade: string; job_id: string; assigned_sub_id: string | null; scheduled_date: string; install_days: unknown }>).filter((r) => tradeLastDay(r) < today)
  if (rows.length === 0) return []
  const state = await loadAutoRollState(admin, orgId, rows.map((r) => r.id), floorIso)
  const spent = rows.filter((r) => {
    const s = state.get(r.id)
    return !!s && autoRollSpent(s.autoAt, s.personAt)
  })
  if (spent.length === 0) return []
  const jobById = new Map<string, { id: string; job_number: string | null; status: string | null; cancelled_at: string | null }>()
  for (const part of chunk200(Array.from(new Set(spent.map((r) => r.job_id))))) {
    const j = await db.from('production_jobs').select('id, job_number, status, cancelled_at').in('id', part)
    if (j.error) throw j.error
    for (const r of (j.data ?? []) as Array<{ id: string; job_number: string | null; status: string | null; cancelled_at: string | null }>) jobById.set(r.id, r)
  }
  const trades = await loadOrgTrades(admin, orgId)
  const out: CrewWorkRef[] = []
  for (const r of spent) {
    const j = jobById.get(r.job_id)
    if (!j || !jobAllowsAutoRoll(j)) continue
    out.push({ workOrderId: r.id, jobId: j.id, subId: r.assigned_sub_id, label: `Job ${j.job_number ?? ''}`.trim() + ` · ${tradeLabel(r.trade, trades)}` })
  }
  return out
}
