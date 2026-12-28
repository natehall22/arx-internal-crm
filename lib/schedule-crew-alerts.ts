/**
 * Crew lead heads-up when a PERSON moves crew work (2026-12-22, owner): when a change touches a crew's TODAY or TOMORROW (the
 * work left that crew-day or landed on it), the crew's lead(s) (`crew_members.is_lead`) get a bell row and a push. Called by the
 * writers themselves, after their write landed, with the old and new crew / day they read and wrote (never a client's claim):
 * `assignInstallTrade` (assign route, job page, Schedule boards, AI `schedule_job_crew`), the unassign route, and
 * `applyVisitAction` 'move' / 'assign' (Visits board, Schedule boards, AI `reschedule_visit` / `assign_visit_crew`). Not for the
 * crew's own phone roll or the nightly carry-over (no person moved it).
 *
 * Coalesced: a lead's unread `crew_schedule_moved` row from the last {@link COALESCE_MS} is updated (lines merged, one per work
 * order: the latest wins) instead of a new row, and no second push goes, so drop + drop + undo is one heads-up. A change that
 * puts a work order back where an unread line said it left drops that line (undo = nothing to tell). Channels are the existing
 * ones: `notifications` and `sendPushToUserBackground` (lib/push-apns.ts, lazy-loaded). Text is what the crew already sees on
 * its own page (lot label, else the address); never money, notes or the customer's name. Best effort: never throws.
 * Emergency (2026-12-22): `applyVisitAction` 'time' calls it with no crew / day change when a visit on a crew's TODAY is flagged
 * Emergency ("Emergency: 12 Oak St today", pushed at once, coalesced like the rest); a moved Emergency visit's lines start "Emergency:".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { lotLabel } from '@/lib/properties'
import { orgDb } from '@/lib/supabase/org-db'
import { addDaysYmd, MY_DAY_TOKEN_PREFIX, weekdayOfYmd } from '@/lib/service-plans'

export type CrewChange = {
  workOrderId: string
  fromCrew: string | null
  fromDay: string | null
  toCrew: string | null
  toDay: string | null
  /** An Emergency visit (2026-12-22): lines start "Emergency:". With no crew / day change it is the "booked for today" alert, today only.
   *  Left out = looked up on the work order once the change is known to touch today / tomorrow. */
  emergency?: boolean
}

export const COALESCE_MS = 60_000
export const CREW_ALERT_TYPE = 'crew_schedule_moved'

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayWord = (day: string | null, today: string) => (!day ? 'no day' : day === today ? 'today' : day === addDaysYmd(today, 1) ? 'tomorrow' : WEEKDAY[weekdayOfYmd(day)])

/** Per crew: the line its lead should read about this one change (pure). Empty when today and tomorrow are untouched. */
export function crewLinesFor(c: CrewChange, label: string, today: string): Map<string, string> {
  const out = new Map<string, string>()
  if (c.fromCrew === c.toCrew && c.fromDay === c.toDay) {
    // Nothing moved: only an Emergency flagged on a crew's TODAY is news (never tomorrow or later).
    if (c.emergency && c.toCrew && c.toDay === today) out.set(c.toCrew, `Emergency: ${label} today`)
    return out
  }
  if (c.emergency) label = `Emergency: ${label}`
  const soon = new Set([today, addDaysYmd(today, 1)])
  const leftSoon = c.fromDay !== null && soon.has(c.fromDay)
  const landsSoon = c.toDay !== null && soon.has(c.toDay)
  if (!leftSoon && !landsSoon) return out
  if (c.fromCrew && c.fromCrew !== c.toCrew) {
    if (leftSoon) out.set(c.fromCrew, `${label} is off your ${dayWord(c.fromDay, today)}`)
  } else if (c.fromCrew) out.set(c.fromCrew, `${label} moved to ${dayWord(c.toDay, today)}`)
  if (c.toCrew && c.toCrew !== c.fromCrew && landsSoon) out.set(c.toCrew, `${label} added for ${dayWord(c.toDay, today)}`)
  return out
}

export type AlertLines = Record<string, { line: string; fromCrew: string | null; fromDay: string | null }>

/**
 * Merge one work order's change into a lead's unread lines (keyed by work order id). The first change in the window keeps where the
 * work STARTED; a later change that puts it back there (an undo) removes the line, so a reverted change leaves nothing.
 */
export function mergeLines(prev: AlertLines, c: CrewChange, line: string | null): AlertLines {
  const next = { ...prev }
  const start = next[c.workOrderId] ?? { line: '', fromCrew: c.fromCrew, fromDay: c.fromDay }
  const moved = c.fromCrew !== c.toCrew || c.fromDay !== c.toDay
  if (moved && c.toCrew === start.fromCrew && c.toDay === start.fromDay) delete next[c.workOrderId]
  else if (line) next[c.workOrderId] = { ...start, line }
  return next
}

/** One bell title + body for a lead's lines (a batch is one summary). */
export function alertText(lines: readonly string[]): { title: string; body: string } {
  if (lines.length === 1) return { title: 'Schedule change', body: lines[0] }
  return { title: `${lines.length} schedule changes`, body: lines.slice(0, 4).join(' · ') + (lines.length > 4 ? ' · …' : '') }
}

export async function labelOfWork(admin: SupabaseClient, orgId: string, workOrderId: string): Promise<string> {
  const db = orgDb(admin, orgId)
  const { data: wo } = await db.from('work_orders').select('job_id, property_id, service_plan_id').eq('id', workOrderId).maybeSingle()
  const r = wo as { job_id: string | null; property_id: string | null; service_plan_id: string | null } | null
  if (!r) return 'A stop'
  let propertyId = r.property_id
  let address: string | null = null
  if (r.job_id) {
    const { data: job } = await db.from('production_jobs').select('address_text, property_id').eq('id', r.job_id).maybeSingle()
    address = (job as { address_text?: string | null } | null)?.address_text ?? null
    propertyId = propertyId ?? (job as { property_id?: string | null } | null)?.property_id ?? null
  }
  if (!propertyId && r.service_plan_id) {
    const { data: plan } = await db.from('service_plans').select('property_id').eq('id', r.service_plan_id).maybeSingle()
    propertyId = (plan as { property_id?: string | null } | null)?.property_id ?? null
  }
  if (propertyId) {
    const { data: p } = await db.from('properties').select('address_text, community, lot').eq('id', propertyId).maybeSingle()
    const prop = p as { address_text?: string | null; community?: string | null; lot?: string | null } | null
    // Lot first, the same words as the Schedule's cards ("Lot 18 · Golden").
    if (prop?.lot) return lotLabel(prop) ?? 'A stop'
    address = prop?.address_text ?? address
  }
  return address ?? 'A stop'
}

/** Tell the leads of the crews a person's change touched (today / tomorrow only). Never throws; never blocks the change. */
export async function notifyCrewLeads(admin: SupabaseClient, orgId: string, actorId: string | null, change: CrewChange, now: Date = new Date()): Promise<{ sent: number }> {
  try {
    if (!actorId) return { sent: 0 }
    const { loadOrgTimeZone } = await import('@/lib/cron-orgs')
    const { ymdInZone } = await import('@/lib/service-plans')
    const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
    // Cheap test first: nothing on today / tomorrow means no reads at all.
    if (!crewLinesFor(change, 'x', today).size) return { sent: 0 }
    if (change.emergency === undefined) {
      // A moved Emergency visit says so (display read: before the migration, or on a failed read, it is an ordinary line).
      const { loadVisitTimes } = await import('@/lib/visit-window-db')
      change = { ...change, emergency: (await loadVisitTimes(admin, orgId, [change.workOrderId])).by.get(change.workOrderId)?.emergency === true }
    }
    const label = await labelOfWork(admin, orgId, change.workOrderId)
    const perCrew = crewLinesFor(change, label, today)
    const db = orgDb(admin, orgId)
    const crewIds = Array.from(perCrew.keys())
    const { data: members, error } = await db.from('crew_members').select('sub_id, user_id, is_lead').in('sub_id', crewIds).eq('is_lead', true)
    if (error) return { sent: 0 }
    let sent = 0
    for (const m of (members ?? []) as Array<{ sub_id: string; user_id: string }>) {
      if (m.user_id === actorId) continue
      const line = perCrew.get(m.sub_id) ?? null
      const link = `/crew/day/${MY_DAY_TOKEN_PREFIX}${m.sub_id}`
      const since = new Date(now.getTime() - COALESCE_MS).toISOString()
      const { data: open } = await db
        .from('notifications')
        .select('id, data')
        .eq('recipient_user_id', m.user_id)
        .eq('type', CREW_ALERT_TYPE)
        .is('read_at', null)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      const existing = open as { id: string; data: { sub_id?: string; lines?: AlertLines } | null } | null
      if (existing && existing.data?.sub_id === m.sub_id) {
        const lines = mergeLines(existing.data?.lines ?? {}, change, line)
        const { title, body } = alertText(Object.values(lines).map((l) => l.line))
        // Coalesced: the same bell row is updated, and no second push goes inside the window.
        if (!Object.keys(lines).length) await db.from('notifications').update({ title: 'Schedule change', body: 'A change was undone. Your day is as it was.', data: { sub_id: m.sub_id, lines } }).eq('id', existing.id).eq('recipient_user_id', m.user_id)
        else await db.from('notifications').update({ title, body: body.slice(0, 200), data: { sub_id: m.sub_id, lines } }).eq('id', existing.id).eq('recipient_user_id', m.user_id)
        continue
      }
      if (!line) continue
      const lines: AlertLines = { [change.workOrderId]: { line, fromCrew: change.fromCrew, fromDay: change.fromDay } }
      const { title, body } = alertText([line])
      const { error: insErr } = await db.from('notifications').insert({ recipient_user_id: m.user_id, actor_user_id: actorId, type: CREW_ALERT_TYPE, title, body: body.slice(0, 200), link_url: link, data: { sub_id: m.sub_id, lines } })
      if (insErr) {
        console.error('[crew alerts] bell failed', insErr)
        continue
      }
      const { sendPushToUserBackground } = await import('@/lib/push-apns')
      sendPushToUserBackground(m.user_id, title, body.slice(0, 140), { type: CREW_ALERT_TYPE, url: link })
      sent++
    }
    return { sent }
  } catch (e) {
    console.error('[crew alerts] failed', e)
    return { sent: 0 }
  }
}
