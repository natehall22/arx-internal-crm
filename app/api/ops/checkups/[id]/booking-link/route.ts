import { NextResponse } from 'next/server'

import { categoryScopeOf, inScopeJobIds } from '@/lib/category-scope'
import { requireAuthApi } from '@/lib/auth'
import { issueCheckupBookingLink } from '@/lib/checkup-self-booking'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { SupportSendBlockedError } from '@/lib/support/send-guard'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Make (or remake) the customer's booking link for one checkup inspection. Same gate as every other checkup action
 * (job-board people; a category-limited person only inside their categories). A link that still works is only replaced when
 * the body says `{ rotate: true }` (otherwise 409 `live_link` + when it was made, so the screen can ask first).
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: 'Not a checkup id' }, { status: 400 })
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

  const body = (await request.json().catch(() => ({}))) as { rotate?: unknown }
  try {
    const res = await issueCheckupBookingLink(admin, profile.org_id, params.id, authUser.id, { rotate: body?.rotate === true })
    if (!res.ok) return NextResponse.json('code' in res ? { error: res.error, code: res.code, createdAt: res.createdAt } : { error: res.error }, { status: res.status })
    return NextResponse.json({ ok: true, url: res.url, expiresAt: res.expiresAt })
  } catch (e) {
    if (e instanceof SupportSendBlockedError) return NextResponse.json({ error: e.message }, { status: 403 })
    console.error('POST /api/ops/checkups/[id]/booking-link failed', e)
    return NextResponse.json({ error: 'Could not make the link' }, { status: 500 })
  }
}
