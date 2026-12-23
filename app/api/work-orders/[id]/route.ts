import { NextRequest, NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createServiceClient } from '@/lib/supabase/service'
import { changeWorkOrderStatus, workOrderActor } from '@/lib/work-orders-db'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/work-orders/[id] — body { status, expected }: change a service work order's status (work order page).
 * Conditional on `expected` (the status the person saw); 409 when it moved. Gate: `workOrderActor`.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const actor = await workOrderActor(admin, ctx.authUser.id, ctx.profile as never)
  if (!actor) return NextResponse.json({ error: 'You do not have access to change work orders' }, { status: 403 })
  const body = (await req.json().catch(() => null)) as { status?: unknown; expected?: unknown } | null
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  try {
    const res = await changeWorkOrderStatus(admin, actor, params.id, body.status, body.expected)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
    return NextResponse.json({ status: res.status, history: res.history })
  } catch (e) {
    console.error('PATCH /api/work-orders/[id]', e)
    return NextResponse.json({ error: 'Could not change this work order' }, { status: 500 })
  }
}
