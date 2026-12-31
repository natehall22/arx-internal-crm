import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { crewCoachingAccess } from '@/lib/crew-coaching-access'
import { loadOrgFeatures } from '@/lib/org-features'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { loadClockConfig } from '@/lib/time-tracking-db'
import { localYmd } from '@/lib/time-tracking'
import { addDaysYmd } from '@/lib/payroll-week-schedule'

import LaborReportClient from './LaborReportClient'

export const dynamic = 'force-dynamic'

/** Labor hours by job and the averages (crew hours per pallet / unit). Job board people; dollars only with reports:financials (the API decides). */
export default async function LaborReportPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const orgId = profile.org_id as string
  const [access, features] = await Promise.all([resolveOpsAccess(admin, authUser.id, profile), loadOrgFeatures(admin, orgId)])
  if (!access.canJobBoard || !features.timeTracking || !seesEveryRecord(recordScopeOf(profile))) redirect('/reports')
  await requireOrgFeaturePage(orgId, 'fullReports')
  const { timeZone } = await loadClockConfig(admin, orgId)
  // The last 30 company days: today in the company zone, minus 29 calendar days (never now − 29 × 24 h, which slips a day around clock changes).
  const today = localYmd(Date.now(), timeZone)
  // The way to Team Coaching's crews, for people whose role has no coaching tab.
  const crews = await crewCoachingAccess(admin, profile).catch(() => null)
  return (
    <>
      <Nav />
      <LaborReportClient defaultFrom={addDaysYmd(today, -29)} defaultTo={today} crewsHref={crews ? '/reports/coaching?view=crews' : undefined} />
    </>
  )
}
