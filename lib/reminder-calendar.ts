/**
 * A timed task (reminder with `due_time`) on the ASSIGNEE's connected Google / Outlook calendar. Reuses the ONE calendar client
 * (`getCalendarClient`, lib/calendar/connection.ts) — no second calendar client. Called by lib/reminders.ts after every write that
 * can change the event (create, done / reopen, privacy); it reads the row fresh and makes the calendar match:
 *  - wanted = the task is open AND has a time AND the assignee has a calendar connected;
 *  - an event on someone else's calendar (assignee changed) or no longer wanted is deleted; a wanted one is updated in place,
 *    or created (a stale / other-provider id is replaced).
 * Unscheduled tasks never get an event (they behave exactly as before times existed).
 * Private: title "Private task", no body. Never a customer's name or phone. The ONE address exception (owner, 2026-12-21): a canvass
 * pin follow-up (`lead_id` set, made by lib/pin-follow-up.ts) is titled with its own text, "Follow up: <address> — <note>", on the
 * rep's own calendar only. A private task is still only "Private task".
 * No guests, `sendUpdates: 'none'`: nobody is emailed. Calendar failures never fail the task's own save.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { CalendarEvent } from '@/lib/calendar/provider'
import { isStaleEventIdError } from '@/lib/calendar/provider'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { normalizeDueTime, taskWindow } from '@/lib/reminder-time'
import { withCols, withOptionalCols } from '@/lib/reminders'
import { orgDb } from '@/lib/supabase/org-db'

const CALENDAR = 'primary'
const SUMMARY_MAX = 200

export type TaskEventInput = { body: string; isPrivate: boolean; dueOn: string; dueTime: string; durationMinutes: number | null; leadId?: string | null }

/** The event for a timed task. Instants are UTC (Z) with the company zone as the event's zone. */
export function buildTaskEvent(t: TaskEventInput, timeZone: string): CalendarEvent {
  const { start, end } = taskWindow(t.dueOn, t.dueTime, t.durationMinutes, timeZone)
  return {
    // A pin follow-up's text already reads "Follow up: <address> — <note>"; any other task is "Task: <text>".
    summary: (t.isPrivate ? 'Private task' : t.leadId ? t.body : `Task: ${t.body}`).slice(0, SUMMARY_MAX),
    start: { dateTime: start.toISOString(), timeZone },
    end: { dateTime: end.toISOString(), timeZone },
    reminders: { useDefault: true },
  }
}

type Row = {
  id: string
  body: string
  due_on: string
  assignee_user_id: string
  done_at: string | null
  is_private?: boolean | null
  due_time?: string | null
  duration_minutes?: number | null
  calendar_event_id?: string | null
  calendar_event_user_id?: string | null
  lead_id?: string | null
}

export type SyncOutcome = 'none' | 'created' | 'updated' | 'deleted' | 'failed'

const EVENT_COLUMNS = 'calendar_event_id, calendar_event_user_id'

/** Make the assignee's calendar match the task. Before migration 202612190060 there is nothing to sync ('none'). */
export async function syncReminderCalendar(admin: SupabaseClient, orgId: string, reminderId: string): Promise<SyncOutcome> {
  const db = orgDb(admin, orgId)
  const base = `id, body, due_on, assignee_user_id, done_at, ${EVENT_COLUMNS}`
  const { data, error } = await withOptionalCols((o) => db.from('reminders').select(withCols(base, o)).eq('id', reminderId).maybeSingle())
  // Missing time / event columns (migration not applied) or no row: nothing to do.
  if (error || !data) return 'none'
  const r = data as Row
  const dueTime = normalizeDueTime(r.due_time)
  const wanted = !r.done_at && !!dueTime
  const existingId = r.calendar_event_id ?? null
  const existingUser = r.calendar_event_user_id ?? null
  if (!wanted && !existingId) return 'none'

  // Loaded only when a calendar is really touched (keeps the token / provider stack out of every reminder read).
  const { calendarConnectedUserIds, getCalendarClient } = await import('@/lib/calendar/connection')
  let outcome: SyncOutcome = 'none'

  // 1. An event that should go: not wanted any more, or it sits on someone else's calendar (the assignee changed).
  if (existingId && (!wanted || existingUser !== r.assignee_user_id)) {
    const owner = existingUser ? await getCalendarClient(admin, existingUser) : null
    // No client but a token row still exists (a refresh failed): the event is still there — keep the id and try next time.
    if (!owner && existingUser && (await calendarConnectedUserIds(admin, [existingUser])).has(existingUser)) {
      // Handed to someone else while the old calendar can't be reached: the new assignee still gets their event. The old one is
      // left behind; its id and owner go to the server log for clean-up (no column holds a second id).
      if (wanted && existingUser !== r.assignee_user_id) {
        console.error('[reminder-calendar] old calendar unreachable on hand-off; event left there for clean-up', { reminderId, orphanEventId: existingId, orphanUserId: existingUser })
      } else {
        console.error('[reminder-calendar] calendar unreachable, event kept for retry', { reminderId })
        return 'failed'
      }
    } else if (owner) {
      try {
        await owner.deleteEvent(existingId, CALENDAR, 'none')
      } catch (e) {
        if (!isStaleEventIdError(e, existingId, owner.provider)) {
          // Keep the id so the next change can try again; do not write a second event beside it.
          console.error('[reminder-calendar] delete failed', { reminderId, message: e instanceof Error ? e.message : String(e) })
          return 'failed'
        }
      }
    }
    // Deleted, or the calendar was disconnected (no token row: the event cannot be reached any more): forget it.
    await db.from('reminders').update({ calendar_event_id: null, calendar_event_user_id: null }).eq('id', reminderId).eq('calendar_event_id', existingId)
    outcome = 'deleted'
    if (!wanted) return outcome
  }

  // 2. Wanted: update the event in place, or create one.
  const client = await getCalendarClient(admin, r.assignee_user_id)
  if (!client) return outcome
  const event = buildTaskEvent({ body: r.body, isPrivate: r.is_private === true, dueOn: r.due_on, dueTime: dueTime as string, durationMinutes: r.duration_minutes ?? null, leadId: r.lead_id ?? null }, await loadOrgTimeZone(admin, orgId))
  const keep = existingId && existingUser === r.assignee_user_id ? existingId : null
  if (keep) {
    try {
      await client.updateEvent(keep, event, CALENDAR, 'none')
      return 'updated'
    } catch (e) {
      if (!isStaleEventIdError(e, keep, client.provider)) {
        console.error('[reminder-calendar] update failed', { reminderId, message: e instanceof Error ? e.message : String(e) })
        return 'failed'
      }
      // Gone or another provider's id: forget it and create a fresh one below.
      await db.from('reminders').update({ calendar_event_id: null, calendar_event_user_id: null }).eq('id', reminderId).eq('calendar_event_id', keep)
    }
  }
  let created: CalendarEvent
  try {
    created = await client.createEvent(event, CALENDAR, 'none')
  } catch (e) {
    console.error('[reminder-calendar] create failed', { reminderId, message: e instanceof Error ? e.message : String(e) })
    return 'failed'
  }
  if (!created.id) return 'failed'
  // Claim the slot only if nobody stored an event meanwhile (a double tap / second tab) AND the task is still open (a Done in
  // between): otherwise remove ours — never two events, never an event on a finished task.
  const { data: claimed } = await db
    .from('reminders')
    .update({ calendar_event_id: created.id, calendar_event_user_id: r.assignee_user_id })
    .eq('id', reminderId)
    .is('calendar_event_id', null)
    .is('done_at', null)
    // Still this assignee: a quick A → B → C hand-off must not leave the event on B's calendar.
    .eq('assignee_user_id', r.assignee_user_id)
    .select('id')
  if (!claimed || (claimed as unknown[]).length === 0) {
    await client.deleteEvent(created.id, CALENDAR, 'none').catch(() => undefined)
    return 'none'
  }
  return 'created'
}
