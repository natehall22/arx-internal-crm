export const dynamic = 'force-dynamic'

import { requireAuth } from '@/lib/auth'
import { redirect } from 'next/navigation'
import CoachingClient from './CoachingClient'
import { ReportsTabs } from '@/components/reports/ReportsTabs'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canAccessReportsFromPermissionNames, canExportReportsFromPermissionNames } from '@/lib/permissions'
import { hasFinancials } from '@/lib/financials-access'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { isCoachingManager } from '@/lib/coaching-access'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { COACHING_ROLES } from '@/lib/reports-tabs'
import { createServiceClient } from '@/lib/supabase/service'

const ALLOWED_ROLES: readonly string[] = COACHING_ROLES

export default async function CoachingPage() {
  const { profile } = await requireAuth()

  if (!ALLOWED_ROLES.includes(profile.role)) {
    redirect('/dashboard')
  }
  await requireOrgFeaturePage(profile.org_id, 'fullReports')

  const isManager = isCoachingManager(profile.role)

  // The other tabs follow the Reports page's own gates (403 without a reports view permission; Forecast needs financials and
  // answers 404 to a closer or a category-limited person). A failed permission read leaves only the coaching tab (no strip).
  let overview = false
  let forecast = false
  let canExport = false
  try {
    const perms = await resolveEffectivePermissionNames(createServiceClient(), profile.id, profile)
    overview = canAccessReportsFromPermissionNames(perms)
    canExport = canExportReportsFromPermissionNames(perms)
    forecast = overview && hasFinancials(perms) && seesEveryRecord(recordScopeOf(profile))
  } catch {
    overview = false
  }

  return (
    <CoachingClient
      currentUserId={profile.id}
      currentUserName={profile.full_name || 'You'}
      currentUserRole={profile.role}
      isManager={isManager}
      canReports={overview}
      canExport={canExport}
      tabs={<ReportsTabs active="coaching" overview={overview} forecast={forecast} coaching />}
    />
  )
}
