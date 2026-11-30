/** Who may do what with a lot job's work lines (server only). Add / change quantity / remove = jobs:edit; see or change money = money access. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials, hasMoneyRecord } from '@/lib/financials-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { NextResponse } from 'next/server'

export type LotWorkCaller = { admin: SupabaseClient; orgId: string; userId: string; canEdit: boolean; canSeeBoard: boolean; withMoney: boolean; mayChangePrice: boolean }

export async function lotWorkGate(jobId: string): Promise<{ ok: true; c: LotWorkCaller } | { ok: false; res: NextResponse }> {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return { ok: false, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  if (await jobHiddenFrom(admin, profile, jobId)) return { ok: false, res: NextResponse.json({ error: 'Job not found' }, { status: 404 }) }
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  const mayChangePrice = !perms.denied?.has('money:record') && (hasMoneyRecord(perms) || hasFinancials(perms))
  return { ok: true, c: { admin, orgId: profile.org_id as string, userId: authUser.id, canEdit: access.canEditJobs, canSeeBoard: access.canJobBoard || access.canEditJobs, withMoney: mayChangePrice || access.canViewJobFinancials, mayChangePrice } }
}
