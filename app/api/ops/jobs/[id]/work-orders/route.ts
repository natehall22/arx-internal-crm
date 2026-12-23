import { NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { listJobWorkOrders } from '@/lib/work-orders-db'

export const dynamic = 'force-dynamic'

/**
 * GET /api/ops/jobs/[id]/work-orders — the job page's Work orders card: the job's service work orders (and its project's),
 * with photos of the completed ones. Same gates as the job's other cards: job board (field roles never), the job visible to
 * this person (category limit / closer scope), this company's job.
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const { canJobBoard } = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile as never)
  if (!canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (await jobHiddenFrom(admin, ctx.profile as never, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  try {
    const { data: job } = await orgDb(admin, ctx.profile.org_id).from('production_jobs').select('id, project_id').eq('id', params.id).maybeSingle()
    if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const workOrders = await listJobWorkOrders(admin, ctx.profile.org_id, job.id, job.project_id ?? null)
    return NextResponse.json({ workOrders })
  } catch (e) {
    console.error('GET /api/ops/jobs/[id]/work-orders', e)
    return NextResponse.json({ error: 'Could not load work orders' }, { status: 500 })
  }
}
