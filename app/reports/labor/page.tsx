import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { loadOrgFeatures } from '@/lib/org-features'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { loadClockConfig } from '@/lib/time-tracking-db'
import { localYmd } from '@/lib/time-tracking'

import LaborReportClient from './LaborReportClient'

export const dynamic = 'force-dynamic'

/** Labor hours by job and the averages (crew hours per pallet / unit). Job board people; dollars only with reports:financials (the API decides). */
export default async function LaborReportPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const orgId = profile.org_id as string
  const [access, features] = await Promise.all([resolveOpsAccess(admin, authUser.id, profile), loadOrgFeatures(admin, orgId)])
  if (!access.canJobBoard || !features.timeTracking || categoryScopeOf(profile).limited) redirect('/reports')
  const { timeZone } = await loadClockConfig(admin, orgId)
  const now = Date.now()
  return (
    <>
      <Nav />
      <LaborReportClient defaultFrom={localYmd(now - 29 * 86_400_000, timeZone)} defaultTo={localYmd(now, timeZone)} />
    </>
  )
}
