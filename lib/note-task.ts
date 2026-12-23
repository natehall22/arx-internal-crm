/**
 * "Make task" from a conversation note: which record the task is linked to, and whether its people may read the note.
 * The task itself is written by the ONE creator (lib/reminders.ts `createReminder`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isReminderId } from '@/lib/reminders'
import { selectWithVisibleCol } from '@/lib/threads/private-columns'
import { dealRefsFor } from '@/lib/threads/get-thread'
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

/** "Waiting on you": turning a note into a task answers MY open item for it (lib/threads/notify.ts). */
export async function resolveNoteWaiting(admin: SupabaseClient, orgId: string, userId: string, messageId: string): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('notifications').update({ resolved_at: new Date().toISOString() }).eq('recipient_user_id', userId).eq('activity_id', messageId).is('resolved_at', null)
  if (error) console.error('[note-task] could not clear the waiting item', error.message)
}
