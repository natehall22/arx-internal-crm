import { NextResponse } from 'next/server'

import { categoryScopeOf, inScopeJobIds } from '@/lib/category-scope'
import { requireAuthApi } from '@/lib/auth'
import { issueCheckupBookingLink } from '@/lib/checkup-self-booking'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { SupportSendBlockedError } from '@/lib/support/send-guard'

export const dynamic = 'force-dynamic'

/**
 * Make (or remake) the customer's booking link for one checkup inspection. Same gate as every other checkup action
 * (job-board people; a category-limited person only inside their categories). Making a new link ends the old one.
 */
export async function POST(_request: Request, { params }: { params: { id: string } }) {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { authUser, profile } = auth
  const admin = createServiceClient()
  const { canJobBoard } = await resolveOpsAccess(admin, authUser.id, profile)
  if (!canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const scope = categoryScopeOf(profile)
  if (scope.limited) {
    const { data: row } = await admin.from('job_checkups').select('production_job_id, customer_id').eq('id', params.id).eq('org_id', profile.org_id).maybeSingle()
    const r = row as { production_job_id: string; customer_id: string | null } | null
    if (!r || !(await inScopeJobIds(admin, profile.org_id, scope, [{ id: r.production_job_id, customer_id: r.customer_id }])).has(r.production_job_id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  try {
    const res = await issueCheckupBookingLink(admin, profile.org_id, params.id, authUser.id)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
    return NextResponse.json({ ok: true, url: res.url, expiresAt: res.expiresAt })
  } catch (e) {
    if (e instanceof SupportSendBlockedError) return NextResponse.json({ error: e.message }, { status: 403 })
    console.error('POST /api/ops/checkups/[id]/booking-link failed', e)
    return NextResponse.json({ error: 'Could not make the link' }, { status: 500 })
  }
}
