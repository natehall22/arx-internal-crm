import { NextRequest, NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createServiceClient } from '@/lib/supabase/service'
import { addWorkOrderComment, workOrderActor } from '@/lib/work-orders-db'

export const dynamic = 'force-dynamic'

/** POST /api/work-orders/[id]/comments — body { comment, is_internal }: add a comment (work order page). Gate: `workOrderActor`. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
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
  const body = (await req.json().catch(() => null)) as { comment?: unknown; is_internal?: unknown } | null
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  try {
    const res = await addWorkOrderComment(admin, actor, params.id, body.comment, body.is_internal)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
    return NextResponse.json({ comment: res.comment })
  } catch (e) {
    console.error('POST /api/work-orders/[id]/comments', e)
    return NextResponse.json({ error: 'Could not save the comment' }, { status: 500 })
  }
}
