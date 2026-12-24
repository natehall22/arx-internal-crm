import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { ownJobIds, ownScopeOfProfile } from '@/lib/closer-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { setLotPoBudget } from '@/lib/lot-budget-db'
import { lotMoneyAccess } from '@/lib/lot-work-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST { jobIds[], budget } — the builder's budget on one lot's PO or the same budget on several ticked lots (blank clears it:
 * "not known"). jobs:edit AND lot money access (the same people who see lot dollars). Information only: nothing is refused on it.
 */
export async function POST(req: NextRequest) {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  // The same switch as the Developments board page (property tools).
  const off = await orgFeatureOffResponse(profile.org_id, 'projectTools')
  if (off) return off
  const admin = createServiceClient()
  if (categoryScopeOf(profile).limited) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  const { withMoney } = lotMoneyAccess(await resolveEffectivePermissionNames(admin, authUser.id, profile), access.canViewJobFinancials)
  if (!access.canEditJobs || !withMoney) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (!Array.isArray(b.jobIds)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const r = await setLotPoBudget(admin, profile.org_id, authUser.id, { jobIds: Array.from(await ownJobIds(admin, ownScopeOfProfile(profile), b.jobIds.filter((x): x is string => typeof x === 'string'))), budget: b.budget })
  return r.ok ? NextResponse.json({ updated: r.updated, skipped: r.skipped }) : NextResponse.json({ error: r.error }, { status: r.status })
}
