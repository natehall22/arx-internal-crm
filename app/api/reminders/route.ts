import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { noteTaskTarget, resolveNoteWaiting } from '@/lib/note-task'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { canMakeReminderPrivate, canSeeAllReminders, createReminder, isReminderId, listReminders, reminderTimesReady, taskKeyId } from '@/lib/reminders'
import { resolveServicePlanAccess } from '@/lib/service-plans-access'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

type Profile = { id: string; org_id: string; full_name: string | null; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }

async function signedIn(): Promise<{ profile: Profile } | Response> {
  try {
    const { profile } = await requireAuthApi()
    return { profile: profile as Profile }
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}

/**
 * GET /api/reminders?customerId=|jobId=|partnerId=  — open reminders on that record (mine, or everyone's for owner / office);
 * `scope=all` (office only) = everyone's open reminders. No filter = mine. Also returns `today` (the company's day) for the chips.
 */
export async function GET(request: Request) {
  const who = await signedIn()
  if (who instanceof Response) return who
  const { profile } = who
  const off = await orgFeatureOffResponse(profile.org_id, 'reminders')
  if (off) return off
  const url = new URL(request.url)
  const admin = createServiceClient()
  const seesAll = canSeeAllReminders(profile)
  const target = { jobId: url.searchParams.get('jobId'), customerId: url.searchParams.get('customerId'), partnerId: url.searchParams.get('partnerId') }
  if ([target.jobId, target.customerId, target.partnerId].some((v) => v !== null && !isReminderId(v))) return NextResponse.json({ error: 'That record is not valid' }, { status: 400 })
  const onRecord = !!(target.jobId || target.customerId || target.partnerId)
  try {
    const [reminders, today, timesReady] = await Promise.all([
      listReminders(admin, profile.org_id, { viewerId: profile.id, all: seesAll && (onRecord || url.searchParams.get('scope') === 'all'), target }),
      orgTodayYmd(admin, profile.org_id),
      // Task times (migration 202612190060): the composer shows the time fields only once the columns exist.
      reminderTimesReady(admin, profile.org_id),
    ])
    // "Make a visit" is offered only to people who may edit visits in a company with service plans on.
    const canMakeVisit = (await resolveServicePlanAccess(admin, profile.id, profile).catch(() => null))?.edit === true
    // `mayPrivate`: admin / owner only — the Private toggle and editing anyone's task they can read.
    return NextResponse.json({ reminders, today, seesAll, meId: profile.id, canMakeVisit, timesReady, mayPrivate: canMakeReminderPrivate(profile) })
  } catch (e) {
    console.error('[reminders] list failed', e)
    return NextResponse.json({ error: 'Could not load reminders' }, { status: 500 })
  }
}

/**
 * POST /api/reminders { assigneeId, dueOn, body, jobId? | customerId? | partnerId? | propertyId? (none = a plain task), dueTime? ('HH:MM'),
 * durationMinutes?, isPrivate? (admin / owner only, else 403), visibleUserIds?, clientId? (one per composed task: a repeat saves once),
 * fromMessageId? (made from a note: the record comes from the note, lib/note-task.ts) }
 */
export async function POST(request: Request) {
  const who = await signedIn()
  if (who instanceof Response) return who
  const { profile } = who
  const off = await orgFeatureOffResponse(profile.org_id, 'reminders')
  if (off) return off
  let body = await request.json().catch(() => null)
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const key = isReminderId(body?.clientId) ? (body.clientId as string) : null
  const mayPrivate = canMakeReminderPrivate(profile)
  // A task made from a note: the note names the record (not the request), and a private note makes a private task.
  const fromMessageId = body?.fromMessageId
  if (fromMessageId !== undefined && fromMessageId !== null) {
    const note = await noteTaskTarget(admin, viewer, fromMessageId, body.assigneeId)
    if (!note.ok) return NextResponse.json({ error: note.error }, { status: note.status })
    if (note.isPrivate && !mayPrivate) return NextResponse.json({ error: 'Only an admin or owner can make a task from a private note' }, { status: 403 })
    body = { assigneeId: body.assigneeId, dueOn: body.dueOn, body: body.body, dueTime: body.dueTime, durationMinutes: body.durationMinutes, jobId: note.jobId, customerId: note.customerId, ...(note.isPrivate ? { isPrivate: true, visibleUserIds: note.visibleUserIds } : {}) }
  }
  const result = await createReminder(admin, profile.org_id, { id: profile.id, name: profile.full_name, viewer, mayPrivate }, body, new Date(), key ? { id: taskKeyId(profile.org_id, profile.id, key), replay: true } : {})
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  if (fromMessageId) await resolveNoteWaiting(admin, profile.org_id, profile.id, fromMessageId)
  return NextResponse.json({ reminder: result.reminder }, { status: 201 })
}
