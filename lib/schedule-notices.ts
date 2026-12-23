/**
 * THE one notify function for every schedule change (2026-12-22, owner: "a drag must never send a text or email
 * immediately"). Every writer (assignInstallTrade — so the board, the job page, a crew's phone roll and the nightly auto-roll —
 * the unassign route / "Take off schedule", the visit actions) calls `notifyScheduleChange`, whoever or whatever made the change
 * (2026-12-23 review: crew rolls and auto-roll used to skip it).
 *
 *   - App push / bell: batched per person. Sent by `/api/cron/schedule-notices` once nothing of theirs changed for the company's
 *     delay; a push only when the work is today or within the company's window (default 7 days), else the bell alone.
 *   - Texts and emails to crews without the app: never automatic (lib/schedule-send.ts, the "Send schedule" button).
 *   - `schedule_notices` holds what each crew was last told per work order, one row per channel. Back to that = the row goes: Undo
 *     sends nothing.
 *   - An Emergency keeps the owner's rule: told at once (lib/schedule-crew-alerts.ts).
 *   - Table not there yet (migration 202612230200 not applied) or a failed read: `{ ready: false }`, the crew lead alert goes at
 *     once and the caller sends the calendar's own invite email (INSTALL_SEND_UPDATES), exactly as before this change, so nobody
 *     goes un-told. `{ ready: true }` = the batched notices have it; the caller updates the calendar quietly.
 * Customers are never messaged from here.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { inPushQuietHours } from '@/lib/crew-day'
import { loadOrgScheduleNoticeSettings } from '@/lib/crew-day-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { installDaysOrDefault } from '@/lib/job-trades'
import { notifyCrewLeads, type CrewChange } from '@/lib/schedule-crew-alerts'
import { addDaysYmd, weekdayOfYmd, ymdInZone } from '@/lib/service-plans'
import { supportBlocksSend } from '@/lib/support/send-guard'
import { orgDb } from '@/lib/supabase/org-db'
import { hourInZone } from '@/lib/customer-messages'

export const NOTICE_TYPE = 'crew_schedule_moved'
export type Channel = 'push' | 'send'

export type ScheduleChange = CrewChange & {
  fromDays?: number | string | null
  toDays?: number | string | null
  /** The crew link the crew leaving had. */
  fromToken?: string | null
  /** A crew's own change (phone-link roll): that crew is not queued a "Send schedule" text / email about it. */
  bySubId?: string | null
}

/** ready = the batched notices took it (calendar may update quietly); false = the old way (calendar invite email + lead alert). */
export type NoticeOutcome = { ready: boolean }

const missingTable = (code: string | undefined) => code === '42P01' || code === 'PGRST205'

export type NoticeRow = {
  work_order_id: string
  sub_id: string
  channel: Channel
  /** null = no person (crew roll, auto-roll). */
  actor_id: string | null
  told_day: string | null
  told_days: number | string | null
  told_token: string | null
  updated_at: string
}

export const NOTICE_COLUMNS = 'work_order_id, sub_id, channel, actor_id, told_day, told_days, told_token, updated_at'

/** A crew's view of one work order: the day (null = not theirs / not booked) and length. */
export type CrewView = { day: string | null; days: number | null }

export const sameView = (a: CrewView, b: CrewView) => a.day === b.day && (!a.day || a.days === b.days)
export const toldView = (r: NoticeRow): CrewView => ({ day: r.told_day, days: r.told_day ? installDaysOrDefault(r.told_days) : null })
const viewOf = (crew: string, on: string | null, day: string | null, days: number | string | null | undefined): CrewView =>
  on === crew && day ? { day, days: installDaysOrDefault(days) } : { day: null, days: null }

/**
 * The one call every writer makes after its write landed, with the old and new values it read and wrote. Never throws.
 * `actorId` null = no person (a crew's phone roll, the nightly auto-roll): still queued, so app crews get the batched push and
 * crews without the app get a "Send schedule" entry.
 */
export async function notifyScheduleChange(admin: SupabaseClient, orgId: string, actorId: string | null, change: ScheduleChange, now: Date = new Date()): Promise<NoticeOutcome> {
  try {
    const moved = change.fromCrew !== change.toCrew || change.fromDay !== change.toDay || (!!change.toDay && change.toDays != null && installDaysOrDefault(change.fromDays) !== installDaysOrDefault(change.toDays))
    const db = orgDb(admin, orgId)
    const { data, error } = await db.from('schedule_notices').select(NOTICE_COLUMNS).eq('work_order_id', change.workOrderId)
    if (error) {
      // Before the migration (or a failed read): the old way. The caller's calendar invite email tells the crew.
      if (!missingTable(error.code)) console.error('[schedule notices] read failed; telling crews the old way', error)
      if (moved || change.emergency) await notifyCrewLeads(admin, orgId, actorId, change, now)
      return { ready: false }
    }
    // Flagged Emergency with nothing moved: told at once.
    if (!moved) {
      if (change.emergency) await notifyCrewLeads(admin, orgId, actorId, change, now)
      return { ready: true }
    }
    if (await supportBlocksSend('schedule_notice', { orgId })) return { ready: true }
    const rows = (data ?? []) as NoticeRow[]

    const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
    let emergency = false
    if (change.fromDay === today || change.toDay === today) {
      const { loadVisitTimes } = await import('@/lib/visit-window-db')
      emergency = (await loadVisitTimes(admin, orgId, [change.workOrderId])).by.get(change.workOrderId)?.emergency === true
      if (emergency) await notifyCrewLeads(admin, orgId, actorId, { ...change, emergency: true }, now)
    }

    for (const crew of Array.from(new Set([change.fromCrew, change.toCrew]))) {
      if (!crew) continue
      for (const channel of emergency ? (['send'] as const) : (['push', 'send'] as const)) {
        // The crew that rolled its own stop knows. No text / email to it; no push either when the tap came from the crew's shared
        // link (we can't tell which member tapped). A signed-in member is the actor, and only they are skipped (flush).
        if (crew === change.bySubId && (channel === 'send' || !actorId)) continue
        const waiting = rows.find((r) => r.sub_id === crew && r.channel === channel)
        const told = waiting ? toldView(waiting) : viewOf(crew, change.fromCrew, change.fromDay, change.fromDays)
        const next = viewOf(crew, change.toCrew, change.toDay, change.toDays ?? change.fromDays)
        if (sameView(told, next)) {
          if (waiting) await db.from('schedule_notices').delete().eq('work_order_id', change.workOrderId).eq('sub_id', crew).eq('channel', channel)
          continue
        }
        const token = waiting ? waiting.told_token : crew === change.fromCrew ? (change.fromToken ?? null) : null
        const { error: writeError } = await db.from('schedule_notices').upsert(
          { work_order_id: change.workOrderId, sub_id: crew, channel, actor_id: actorId, told_day: told.day, told_days: told.days, told_token: token, updated_at: now.toISOString() },
          { onConflict: 'org_id,work_order_id,sub_id,channel' }
        )
        if (writeError) console.error('[schedule notices] could not queue', writeError)
      }
    }
    return { ready: true }
  } catch (e) {
    console.error('[schedule notices] failed', e)
    return { ready: false }
  }
}

/** Are the notice tables there (migration 202612230200)? Unknown (any other read error) counts as there: the board says nothing new. */
export async function scheduleNoticesReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { error } = await orgDb(admin, orgId).from('schedule_notices').select('work_order_id').limit(1)
    return !(error && missingTable(error.code))
  } catch {
    return true
  }
}

/** The crew link a crew still holds for this work (so putting it back keeps their link good). */
export async function heldCrewToken(admin: SupabaseClient, orgId: string, workOrderId: string, subId: string): Promise<string | null> {
  try {
    const { data, error } = await orgDb(admin, orgId).from('schedule_notices').select('told_token').eq('work_order_id', workOrderId).eq('sub_id', subId).not('told_token', 'is', null).limit(1).maybeSingle()
    return error ? null : ((data as { told_token?: string | null } | null)?.told_token ?? null)
  } catch {
    return null
  }
}

/** Where each work order is now, as this crew would see it. */
export async function currentViews(admin: SupabaseClient, orgId: string, rows: NoticeRow[]): Promise<(r: NoticeRow) => CrewView> {
  const ids = Array.from(new Set(rows.map((r) => r.work_order_id)))
  const { data, error } = await orgDb(admin, orgId).from('work_orders').select('id, assigned_sub_id, scheduled_date, install_days, status').in('id', ids)
  if (error) throw new Error(error.message)
  const by = new Map(((data ?? []) as Array<{ id: string; assigned_sub_id: string | null; scheduled_date: string | null; install_days: unknown; status: string | null }>).map((w) => [w.id, w]))
  return (r) => {
    const w = by.get(r.work_order_id)
    return !w || w.status === 'cancelled' ? { day: null, days: null } : viewOf(r.sub_id, w.assigned_sub_id, w.scheduled_date, w.install_days as number | null)
  }
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const dayName = (day: string) => `${WEEKDAY[weekdayOfYmd(day)]} ${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`

/** One plain line about what changed for the crew. */
export function changeLine(label: string, told: CrewView, next: CrewView): string {
  if (!told.day && next.day) return `Added: ${label}, ${dayName(next.day)}`
  if (told.day && !next.day) return `Removed: ${label}, ${dayName(told.day)}`
  if (told.day !== next.day) return `Moved: ${label}, ${dayName(told.day!)} to ${dayName(next.day!)}`
  return `Length changed: ${label}, ${dayName(next.day!)}, now ${next.days} day${next.days === 1 ? '' : 's'}`
}

export const jobsWord = (n: number) => `${n} job${n === 1 ? '' : 's'}`

/** One audit row per send (`schedule_sends`). False = already claimed (the daily overview) or not written. */
export async function recordSend(admin: SupabaseClient, orgId: string, row: { kind: 'push' | 'daily' | 'email' | 'text'; recipient_user_id?: string | null; sub_id?: string | null; sent_to?: string | null; summary: string; sent_by?: string | null; on_date: string }): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('schedule_sends').insert(row)
  if (error && error.code !== '23505') console.error('[schedule notices] send not recorded', error)
  return !error
}

async function bell(admin: SupabaseClient, orgId: string, userId: string, actorId: string | null, title: string, body: string, subId: string, push: boolean): Promise<void> {
  const url = `/crew/day/mine-${subId}`
  const { error } = await orgDb(admin, orgId).from('notifications').insert({ recipient_user_id: userId, actor_user_id: actorId, type: NOTICE_TYPE, title, body: body.slice(0, 200), link_url: url, data: { sub_id: subId } })
  if (error) console.error('[schedule notices] bell failed', error)
  if (!push) return
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  sendPushToUserBackground(userId, title, body.slice(0, 140), { type: NOTICE_TYPE, url })
}

/** Send one company's due app notices: one bell (and at most one push) per person for everything waiting on them. */
export async function flushSchedulePush(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<{ sent: number }> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('schedule_notices').select(NOTICE_COLUMNS).eq('channel', 'push').limit(1000)
  if (error) {
    if (missingTable(error.code)) return { sent: 0 } // before the migration nothing waits
    throw new Error(error.message)
  }
  const rows = (data ?? []) as NoticeRow[]
  if (!rows.length) return { sent: 0 }
  const { delayMinutes, windowDays, quietStart, quietEnd } = await loadOrgScheduleNoticeSettings(admin, orgId)
  // Quiet hours (default 9pm–6am company time): nothing goes out; the rows wait and fold into the daily overview.
  if (inPushQuietHours(hourInZone(now, await loadOrgTimeZone(admin, orgId)), quietStart, quietEnd)) return { sent: 0 }
  const cutoff = now.getTime() - delayMinutes * 60_000
  const { data: members, error: memberError } = await db.from('crew_members').select('sub_id, user_id').in('sub_id', Array.from(new Set(rows.map((r) => r.sub_id))))
  if (memberError) throw new Error(memberError.message)
  const crewsOf = new Map<string, Set<string>>()
  for (const m of (members ?? []) as Array<{ sub_id: string; user_id: string | null }>) {
    if (m.user_id) crewsOf.set(m.user_id, (crewsOf.get(m.user_id) ?? new Set()).add(m.sub_id))
  }
  // A person waits until everything of theirs is quiet; a crew waits for all its people.
  const busyCrew = new Set(rows.filter((r) => Date.parse(r.updated_at) > cutoff).map((r) => r.sub_id))
  crewsOf.forEach((crews) => {
    if (Array.from(crews).some((c) => busyCrew.has(c))) crews.forEach((c) => busyCrew.add(c))
  })
  const due = rows.filter((r) => !busyCrew.has(r.sub_id))
  if (!due.length) return { sent: 0 }
  const view = await currentViews(admin, orgId, due)
  // Claim by deleting as read, so a change or a second run never sends twice.
  const claimed: NoticeRow[] = []
  for (const r of due) {
    const { data: gone } = await db.from('schedule_notices').delete().eq('work_order_id', r.work_order_id).eq('sub_id', r.sub_id).eq('channel', 'push').eq('updated_at', r.updated_at).select('work_order_id')
    if ((gone as unknown[] | null)?.length) claimed.push(r)
  }
  const changed = claimed.filter((r) => !sameView(toldView(r), view(r)))
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const last = addDaysYmd(today, windowDays)
  const soon = (day: string | null) => !!day && day >= today && day <= last
  let sent = 0
  for (const [userId, crews] of Array.from(crewsOf)) {
    const mine = changed.filter((r) => crews.has(r.sub_id) && r.actor_id !== userId)
    if (!mine.length) continue
    const jobs = new Set(mine.map((r) => r.work_order_id)).size
    const push = mine.some((r) => soon(toldView(r).day) || soon(view(r).day))
    const body = `${jobsWord(jobs)} ${mine.every((r) => toldView(r).day && view(r).day) ? 'moved' : 'changed'}.`
    await bell(admin, orgId, userId, mine[0].actor_id, 'Your schedule changed', body, mine[0].sub_id, push)
    await recordSend(admin, orgId, { kind: 'push', recipient_user_id: userId, sub_id: mine[0].sub_id, summary: `${push ? 'Push' : 'In app'}: ${body}`, sent_by: mine[0].actor_id, on_date: today })
    sent++
  }
  // A crew with people in the app has been told: nothing is left to "Send" them.
  const appCrews = new Set(Array.from(crewsOf.values()).flatMap((s) => Array.from(s)))
  for (const r of claimed) if (appCrews.has(r.sub_id)) await db.from('schedule_notices').delete().eq('work_order_id', r.work_order_id).eq('sub_id', r.sub_id).eq('channel', 'send')
  return { sent }
}

/** The daily overview: once a day from the company's hour, one "Today: 3 jobs" to each crew member with work (app push). */
export async function sendDailySchedule(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<{ sent: number }> {
  const { dailyHour } = await loadOrgScheduleNoticeSettings(admin, orgId)
  if (dailyHour === null) return { sent: 0 }
  const zone = await loadOrgTimeZone(admin, orgId)
  const hour = hourInZone(now, zone)
  // Two hours of catch-up for a missed cron; never an afternoon "Today".
  if (hour < dailyHour || hour >= dailyHour + 2) return { sent: 0 }
  const today = ymdInZone(now, zone)
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('work_orders').select('id, assigned_sub_id, scheduled_date, install_days, status').gte('scheduled_date', addDaysYmd(today, -1)).lte('scheduled_date', today).not('assigned_sub_id', 'is', null)
  if (error) throw new Error(error.message)
  const work = ((data ?? []) as Array<{ assigned_sub_id: string; scheduled_date: string; install_days: unknown; status: string | null }>).filter(
    (w) => w.status !== 'cancelled' && (w.scheduled_date === today || installDaysOrDefault(w.install_days) > 1)
  )
  // Pushes held by the quiet hours (or still waiting) fold into this overview instead of going out on their own.
  const { data: heldData, error: heldError } = await db.from('schedule_notices').select(NOTICE_COLUMNS).eq('channel', 'push').limit(1000)
  const held = heldError ? [] : ((heldData ?? []) as NoticeRow[])
  const crewIds = Array.from(new Set([...work.map((w) => w.assigned_sub_id), ...held.map((r) => r.sub_id)]))
  if (!crewIds.length) return { sent: 0 }
  const { data: members, error: memberError } = await db.from('crew_members').select('sub_id, user_id').in('sub_id', crewIds)
  if (memberError) return { sent: 0 }
  const crewsOf = new Map<string, Set<string>>()
  for (const m of (members ?? []) as Array<{ sub_id: string; user_id: string | null }>) {
    if (m.user_id) crewsOf.set(m.user_id, (crewsOf.get(m.user_id) ?? new Set()).add(m.sub_id))
  }
  const view = held.length ? await currentViews(admin, orgId, held) : () => ({ day: null, days: null })
  /** A crew's held rows, claimed once (by deleting as read) for everyone in this run. */
  const claimedByCrew = new Map<string, NoticeRow[]>()
  const claimCrew = async (crew: string) => {
    const done = claimedByCrew.get(crew)
    if (done) return done
    const out: NoticeRow[] = []
    for (const r of held.filter((h) => h.sub_id === crew)) {
      const { data: gone } = await db.from('schedule_notices').delete().eq('work_order_id', r.work_order_id).eq('sub_id', r.sub_id).eq('channel', 'push').eq('updated_at', r.updated_at).select('work_order_id')
      if ((gone as unknown[] | null)?.length) out.push(r)
    }
    // A crew with people in the app has been told: nothing is left to "Send" them.
    for (const r of out) await db.from('schedule_notices').delete().eq('work_order_id', r.work_order_id).eq('sub_id', r.sub_id).eq('channel', 'send')
    claimedByCrew.set(crew, out)
    return out
  }
  let sent = 0
  for (const [userId, crews] of Array.from(crewsOf)) {
    const mine = work.filter((w) => crews.has(w.assigned_sub_id))
    const heldMine = held.some((r) => crews.has(r.sub_id) && r.actor_id !== userId)
    if (!mine.length && !heldMine) continue
    // The audit row is the claim (one per person per day): a second run writes none and sends nothing.
    const title = mine.length ? `Today: ${jobsWord(mine.length)}` : 'Your schedule changed'
    if (!(await recordSend(admin, orgId, { kind: 'daily', recipient_user_id: userId, summary: title, on_date: today }))) continue
    const changed: NoticeRow[] = []
    for (const c of Array.from(crews)) changed.push(...(await claimCrew(c)).filter((r) => r.actor_id !== userId && !sameView(toldView(r), view(r))))
    const moved = new Set(changed.map((r) => r.work_order_id)).size
    if (!mine.length && !moved) continue
    const body = [mine.length ? `${jobsWord(mine.length)} on your schedule.` : null, moved ? `${jobsWord(moved)} changed overnight.` : null].filter(Boolean).join(' ')
    await bell(admin, orgId, userId, null, title, body, mine[0]?.assigned_sub_id ?? changed[0].sub_id, true)
    sent++
  }
  return { sent }
}
