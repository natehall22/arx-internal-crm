import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { staffAssignRefusal } from '@/lib/install-schedule-assign'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { scheduleNoticesReady } from '@/lib/schedule-notices'
import { previewScheduleSends, sendSchedule, type ListedCrew } from '@/lib/schedule-send'
import { createServiceClient } from '@/lib/supabase/service'
import { SupportSendBlockedError } from '@/lib/support/send-guard'

export const dynamic = 'force-dynamic'

/** Same door as scheduling itself. */
async function gate() {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  const refused = await staffAssignRefusal(admin, { userId: ctx.authUser.id, profile: ctx.profile as { id: string; org_id: string; role: string; custom_role_id?: string | null } })
  if (refused) return { response: NextResponse.json(refused.body, { status: refused.status }) }
  return { admin, orgId: ctx.profile.org_id as string, userId: ctx.authUser.id }
}

/**
 * GET: who would be emailed or texted, and what changed since their last notice. `ready: false` = the notices migration is not
 * applied yet (crews are still told by the calendar invite email, the old way); the board shows a banner instead of nothing.
 */
export async function GET() {
  const g = await gate()
  if ('response' in g) return g.response
  const [ready, crews] = await Promise.all([scheduleNoticesReady(g.admin, g.orgId), previewScheduleSends(g.admin, g.orgId)])
  return NextResponse.json({ ready, crews })
}

const isListed = (c: unknown): c is ListedCrew => {
  const x = c as ListedCrew | null
  return typeof x?.subId === 'string' && Array.isArray(x.items) && x.items.every((i) => typeof i?.id === 'string' && typeof i?.line === 'string')
}

/** POST { crews: [{ subId, items }] }: send exactly what the person had listed. */
export async function POST(request: Request) {
  const g = await gate()
  if ('response' in g) return g.response
  if (crossSiteWrite(request as never)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = ((await request.json().catch(() => null)) ?? {}) as { crews?: unknown }
  if (!Array.isArray(body.crews) || !body.crews.length || !body.crews.every(isListed)) return NextResponse.json({ error: 'Reload the page, then send again' }, { status: 400 })
  try {
    return NextResponse.json(await sendSchedule(g.admin, g.orgId, g.userId, body.crews))
  } catch (e) {
    if (e instanceof SupportSendBlockedError) return NextResponse.json({ error: e.message }, { status: 403 })
    throw e
  }
}
