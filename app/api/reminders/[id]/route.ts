import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { canSeeAllReminders, setReminderDone, setReminderPrivacy } from '@/lib/reminders'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/reminders/<id>
 *  { done: boolean } — mark done or reopen (the assignee, who made it, or owner / office; a private one: only the people on it).
 *  { isPrivate: boolean, visibleUserIds?: string[] } — change who sees it (only the person who made it).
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
  const body = (await request.json().catch(() => null)) as { done?: unknown; isPrivate?: unknown; visibleUserIds?: unknown } | null
  if (body && body.isPrivate !== undefined && body.done !== undefined) return NextResponse.json({ error: 'One change at a time' }, { status: 400 })
  if (body && body.isPrivate !== undefined) {
    const result = await setReminderPrivacy(createServiceClient(), profile.org_id, { id: profile.id, seesAll: canSeeAllReminders(profile) }, params.id, body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true, isPrivate: result.isPrivate, visibleUserIds: result.visibleUserIds })
  }
  if (typeof body?.done !== 'boolean') return NextResponse.json({ error: 'Say done or not' }, { status: 400 })
  const result = await setReminderDone(createServiceClient(), profile.org_id, { id: profile.id, seesAll: canSeeAllReminders(profile) }, params.id, body.done)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
