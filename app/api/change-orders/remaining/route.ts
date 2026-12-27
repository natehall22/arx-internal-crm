import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom, projectHiddenFrom } from '@/lib/category-scope'
import { changeOrderRemaining } from '@/lib/change-order-balance'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST { projectId, jobId, updatedTotal } → { updatedRemaining }: the balance a change order signed in person will print, for the customer
 * to read before they sign. Same people as making one (POST /api/change-orders/create). Only the balance is answered, never the payments.
 */
export async function POST(request: Request) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { authUser, profile } = ctx
  const admin = createServiceClient()
  if (await resolveSalesDocAccessBarred(admin, authUser.id, profile)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { projectId, jobId, updatedTotal } = await request.json().catch(() => ({}) as Record<string, unknown>)
  const total = Number(updatedTotal)
  if (typeof projectId !== 'string' || !projectId || !(total > 0)) return NextResponse.json({ error: 'Project and new total are required' }, { status: 400 })
  if (await firstForeignRef(admin, profile.org_id, { projectId: ['projects', projectId], jobId: ['production_jobs', jobId] })) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  if (jobId ? await jobHiddenFrom(admin, profile, jobId) : await projectHiddenFrom(admin, profile, projectId)) return NextResponse.json({ error: 'Project not found' }, { status: 404 })

  const updatedRemaining = await changeOrderRemaining(admin, { orgId: profile.org_id, projectId, jobId: jobId || null, updatedTotal: total })
  if (updatedRemaining === null) return NextResponse.json({ error: 'The remaining balance could not be worked out. Try again.' }, { status: 503 })
  return NextResponse.json({ updatedRemaining })
}
