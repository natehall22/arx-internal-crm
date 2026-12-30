/**
 * Who may see job labor (server only): people with the job board (field roles never: their job board is stripped before any
 * grant by resolveEffectivePermissionNames). Dollars — labor cost, revenue, profit per crew hour, and the price book's crew
 * hours per unit (cost side) — only with reports:financials. Needs the time clock switched on for the company.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom, recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { hasFinancials } from '@/lib/financials-access'
import { loadOrgFeatures } from '@/lib/org-features'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'

/** May this person open the company-wide labor report (and so every crew's coaching card): the job board, and every record. */
export const mayOpenLaborReport = (canJobBoard: boolean, profile: Parameters<typeof recordScopeOf>[0]): boolean => canJobBoard && seesEveryRecord(recordScopeOf(profile))

export type LaborCaller = { admin: SupabaseClient; orgId: string; withMoney: boolean }

export async function laborGate(jobId?: string): Promise<{ ok: true; c: LaborCaller } | { ok: false; res: NextResponse }> {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return { ok: false, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  const orgId = profile.org_id as string
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  if (!access.canJobBoard) return { ok: false, res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  if (jobId) {
    if (await jobHiddenFrom(admin, profile, jobId)) return { ok: false, res: NextResponse.json({ error: 'Job not found' }, { status: 404 }) }
  } else if (!mayOpenLaborReport(access.canJobBoard, profile)) {
    // The report is company-wide; a closer or a person limited to some work categories gets the job page block only.
    return { ok: false, res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  const features = await loadOrgFeatures(admin, orgId)
  if (!features.timeTracking) return { ok: false, res: NextResponse.json({ error: 'The time clock is off for this company.' }, { status: 404 }) }
  return { ok: true, c: { admin, orgId, withMoney: hasFinancials(access.permissions) } }
}
