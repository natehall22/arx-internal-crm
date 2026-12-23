/**
 * Crew calendar updates, batched like the app push (2026-12-23, owner decision: no spam).
 *
 * A guest on Outlook / iCloud / any non-Google calendar is emailed for every change Google or Outlook makes to the event, so a
 * run of drags (and an Undo) used to mean a run of invite emails. Now a schedule change only records what the crew's calendar
 * shows (`schedule_calendar_pending.shown`, kept from the FIRST change) and the event is written once nothing about that crew has
 * changed for the company delay (`scheduling.noticeDelayMinutes`, default 2). Back where it started (Undo) = no calendar call.
 *
 * Trade-off: for those minutes the crew's calendar shows the old day; it always ends correct (the cron runs every minute, and a
 * failed write leaves the job note "Calendar invite still shows the old day"). Only once migration 202612230200 is applied
 * (`notifyScheduleChange` ready); before it, writers sync at once with the old invite emails.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgScheduleNoticeSettings } from '@/lib/crew-day-db'
import { removeInstallFromCalendar } from '@/lib/install-calendar'
import { loadTradeWithJob, syncTradeCalendar } from '@/lib/job-trade-calendar'
import { installDaysOrDefault, type JobTradeRow } from '@/lib/job-trades'
import { writeJobNote } from '@/lib/threads/job-notes'
import { orgDb } from '@/lib/supabase/org-db'

/** What a trade's calendar event shows. All null = there is no event. */
export type CalendarShown = { day: string | null; days: number | null; sub: string | null; time: string | null; token: string | null }

export const shownOf = (t: Pick<JobTradeRow, 'scheduled_date' | 'install_days' | 'assigned_sub_id' | 'scheduled_time_start' | 'crew_link_token'>): CalendarShown =>
  t.scheduled_date && t.assigned_sub_id
    ? { day: t.scheduled_date, days: installDaysOrDefault(t.install_days), sub: t.assigned_sub_id, time: t.scheduled_time_start ?? null, token: t.crew_link_token ?? null }
    : { day: null, days: null, sub: null, time: null, token: null }

export const sameShown = (a: CalendarShown, b: CalendarShown) => a.day === b.day && a.days === b.days && a.sub === b.sub && (a.time ?? null) === (b.time ?? null) && (a.token ?? null) === (b.token ?? null)

type PendingRow = { work_order_id: string; shown: CalendarShown; by_user_id: string | null; updated_at: string }

/**
 * Record that this trade's calendar must catch up. `before` = the trade as it was before the write (what the event shows, unless a
 * change is already waiting, whose `shown` is kept). False = not recorded: the caller syncs at once instead.
 */
export async function deferTradeCalendar(admin: SupabaseClient, orgId: string, before: JobTradeRow, byUserId: string | null, now: Date = new Date()): Promise<boolean> {
  try {
    const db = orgDb(admin, orgId)
    const { data, error } = await db.from('schedule_calendar_pending').select('work_order_id').eq('work_order_id', before.id).maybeSingle()
    if (error) return false
    const shown = before.install_google_event_id ? shownOf(before) : shownOf({ scheduled_date: null, install_days: null, assigned_sub_id: null, scheduled_time_start: null, crew_link_token: null })
    const write = data
      ? await db.from('schedule_calendar_pending').update({ updated_at: now.toISOString(), ...(byUserId ? { by_user_id: byUserId } : {}) }).eq('work_order_id', before.id)
      : await db.from('schedule_calendar_pending').insert({ work_order_id: before.id, shown, by_user_id: byUserId, updated_at: now.toISOString() })
    return !write.error
  } catch {
    return false
  }
}

/** Write each due trade's calendar once: a crew waits until nothing of theirs changed for the delay. */
export async function flushScheduleCalendars(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<{ sent: number }> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('schedule_calendar_pending').select('work_order_id, shown, by_user_id, updated_at').limit(500)
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return { sent: 0 }
    throw new Error(error.message)
  }
  const rows = (data ?? []) as PendingRow[]
  if (!rows.length) return { sent: 0 }
  const { delayMinutes } = await loadOrgScheduleNoticeSettings(admin, orgId)
  const cutoff = now.getTime() - delayMinutes * 60_000
  const { data: wos, error: woError } = await db.from('work_orders').select('id, assigned_sub_id').in('id', rows.map((r) => r.work_order_id))
  if (woError) throw new Error(woError.message)
  const subNow = new Map(((wos ?? []) as Array<{ id: string; assigned_sub_id: string | null }>).map((w) => [w.id, w.assigned_sub_id]))
  const crewsOf = (r: PendingRow) => [r.shown?.sub ?? null, subNow.get(r.work_order_id) ?? null].filter((c): c is string => !!c)
  const busy = new Set(rows.filter((r) => Date.parse(r.updated_at) > cutoff).flatMap(crewsOf))
  let sent = 0
  for (const r of rows) {
    if (Date.parse(r.updated_at) > cutoff || crewsOf(r).some((c) => busy.has(c))) continue
    // Claim: a newer change (updated_at moved) or a second run leaves it alone.
    const { data: gone } = await db.from('schedule_calendar_pending').delete().eq('work_order_id', r.work_order_id).eq('updated_at', r.updated_at).select('work_order_id')
    if (!(gone as unknown[] | null)?.length) continue
    const loaded = await loadTradeWithJob(admin, orgId, r.work_order_id)
    // Cancelled trade or job: their own writers already told the calendar.
    if (!loaded || loaded.job.cancelled_at || loaded.trade.status === 'cancelled') continue
    const { trade, job } = loaded
    const target = shownOf(trade)
    if (sameShown(r.shown, target) && (!target.day || trade.install_google_event_id)) continue // Undo inside the window: no call
    const schedulingUserId = r.by_user_id ?? ''
    let ok = true
    if (target.day) {
      const res = await syncTradeCalendar(admin, { trade, job, schedulingUserId, quiet: true })
      ok = res.outcome === 'synced'
    } else if (trade.install_google_event_id) {
      const res = await removeInstallFromCalendar(admin, { trade, schedulingUserId, quiet: true })
      ok = res.cleared
    }
    if (!ok && trade.install_google_event_id) await writeJobNote(admin, { orgId, jobId: job.id, userId: null, body: 'Calendar invite still shows the old day', kind: 'system' }).catch(() => undefined)
    sent++
  }
  return { sent }
}
