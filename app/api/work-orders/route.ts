import { NextRequest, NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createServiceClient } from '@/lib/supabase/service'
import { createWorkOrder, workOrderActor } from '@/lib/work-orders-db'

export const dynamic = 'force-dynamic'

/** POST /api/work-orders — create a service work order (New work order screen). Gate: `workOrderActor` (job board, not category-limited). */
export async function POST(req: NextRequest) {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const actor = await workOrderActor(admin, ctx.authUser.id, ctx.profile as never)
  if (!actor) return NextResponse.json({ error: 'You do not have access to work orders' }, { status: 403 })
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const res = await createWorkOrder(admin, actor, body)
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ id: res.id })
}
