import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { resolveOpsAccess } from '@/lib/ops-access'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { createServiceClient } from '@/lib/supabase/service'
import { loadJobWorkOrders, loadMoveHistory } from '@/lib/work-order-moves-db'

export const dynamic = 'force-dynamic'

/** GET /api/ops/jobs/[id]/moves — the date changes of all of a job's crews, newest first (job-board people, as the job page; no money). */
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
  if (!(await isOrgFeatureOn(profile.org_id, 'lateRolls'))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (await jobHiddenFrom(admin, profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  // Read with the company's id, so another company's job id finds nothing.
  let orders: Awaited<ReturnType<typeof loadJobWorkOrders>>
  try {
    orders = await loadJobWorkOrders(admin, profile.org_id, [params.id], { strict: true })
  } catch (e) {
    console.error('[job moves]', e)
    return NextResponse.json({ error: 'Couldn’t load' }, { status: 500 })
  }
  if (!orders.length) return NextResponse.json({ moves: [], cut: false })
  const orgTrades = await loadOrgTrades(admin, profile.org_id)
  const trades = new Map(orders.map((w) => [w.id, tradeLabel(w.trade, orgTrades)]))
  const history = await loadMoveHistory(admin, profile.org_id, orders.map((w) => w.id), undefined, { timeZone: await loadOrgTimeZone(admin, profile.org_id), trades })
  return history ? NextResponse.json(history) : NextResponse.json({ error: 'Couldn’t load' }, { status: 500 })
}
