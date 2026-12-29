import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { changeOrderChoices } from '@/lib/funding/change-orders'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** GET ?jobId= → what the change order form may ask besides the price: added days, and who pays (names only). Same people as making one. */
export async function GET(request: Request) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { authUser, profile } = ctx
  const admin = createServiceClient()
  if (await resolveSalesDocAccessBarred(admin, authUser.id, profile)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const jobId = new URL(request.url).searchParams.get('jobId') || null
  if (jobId && ((await firstForeignRef(admin, profile.org_id, { jobId: ['production_jobs', jobId] })) || (await jobHiddenFrom(admin, profile, jobId)))) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  try {
    return NextResponse.json(await changeOrderChoices(admin, profile.org_id, jobId))
  } catch (e) {
    console.error('[change order choices]', jobId, e)
    return NextResponse.json({ error: 'Could not load who pays. Try again.' }, { status: 500 })
  }
}
