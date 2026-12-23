/**
 * "Make task" from a conversation note: which record the task is linked to, and whether its people may read the note.
 * The task itself is written by the ONE creator (lib/reminders.ts `createReminder`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { canMakeReminderPrivate, checkReminder, isReminderId, type ReminderInput } from '@/lib/reminders'
import { selectWithVisibleCol } from '@/lib/threads/private-columns'
import { dealRefsFor } from '@/lib/threads/get-thread'
import type { DealForPost } from '@/lib/threads/post-message'
import { jobIdForDeal } from '@/lib/threads/job-notes'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { canReadRowOnDeal, seesCompanyJobBoard, type Audience, type ThreadViewer } from '@/lib/threads/visibility'

type NoteRow = {
  opportunity_id: string | null
  production_job_id: string | null
  customer_id: string | null
  audience: Audience | null
  restricted_pricing: boolean | null
  deleted_at: string | null
  user_id: string | null
  visible_user_ids: string[] | null
}

export type NoteTask =
  | { ok: true; jobId: string | null; customerId: string | null; isPrivate: boolean; visibleUserIds: string[] }
  | { ok: false; status: number; error: string }

const NOT_FOUND = { ok: false as const, status: 404, error: 'Note not found' }

export async function noteTaskTarget(admin: SupabaseClient, viewer: ThreadViewer, messageId: unknown, assigneeId: unknown): Promise<NoteTask> {
  if (!isReminderId(messageId)) return NOT_FOUND
  const orgId = viewer.orgId
  const { data } = await selectWithVisibleCol('opportunity_id, production_job_id, customer_id, audience, restricted_pricing, deleted_at, user_id, visible_user_ids', (cols) =>
    orgDb(admin, orgId).from('activities').select(cols).eq('id', messageId).maybeSingle()
  )
  const note = data as unknown as NoteRow | null
  if (!note || note.deleted_at) return NOT_FOUND
  return targetFor(admin, viewer, note, assigneeId)
}

/** The rule itself, for a saved note or for one about to be posted. */
async function targetFor(admin: SupabaseClient, viewer: ThreadViewer, note: NoteRow, assigneeId: unknown): Promise<NoteTask> {
  const orgId = viewer.orgId
  const refs = note.opportunity_id ? await dealRefsFor(admin, orgId, [note.opportunity_id]) : new Map()
  const ref = note.opportunity_id ? refs.get(note.opportunity_id) ?? 'none' : 'none'
  const gate = { audience: note.audience, restricted_pricing: note.restricted_pricing, user_id: note.user_id, visible_user_ids: note.visible_user_ids }
  if (!canReadRowOnDeal(viewer, ref, gate)) return NOT_FOUND

  // The task's text (and its push) reaches the assignee: never hand a note to someone who may not read it.
  if (isReminderId(assigneeId) && assigneeId !== viewer.userId) {
    const { data: u } = await orgDb(admin, orgId).from('users').select('id, full_name, role, custom_role_id, is_super_admin, org_id, active').eq('id', assigneeId).eq('active', true).maybeSingle()
    if (!u) return { ok: false, status: 400, error: 'Pick someone from your company' }
    const person = u as { id: string; full_name: string | null; role: string; custom_role_id: string | null; is_super_admin: boolean | null; org_id: string; active: boolean }
    if (!canReadRowOnDeal(await resolveThreadViewer(admin, person), ref, gate)) {
      return { ok: false, status: 403, error: `${person.full_name || 'That person'} can’t see that note. Pick someone who can.` }
    }
  }

  // The job link only for people who may link a job (the creator's own rule, `viewerMaySee`); others get the customer.
  const jobId = seesCompanyJobBoard(viewer) ? note.production_job_id ?? (note.opportunity_id ? await jobIdForDeal(admin, orgId, note.opportunity_id) : null) : null
  const isPrivate = note.audience === 'private'
  // A private note makes a private task, seen by the same people.
  const readers = isPrivate ? Array.from(new Set([...(note.visible_user_ids ?? []), ...(note.user_id ? [note.user_id] : [])])) : []
  return { ok: true, jobId, customerId: note.customer_id, isPrivate, visibleUserIds: readers }
}

/** The task as the creator takes it: the record and the privacy come from the note, never from the request. */
export function noteTaskInput(task: Record<string, unknown>, note: Extract<NoteTask, { ok: true }>): ReminderInput {
  const { assigneeId, dueOn, body, dueTime, durationMinutes } = task as unknown as ReminderInput
  return { assigneeId, dueOn, body, dueTime, durationMinutes, jobId: note.jobId, customerId: note.customerId, ...(note.isPrivate ? { isPrivate: true, visibleUserIds: note.visibleUserIds } : {}) }
}

export const PRIVATE_NOTE_REFUSED = 'Only an admin or owner can make a task from a private note'

/**
 * A note and its task saved together: every reason to refuse the task, asked BEFORE the note is posted (`postMessage` `check`),
 * so a refusal leaves neither. null = go ahead.
 */
export async function refuseDraftNoteTask(
  admin: SupabaseClient,
  profile: { id: string; full_name?: string | null; role?: string | null; is_super_admin?: boolean | null; active?: boolean | null },
  viewer: ThreadViewer,
  deal: DealForPost,
  gate: { audience: Audience; restricted_pricing: boolean; visible_user_ids: string[] | null },
  task: Record<string, unknown>
): Promise<{ status: number; error: string } | null> {
  const note = await targetFor(admin, viewer, { ...gate, opportunity_id: deal.id, production_job_id: null, customer_id: deal.customer_id, deleted_at: null, user_id: viewer.userId }, task.assigneeId)
  if (!note.ok) return note
  const mayPrivate = canMakeReminderPrivate(profile)
  if (note.isPrivate && !mayPrivate) return { status: 403, error: PRIVATE_NOTE_REFUSED }
  const checked = await checkReminder(admin, viewer.orgId, { id: profile.id, name: profile.full_name ?? null, viewer, mayPrivate }, noteTaskInput(task, note))
  return checked.ok ? null : checked
}

/** "Waiting on you": turning a note into a task answers MY open item for it (lib/threads/notify.ts). */
export async function resolveNoteWaiting(admin: SupabaseClient, orgId: string, userId: string, messageId: string): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('notifications').update({ resolved_at: new Date().toISOString() }).eq('recipient_user_id', userId).eq('activity_id', messageId).is('resolved_at', null)
  if (error) console.error('[note-task] could not clear the waiting item', error.message)
}
