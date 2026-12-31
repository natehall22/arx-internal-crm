import { recordHiddenFrom, workOrderInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { resolveOpsAccess } from '@/lib/ops-access'
import { parseInstallDays } from '@/lib/job-trades'
import { createServiceClient } from '@/lib/supabase/service'
import { rollWorkOrder } from '@/lib/work-order-roll'
import { LATE_ROLL_FOR_EVERY_COMPANY, parseRollReason } from '@/lib/work-order-rolls'

export const dynamic = 'force-dynamic'

/**
 * POST /api/ops/work-orders/[id]/roll  { from: 'YYYY-MM-DD', reason?: 'site_not_ready' | 'weather' | 'builder_asked' | 'other' }
 * "Not ready — roll": pushes ONE scheduled service visit or trade work order to its crew's next working day (jobs:edit, like every
 * other schedule change). `days_left` is required for a multi-day crew whose last day has passed. The move itself goes through the existing writers; see lib/work-order-roll.ts.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const profile = ctx.profile as { id: string; org_id: string; role: string; custom_role_id?: string | null }
  const off = await orgFeatureOffResponse(profile.org_id, 'servicePlans')
  if (off && !LATE_ROLL_FOR_EVERY_COMPANY) return off
  const { canEditJobs } = await resolveOpsAccess(admin, ctx.authUser.id, profile)
  if (!canEditJobs) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (await recordHiddenFrom(admin, profile, params.id, workOrderInScope)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { reason?: unknown; from?: unknown; days_left?: unknown } | null
  const reason = parseRollReason(body?.reason)
  if (reason && typeof reason === 'object') return NextResponse.json(reason, { status: 400 })
  const from = typeof body?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.from) ? body.from : ''
  if (!from) return NextResponse.json({ error: 'from (the day you saw it on) is required' }, { status: 400 })
  const daysLeft = parseInstallDays(body?.days_left)
  if (body?.days_left != null && daysLeft === null) return NextResponse.json({ error: 'days_left must be 0.5, 1, 1.5 or 2' }, { status: 400 })
  const res = await rollWorkOrder(admin, profile.org_id, params.id, { reason, by: { userId: ctx.authUser.id, subId: null }, schedulingUserId: ctx.authUser.id, expectFrom: from, daysLeft, lateOnly: !!off })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ ok: true, from: res.from, to: res.to, rolls: res.rolls })
}
