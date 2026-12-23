import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { cancelReminder, canMakeReminderPrivate, canSeeAllReminders, isReminderEdit, setReminderDone, setReminderPrivacy, updateReminder } from '@/lib/reminders'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/reminders/<id>
 *  { done: boolean } — mark done or reopen (the assignee, who made it, or owner / office; a private one: only the people on it).
 *  { isPrivate: boolean, visibleUserIds?: string[] } — change who sees it (only the person who made it; turning it private: admin /
 *    owner only).
 *  { body?, dueOn?, dueTime?, durationMinutes?, assigneeId? } — edit the task (the maker, the assignee, or an admin / owner who can
 *    read it). `dueTime: null` removes the time.
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const off = await orgFeatureOffResponse(profile.org_id, 'reminders')
  if (off) return off
  const body = (await request.json().catch(() => null)) as ({ done?: unknown; isPrivate?: unknown; visibleUserIds?: unknown } & Record<string, unknown>) | null
  const edit = isReminderEdit(body)
  if (body && [body.isPrivate !== undefined, body.done !== undefined, edit].filter(Boolean).length > 1) return NextResponse.json({ error: 'One change at a time' }, { status: 400 })
  // Owner and admin may edit anyone's task they can read (same people who may make one private).
  const mayAdmin = canMakeReminderPrivate(profile)
  if (body && edit) {
    const result = await updateReminder(createServiceClient(), profile.org_id, { id: profile.id, name: profile.full_name ?? null, seesAll: canSeeAllReminders(profile), mayEditAll: mayAdmin }, params.id, body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true, reminder: result.reminder, changed: result.changed })
  }
  if (body && body.isPrivate !== undefined) {
    const result = await setReminderPrivacy(createServiceClient(), profile.org_id, { id: profile.id, seesAll: canSeeAllReminders(profile), mayPrivate: mayAdmin }, params.id, body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true, isPrivate: result.isPrivate, visibleUserIds: result.visibleUserIds })
  }
  if (typeof body?.done !== 'boolean') return NextResponse.json({ error: 'Say done or not' }, { status: 400 })
  const result = await setReminderDone(createServiceClient(), profile.org_id, { id: profile.id, seesAll: canSeeAllReminders(profile) }, params.id, body.done)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}

/**
 * DELETE /api/reminders/<id>?fromMessageId= — the sheet's Undo: remove a task I saved moments ago (`cancelReminder` decides).
 */
export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const off = await orgFeatureOffResponse(profile.org_id, 'reminders')
  if (off) return off
  const result = await cancelReminder(createServiceClient(), profile.org_id, { id: profile.id }, params.id, { fromMessageId: new URL(request.url).searchParams.get('fromMessageId') })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
