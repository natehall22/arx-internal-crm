/**
 * Crew lead heads-up after the office moves work on the Schedule (Day / Week / Month board): when a move touches a crew's
 * TODAY or TOMORROW (it left that crew-day or landed on it), the crew's lead(s) get ONE bell row and ONE push per batch
 * ("Golden · Lot 18 moved to Thu" or "3 stops changed for today / tomorrow"). Channels are the existing ones: the
 * `notifications` bell and `sendPushToUserBackground` (lib/push-apns.ts). Recipients = `crew_members.is_lead` of the crews
 * involved. The rows are read again here AFTER the move (the truth), and only this company's work orders and crews count.
 * Nothing is sent about a move that leaves today and tomorrow alone. Text is what the crew already sees on its own page
 * (a lot label, else the address); never money, notes or the customer's name.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { addDaysYmd, MY_DAY_TOKEN_PREFIX, weekdayOfYmd } from '@/lib/service-plans'

export type MovedFrom = { workOrderId: string; fromCrew: string | null; fromDay: string | null }
export type MovedNow = { id: string; crew: string | null; day: string | null; label: string }

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayWord = (day: string | null, today: string) => (!day ? 'no day' : day === today ? 'today' : day === addDaysYmd(today, 1) ? 'tomorrow' : WEEKDAY[weekdayOfYmd(day)])

/** Per crew: the lines its lead should read. Pure. */
export function crewAlerts(moves: readonly MovedFrom[], now: readonly MovedNow[], today: string): Map<string, string[]> {
  const soon = new Set([today, addDaysYmd(today, 1)])
  const byId = new Map(now.map((n) => [n.id, n]))
  const out = new Map<string, string[]>()
  const add = (crew: string | null, line: string) => {
    if (!crew) return
    out.set(crew, Array.from(new Set([...(out.get(crew) ?? []), line])))
  }
  for (const m of moves) {
    const n = byId.get(m.workOrderId)
    if (!n) continue
    if (m.fromCrew === n.crew && m.fromDay === n.day) continue
    const leftSoon = m.fromDay !== null && soon.has(m.fromDay)
    const landsSoon = n.day !== null && soon.has(n.day)
    if (!leftSoon && !landsSoon) continue
    if (m.fromCrew && m.fromCrew !== n.crew) {
      if (leftSoon) add(m.fromCrew, `${n.label} is off your ${dayWord(m.fromDay, today)}`)
    } else if (m.fromCrew) add(m.fromCrew, `${n.label} moved to ${dayWord(n.day, today)}`)
    if (n.crew && n.crew !== m.fromCrew && landsSoon) add(n.crew, `${n.label} added for ${dayWord(n.day, today)}`)
  }
  return out
}

/** One bell title + body for a crew's lines (a batch is one summary). */
export function alertText(lines: readonly string[]): { title: string; body: string } {
  if (lines.length === 1) return { title: 'Schedule change', body: lines[0] }
  return { title: `${lines.length} schedule changes`, body: lines.slice(0, 4).join(' · ') + (lines.length > 4 ? ' · …' : '') }
}

/** Reads the moved rows (this company only) and sends the heads-ups. Best effort: never throws into the caller. */
export async function sendCrewMoveAlerts(admin: SupabaseClient, orgId: string, actorId: string, moves: readonly MovedFrom[], today: string): Promise<{ sent: number }> {
  try {
    const db = orgDb(admin, orgId)
    const ids = Array.from(new Set(moves.map((m) => m.workOrderId))).slice(0, 100)
    if (!ids.length) return { sent: 0 }
    const { data: rows, error } = await db.from('work_orders').select('id, assigned_sub_id, scheduled_date, status, job_id, property_id, service_plan_id').in('id', ids)
    if (error || !rows?.length) return { sent: 0 }
    type Row = { id: string; assigned_sub_id: string | null; scheduled_date: string | null; status: string; job_id: string | null; property_id: string | null; service_plan_id: string | null }
    const list = rows as Row[]
    const jobIds = Array.from(new Set(list.map((r) => r.job_id).filter((x): x is string => !!x)))
    const planIds = Array.from(new Set(list.map((r) => r.service_plan_id).filter((x): x is string => !!x)))
    const [jobs, plans] = await Promise.all([
      jobIds.length ? db.from('production_jobs').select('id, address_text, property_id').in('id', jobIds) : Promise.resolve({ data: [] as unknown[] }),
      planIds.length ? db.from('service_plans').select('id, property_id').in('id', planIds) : Promise.resolve({ data: [] as unknown[] }),
    ])
    const jobById = new Map(((jobs.data ?? []) as Array<{ id: string; address_text: string | null; property_id: string | null }>).map((j) => [j.id, j]))
    const planById = new Map(((plans.data ?? []) as Array<{ id: string; property_id: string | null }>).map((p) => [p.id, p]))
    const propOf = (r: Row) => r.property_id ?? (r.job_id ? jobById.get(r.job_id)?.property_id : null) ?? (r.service_plan_id ? planById.get(r.service_plan_id)?.property_id : null) ?? null
    const propIds = Array.from(new Set(list.map(propOf).filter((x): x is string => !!x)))
    const props = propIds.length ? ((await db.from('properties').select('id, community, lot, address_text').in('id', propIds)).data ?? []) : []
    const propById = new Map((props as Array<{ id: string; community: string | null; lot: string | null; address_text: string | null }>).map((p) => [p.id, p]))
    const now: MovedNow[] = list
      .filter((r) => r.status !== 'cancelled')
      .map((r) => {
        const p = propOf(r) ? propById.get(propOf(r) as string) : undefined
        const lot = p?.lot ? [p.community, `Lot ${p.lot}`].filter(Boolean).join(' · ') : null
        return { id: r.id, crew: r.assigned_sub_id, day: r.scheduled_date, label: lot ?? p?.address_text ?? (r.job_id ? jobById.get(r.job_id)?.address_text : null) ?? 'A stop' }
      })
    const perCrew = crewAlerts(moves, now, today)
    if (!perCrew.size) return { sent: 0 }
    // Only crews of THIS company (a crew id from the request is never trusted on its own).
    const crewIds = Array.from(perCrew.keys())
    const [{ data: crews }, { data: members }] = await Promise.all([
      db.from('sub_contractors').select('id').in('id', crewIds),
      db.from('crew_members').select('sub_id, user_id, is_lead').in('sub_id', crewIds).eq('is_lead', true),
    ])
    const ours = new Set(((crews ?? []) as Array<{ id: string }>).map((c) => c.id))
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    let sent = 0
    for (const m of (members ?? []) as Array<{ sub_id: string; user_id: string }>) {
      const lines = perCrew.get(m.sub_id)
      if (!lines || !ours.has(m.sub_id) || m.user_id === actorId) continue
      const { title, body } = alertText(lines)
      const link = `/crew/day/${MY_DAY_TOKEN_PREFIX}${m.sub_id}`
      const { error: insErr } = await db.from('notifications').insert({ recipient_user_id: m.user_id, actor_user_id: actorId, type: 'crew_schedule_moved', title, body: body.slice(0, 200), link_url: link, data: { sub_id: m.sub_id } })
      if (insErr) console.error('[crew alerts] bell failed', insErr)
      sendPushToUserBackground(m.user_id, title, body.slice(0, 140), { type: 'crew_schedule_moved', url: link })
      sent++
    }
    return { sent }
  } catch (e) {
    console.error('[crew alerts] failed', e)
    return { sent: 0 }
  }
}
