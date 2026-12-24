import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { ownJobIds, ownScopeOfProfile } from '@/lib/closer-scope'
import { setDevelopmentPo } from '@/lib/lot-po'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** POST { customerId, development, po, jobIds[] } — the builder's PO # on every listed lot that has none yet (jobs:edit). */
export async function POST(req: NextRequest) {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  if (categoryScopeOf(profile).limited) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!(await resolveOpsAccess(admin, authUser.id, profile)).canEditJobs) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof b.customerId !== 'string' || typeof b.development !== 'string' || !Array.isArray(b.jobIds)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const r = await setDevelopmentPo(admin, profile.org_id, authUser.id, { customerId: b.customerId, development: b.development, po: b.po, jobIds: Array.from(await ownJobIds(admin, ownScopeOfProfile(profile), b.jobIds.filter((x): x is string => typeof x === 'string'))) })
  return r.ok ? NextResponse.json({ updated: r.updated, skipped: r.skipped }) : NextResponse.json({ error: r.error }, { status: r.status })
}
