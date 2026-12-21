/**
 * How full a wash day is for the soft wash sub (server only). ONE counting rule, used for the days a rep may offer
 * (`softWashBookedCounts`) and for the re-check when the customer signs (`softWashDayHasRoom`).
 *
 * A day's load = the sub's live service visits that day (not cancelled / skipped) plus soft wash visits on no crew yet — or, with NO sub
 * picked (owner, 2026-12-20), every live visit of a soft wash plan that day, assigned or not (`softWashPlanVisits`) — plus every soft wash quote line for that day that
 * has no plan yet and whose quote is still live: SIGNED (an approval row, or status accepted) or OPEN and
 * not past its hold (`proposals.expires_at`, set to sale time + 24 h by the sale; the link ends then too). A soft wash quote is known by
 * its key (`estimate_source_key` 'softwash:…'), never by its plan template.
 *
 * Signing re-check without a lock: every live quote of the day is ranked (signed first, then open ones by when they were made, then id).
 * A signature passes only while the visits + the signed others + the OPEN quotes made BEFORE it are fewer than the day's limit. The order
 * is a fixed total order over rows that already exist, so two signatures for the last slot cannot both pass, whichever lands first.
 * Any read error THROWS: callers refuse rather than guess.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import { SERVICE_VISIT_TYPE, addDaysYmd } from '@/lib/service-plans'
import { SOFT_WASH_HOLD_MS, SOFT_WASH_KEY_PREFIX } from '@/lib/soft-wash'
import { orgDb } from '@/lib/supabase/org-db'

export type SoftWashDayEntry = { proposalId: string; lineId: string; createdAt: string; signed: boolean }
export type SoftWashDayLoad = { visits: number; entries: SoftWashDayEntry[] }

const LIVE_STATUSES = ['draft', 'sent', 'viewed', 'accepted']
/** A wash day is at most 41 days after its sale; read quotes made a little earlier than that. */
const SALE_LOOKBACK_DAYS = 45
/** With no sub: soft wash plans sold up to this long before the window (room for a visit moved later than its first day). */
const PLAN_LOOKBACK_DAYS = 120

export async function loadSoftWashDayLoads(admin: SupabaseClient, orgId: string, sub: { subId: string | null }, from: string, to: string, now = new Date()): Promise<Map<string, SoftWashDayLoad>> {
  const db = orgDb(admin, orgId)
  const out = new Map<string, SoftWashDayLoad>()
  const day = (d: string) => {
    let v = out.get(d)
    if (!v) out.set(d, (v = { visits: 0, entries: [] }))
    return v
  }

  // 1. Soft wash quotes that may hold a day in the window.
  const { data: props, error: pErr } = await db
    .from('proposals')
    .select('id, status, created_at, expires_at')
    .like('estimate_source_key', `${SOFT_WASH_KEY_PREFIX}%`)
    .in('status', LIVE_STATUSES)
    .gte('created_at', new Date(Date.parse(`${addDaysYmd(from, -SALE_LOOKBACK_DAYS)}T00:00:00Z`)).toISOString())
  if (pErr) throw new Error(`soft wash: quotes: ${pErr.message}`)
  const rows = (props ?? []) as Array<{ id: string; status: string; created_at: string; expires_at: string | null }>
  const signed = new Set<string>()
  for (const part of await Promise.all(chunks(rows.map((r) => r.id)).map((ids) => db.from('quote_approvals').select('proposal_id').in('proposal_id', ids)))) {
    if (part.error) throw new Error(`soft wash: approvals: ${part.error.message}`)
    for (const a of (part.data ?? []) as Array<{ proposal_id: string }>) signed.add(a.proposal_id)
  }
  const live = new Map<string, { createdAt: string; signed: boolean }>()
  for (const r of rows) {
    const isSigned = signed.has(r.id) || r.status === 'accepted'
    const holdEnds = r.expires_at ? Date.parse(r.expires_at) : Date.parse(r.created_at) + SOFT_WASH_HOLD_MS
    if (isSigned || holdEnds > now.getTime()) live.set(r.id, { createdAt: r.created_at, signed: isSigned })
  }

  // 2. Their lines in the window.
  const lineIds = new Set<string>()
  for (const part of await Promise.all(
    chunks(Array.from(live.keys())).map((ids) =>
      db.from('proposal_line_items').select('id, proposal_id, plan_start_date').in('proposal_id', ids).not('service_plan_template_id', 'is', null).gte('plan_start_date', from).lte('plan_start_date', to)
    )
  )) {
    if (part.error) throw new Error(`soft wash: quote lines: ${part.error.message}`)
    for (const l of (part.data ?? []) as Array<{ id: string; proposal_id: string; plan_start_date: string }>) {
      const p = live.get(l.proposal_id)
      if (!p) continue
      lineIds.add(l.id)
      day(l.plan_start_date.slice(0, 10)).entries.push({ proposalId: l.proposal_id, lineId: l.id, createdAt: p.createdAt, signed: p.signed })
    }
  }

  // 3. A signed line whose plan already exists is counted by its VISIT (moved, cancelled or skipped visits then count as they are now),
  //    not as a line. Then the sub's live visits that day.
  const planned = new Set<string>()
  for (const part of await Promise.all(chunks(Array.from(lineIds)).map((ids) => db.from('service_plans').select('quote_line_id').in('quote_line_id', ids)))) {
    if (part.error) throw new Error(`soft wash: plans: ${part.error.message}`)
    for (const p of (part.data ?? []) as Array<{ quote_line_id: string | null }>) if (p.quote_line_id) planned.add(p.quote_line_id)
  }
  for (const v of Array.from(out.values())) v.entries = v.entries.filter((e) => !planned.has(e.lineId))
  if (!sub.subId) {
    for (const v of await softWashPlanVisits(admin, orgId, from, to)) day(v.day).visits++
    return out
  }
  // With a sub: their visits, plus soft wash visits still on no crew (left over from before the sub was picked) — those are theirs to do.
  for (const v of await softWashPlanVisits(admin, orgId, from, to, { crew: null })) day(v.day).visits++
  const { data: visits, error: vErr } = await db
    .from('work_orders')
    .select('scheduled_date, status')
    .eq('work_order_type', SERVICE_VISIT_TYPE)
    .eq('assigned_sub_id', sub.subId)
    .gte('scheduled_date', from)
    .lte('scheduled_date', to)
  if (vErr) throw new Error(`soft wash: visits: ${vErr.message}`)
  for (const v of (visits ?? []) as Array<{ scheduled_date: string | null; status: string | null }>) {
    if (v.scheduled_date && v.status !== 'cancelled' && v.status !== 'skipped') day(v.scheduled_date.slice(0, 10)).visits++
  }
  return out
}

/** The plans made from a door soft wash quote (plan ← its quote line ← a 'softwash:' quote; the key, never the template), sold since `sinceYmd`. Read errors throw. */
export async function softWashPlanIds(admin: SupabaseClient, orgId: string, sinceYmd: string): Promise<string[]> {
  const db = orgDb(admin, orgId)
  const { data: props, error } = await db
    .from('proposals')
    .select('id')
    .like('estimate_source_key', `${SOFT_WASH_KEY_PREFIX}%`)
    .gte('created_at', new Date(Date.parse(`${sinceYmd}T00:00:00Z`)).toISOString())
  if (error) throw new Error(`soft wash: sold quotes: ${error.message}`)
  const lineIds: string[] = []
  for (const part of await Promise.all(chunks(((props ?? []) as Array<{ id: string }>).map((p) => p.id)).map((ids) => db.from('proposal_line_items').select('id').in('proposal_id', ids).not('service_plan_template_id', 'is', null)))) {
    if (part.error) throw new Error(`soft wash: sold lines: ${part.error.message}`)
    for (const l of (part.data ?? []) as Array<{ id: string }>) lineIds.push(l.id)
  }
  const planIds: string[] = []
  for (const part of await Promise.all(chunks(lineIds).map((ids) => db.from('service_plans').select('id').in('quote_line_id', ids)))) {
    if (part.error) throw new Error(`soft wash: sold plans: ${part.error.message}`)
    for (const p of (part.data ?? []) as Array<{ id: string }>) planIds.push(p.id)
  }
  return planIds
}

/**
 * Live visits (not cancelled / skipped) of soft wash plans in the window: id, day, status. `crew`: null = only those on no crew yet,
 * an id = only that crew's, left out = any crew. Read errors throw.
 */
export async function softWashPlanVisits(admin: SupabaseClient, orgId: string, from: string, to: string, opts: { crew?: string | null } = {}): Promise<Array<{ id: string; day: string; status: string }>> {
  const db = orgDb(admin, orgId)
  const planIds = await softWashPlanIds(admin, orgId, addDaysYmd(from, -PLAN_LOOKBACK_DAYS))
  const out: Array<{ id: string; day: string; status: string }> = []
  for (const part of await Promise.all(
    chunks(planIds).map((ids) => {
      let q = db.from('work_orders').select('id, scheduled_date, status').eq('work_order_type', SERVICE_VISIT_TYPE).in('service_plan_id', ids).gte('scheduled_date', from).lte('scheduled_date', to)
      if (opts.crew === null) q = q.is('assigned_sub_id', null)
      else if (typeof opts.crew === 'string') q = q.eq('assigned_sub_id', opts.crew)
      return q
    })
  )) {
    if (part.error) throw new Error(`soft wash: plan visits: ${part.error.message}`)
    for (const v of (part.data ?? []) as Array<{ id: string; scheduled_date: string | null; status: string | null }>) {
      if (v.scheduled_date && v.status !== 'cancelled' && v.status !== 'skipped') out.push({ id: v.id, day: v.scheduled_date.slice(0, 10), status: String(v.status) })
    }
  }
  return out
}

/** Washes booked or held per day (the open-days count). */
export async function softWashBookedCounts(admin: SupabaseClient, orgId: string, s: { subId: string | null }, from: string, to: string, now = new Date()): Promise<Map<string, number>> {
  const loads = await loadSoftWashDayLoads(admin, orgId, s, from, to, now)
  return new Map(Array.from(loads, ([d, l]) => [d, l.visits + l.entries.length]))
}

/** May this soft wash quote be signed for `day`? (the ranking rule above). False when the quote no longer holds the day. */
export async function softWashDayHasRoom(admin: SupabaseClient, orgId: string, s: { subId: string | null; maxPerDay: number }, day: string, proposalId: string, now = new Date()): Promise<boolean> {
  const load = (await loadSoftWashDayLoads(admin, orgId, s, day, day, now)).get(day) ?? { visits: 0, entries: [] }
  const self = load.entries.find((e) => e.proposalId === proposalId)
  if (!self) return false
  const ahead = load.entries.filter((e) => e.proposalId !== proposalId && (e.signed || e.createdAt < self.createdAt || (e.createdAt === self.createdAt && e.proposalId < proposalId))).length
  return load.visits + ahead < s.maxPerDay
}
