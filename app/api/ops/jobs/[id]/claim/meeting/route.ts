import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { bookAdjusterMeeting, clearAdjusterMeeting } from '@/lib/insurance-claims/db'

export const dynamic = 'force-dynamic'

async function gate(req: Request, jobId: string) {
  if (crossSiteWrite(req)) return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return { res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  const admin = createServiceClient()
  const off = await orgFeatureOffResponse(ctx.profile.org_id, 'insurance')
  if (off) return { res: off } as const
  if (await jobHiddenFrom(admin, ctx.profile, jobId)) return { res: NextResponse.json({ error: 'Job not found' }, { status: 404 }) } as const
  const access = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile)
  if (!access.canEditJobs) return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  return { admin, profile: ctx.profile } as const
}

/** Book (or move) the adjuster meeting: a date on the claim plus a calendar event for the closer. Not a sales appointment. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await gate(req, params.id)
  if ('res' in g) return g.res
  const b = (await req.json().catch(() => null)) as { date?: string; time?: string; minutes?: unknown; attendeeUserId?: string | null; version?: string | null } | null
  if (!b) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  const res = await bookAdjusterMeeting(g.admin, g.profile.org_id, { id: g.profile.id, full_name: g.profile.full_name }, params.id, {
    date: String(b.date ?? ''),
    time: String(b.time ?? ''),
    minutes: b.minutes,
    attendeeUserId: typeof b.attendeeUserId === 'string' ? b.attendeeUserId : null,
    version: typeof b.version === 'string' ? b.version : null,
  })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ success: true, syncError: res.syncError })
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const g = await gate(req, params.id)
  if ('res' in g) return g.res
  const b = (await req.json().catch(() => null)) as { version?: string | null } | null
  const res = await clearAdjusterMeeting(g.admin, g.profile.org_id, params.id, typeof b?.version === 'string' ? b.version : null)
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ success: true })
}
