import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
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
  if (await jobHiddenFrom(admin, profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  // Read with the company's id, so another company's job id finds nothing.
  const orders = await loadJobWorkOrders(admin, profile.org_id, [params.id])
  if (!orders.length) return NextResponse.json({ moves: [] })
  const orgTrades = await loadOrgTrades(admin, profile.org_id)
  const trades = new Map(orders.map((w) => [w.id, tradeLabel(w.trade, orgTrades)]))
  return NextResponse.json({ moves: await loadMoveHistory(admin, profile.org_id, orders.map((w) => w.id), 100, { timeZone: await loadOrgTimeZone(admin, profile.org_id), trades }) })
}
