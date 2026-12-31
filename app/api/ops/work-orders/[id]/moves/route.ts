import { recordHiddenFrom, workOrderInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { loadMoveHistory } from '@/lib/work-order-moves-db'

export const dynamic = 'force-dynamic'

/** GET /api/ops/work-orders/[id]/moves — the date changes of one work order, newest first (job-board people; no money). */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const profile = ctx.profile as { id: string; org_id: string; role: string; custom_role_id?: string | null }
  const { canJobBoard } = await resolveOpsAccess(admin, ctx.authUser.id, profile)
  if (!canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (await recordHiddenFrom(admin, profile, params.id, workOrderInScope)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!(await isOrgFeatureOn(profile.org_id, 'lateRolls'))) {
    return NextResponse.json({ moves: (await loadMoveHistory(admin, profile.org_id, params.id, 50, { plain: true }))?.moves ?? [] })
  }
  const history = await loadMoveHistory(admin, profile.org_id, params.id, undefined, { timeZone: await loadOrgTimeZone(admin, profile.org_id) })
  return history ? NextResponse.json(history) : NextResponse.json({ error: 'Couldn’t load' }, { status: 500 })
}
