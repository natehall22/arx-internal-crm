import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { canMakeReminderPrivate, canSeeAllReminders, createReminder, isReminderId, listReminders, reminderTimesReady } from '@/lib/reminders'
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
 * durationMinutes?, isPrivate? (admin / owner only, else 403), visibleUserIds? }
 */
export async function POST(request: Request) {
  const who = await signedIn()
  if (who instanceof Response) return who
  const { profile } = who
  const off = await orgFeatureOffResponse(profile.org_id, 'reminders')
  if (off) return off
  const body = await request.json().catch(() => null)
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const result = await createReminder(admin, profile.org_id, { id: profile.id, name: profile.full_name, viewer, mayPrivate: canMakeReminderPrivate(profile) }, body)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ reminder: result.reminder }, { status: 201 })
}
