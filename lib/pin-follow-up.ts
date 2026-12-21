/**
 * Pin follow-ups (owner, 2026-12-21, "like Terros"): from a canvass pin the rep picks a day + time + short note and it lands in
 * their Tasks and on their own Google / Outlook calendar. NOT a second task system: it is a reminder made by the ONE creator
 * (`createReminder`, lib/reminders.ts), assigned to the rep, timed, synced by `syncReminderCalendar`.
 *  - Gate: the company has Tasks (`reminders`) AND door knocking (`canvassing`) on; the rep must be able to see the pin
 *    (`canvassPinVisibleTo`, the map's own rule). Otherwise 404 (no existence leak).
 *  - Text: "Follow up: <the pin's address from the database> — <note>". The owner-approved exception to "a reminder never stores
 *    an address" — for pin follow-ups only (docs/rules/customers-and-threads.md). Never private.
 *  - Link: `reminders.lead_id` (migration 202612210110). Before it the task saves without the link (its text names the house).
 *  - Double tap / retry: an OPEN task of this person with the same text, day and time answers with that task (no second one).
 *  - Audit: one `ai_audit_log` row per follow-up, written BEFORE the task (ids, day and time; no address or note). It doubles as
 *    the marker `updateReminder` uses to refuse handing a follow-up to someone who can't see the pin when `lead_id` is absent.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { canvassPinVisibleTo } from '@/lib/canvass-pin-access'
import { loadOrgFeatures } from '@/lib/org-features'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { randomUUID } from 'crypto'

import { canSeeAllReminders, createReminder, leadColumnKnownMissing, listReminders, noteLeadColumnMissing, PIN_FOLLOW_UP_AUDIT_TOOL, REMINDER_BODY_MAX, type ReminderRow } from '@/lib/reminders'
import { dueTimeLabel, parseDueTime, TASK_DEFAULT_MINUTES } from '@/lib/reminder-time'
import { addDaysYmd, isYmd } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'

export const FOLLOW_UP_NOTE_MAX = 200

export type PinFollowUpActor = { id: string; org_id: string; full_name: string | null; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }
export type FollowUpPreset = { key: string; label: string; dueOn: string; dueTime: string }
type Fail = { ok: false; status: number; error: string }

/** The task text (and calendar title): "Follow up: 410 Amhurst St SW — come back after 5". */
export function followUpBody(address: string | null | undefined, note: string | null | undefined): string {
  const where = String(address ?? '').replace(/\s+/g, ' ').trim() || 'pinned house'
  const n = String(note ?? '').replace(/\s+/g, ' ').trim()
  return `Follow up: ${where}${n ? ` — ${n}` : ''}`.slice(0, REMINDER_BODY_MAX)
}

/** The quick choices, on the company's day: tomorrow 9:00 AM, tomorrow 5:30 PM, in 3 days 5:30 PM. */
export function followUpPresets(today: string): FollowUpPreset[] {
  const tomorrow = addDaysYmd(today, 1)
  return [
    { key: 'tomorrow_morning', label: 'Tomorrow morning', dueOn: tomorrow, dueTime: '09:00' },
    { key: 'tomorrow_evening', label: 'Tomorrow evening', dueOn: tomorrow, dueTime: '17:30' },
    { key: 'in_3_days', label: 'In 3 days', dueOn: addDaysYmd(today, 3), dueTime: '17:30' },
  ].map((p) => ({ ...p, label: `${p.label} · ${dueTimeLabel(p.dueTime)}` }))
}

export type PinFollowUpInput = { leadId: string; dueOn: string; dueTime: string; note: string }

/** Shape check only (the pin, the day and the time are checked again by the server tool / `createReminder`). */
export function readPinFollowUpInput(raw: unknown): PinFollowUpInput | { error: string } {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const leadId = typeof b.leadId === 'string' ? b.leadId : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leadId)) return { error: 'Save the pin first' }
  if (!isYmd(b.dueOn)) return { error: 'Pick a day' }
  const dueTime = parseDueTime(b.dueTime)
  if (!dueTime || dueTime === 'bad') return { error: 'Pick a time' }
  const note = typeof b.note === 'string' ? b.note.trim() : ''
  if (note.length > FOLLOW_UP_NOTE_MAX) return { error: `Keep the note under ${FOLLOW_UP_NOTE_MAX} characters` }
  return { leadId, dueOn: b.dueOn, dueTime, note }
}

/** Tasks + door knocking on? (404 otherwise: the button simply does not show.) */
async function gate(admin: SupabaseClient, orgId: string): Promise<Fail | null> {
  const f = await loadOrgFeatures(admin, orgId)
  return f.reminders && f.canvassing ? null : { ok: false, status: 404, error: 'Follow-ups are not turned on' }
}

/** Is the pin link there yet (migration 202612210110)? */
export async function pinLinkReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  if (leadColumnKnownMissing()) return false
  const { error } = await orgDb(admin, orgId).from('reminders').select('id, lead_id').limit(1)
  if (error) noteLeadColumnMissing()
  return !error
}

/** An open follow-up this person already has with the same text, day and time (double tap, a retry after a lost answer), or null. */
async function sameOpen(admin: SupabaseClient, orgId: string, actorId: string, body: string, dueOn: string, dueTime: string): Promise<string | null> {
  const { data, error } = await orgDb(admin, orgId)
    .from('reminders')
    .select('id')
    .eq('created_by', actorId)
    .eq('assignee_user_id', actorId)
    .eq('body', body)
    .eq('due_on', dueOn)
    .eq('due_time', dueTime)
    .is('done_at', null)
    .limit(1)
  if (error) return null
  return ((data ?? []) as Array<{ id: string }>)[0]?.id ?? null
}

/** THE pin follow-up tool (the canvass screen, the iPhone app and agents call this one function). */
export async function createPinFollowUp(
  admin: SupabaseClient,
  actor: PinFollowUpActor,
  input: PinFollowUpInput,
  now = new Date()
): Promise<{ ok: true; reminder: ReminderRow; linked: boolean; reused: boolean } | Fail> {
  const orgId = actor.org_id
  const off = await gate(admin, orgId)
  if (off) return off
  const pin = await canvassPinVisibleTo(admin, orgId, actor.id, input.leadId)
  if (!pin) return { ok: false, status: 404, error: 'House not found' }
  const body = followUpBody(pin.address_text, input.note)

  const again = await sameOpen(admin, orgId, actor.id, body, input.dueOn, input.dueTime)
  if (again) {
    const rows = await listReminders(admin, orgId, { viewerId: actor.id, dueOnOrAfter: input.dueOn, dueOnOrBefore: input.dueOn })
    const row = rows.find((r) => r.id === again)
    if (row) return { ok: true, reminder: row, linked: row.leadId === input.leadId, reused: true }
  }

  // The audit row goes FIRST, with the task's id made here: it is also the marker that this task is a pin follow-up (a hand-off
  // check in `updateReminder` reads it when there is no `lead_id`). No audit row = no task.
  const taskId = randomUUID()
  const { writeAudit } = await import('@/lib/ai-connector/audit')
  try {
    await writeAudit(admin, { orgId, userId: actor.id, clientId: null, tool: PIN_FOLLOW_UP_AUDIT_TOOL, recordIds: [taskId, pin.id], result: 'ok', detail: `Pin follow-up set for ${input.dueOn} ${input.dueTime}` })
  } catch (e) {
    console.error('[pin follow-up] audit row not written', { orgId, error: e })
    return { ok: false, status: 503, error: 'Could not save the follow-up. Try again.' }
  }
  const { resolveThreadViewer } = await import('@/lib/threads/viewer')
  const viewer = await resolveThreadViewer(admin, actor)
  const made = await createReminder(
    admin,
    orgId,
    { id: actor.id, name: actor.full_name, viewer, mayPrivate: false },
    { assigneeId: actor.id, dueOn: input.dueOn, dueTime: input.dueTime, durationMinutes: TASK_DEFAULT_MINUTES, body },
    now,
    { id: taskId, leadId: pin.id }
  )
  if (!made.ok) return made
  return { ok: true, reminder: made.reminder, linked: made.reminder.leadId === pin.id, reused: false }
}

/** What the Follow up button needs: on or off, the quick choices, and (once the link exists) the pin's open follow-ups. */
export async function loadPinFollowUps(
  admin: SupabaseClient,
  actor: PinFollowUpActor,
  leadId: unknown,
  now = new Date()
): Promise<{ ok: true; today: string; presets: FollowUpPreset[]; linkReady: boolean; followUps: ReminderRow[] } | Fail> {
  const orgId = actor.org_id
  const off = await gate(admin, orgId)
  if (off) return off
  const pin = await canvassPinVisibleTo(admin, orgId, actor.id, leadId)
  if (!pin) return { ok: false, status: 404, error: 'House not found' }
  const [today, linkReady] = await Promise.all([orgTodayYmd(admin, orgId, now), pinLinkReady(admin, orgId)])
  const followUps = linkReady ? await listReminders(admin, orgId, { viewerId: actor.id, all: canSeeAllReminders(actor), target: { leadId: pin.id }, limit: 20 }) : []
  return { ok: true, today, presets: followUpPresets(today), linkReady, followUps }
}
