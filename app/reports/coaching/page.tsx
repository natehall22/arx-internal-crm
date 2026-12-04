export const dynamic = 'force-dynamic'

import { requireAuth } from '@/lib/auth'
import { redirect } from 'next/navigation'
import Nav from '@/components/Nav'
import CoachingClient from './CoachingClient'
import { ReportsTabs } from '@/components/reports/ReportsTabs'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canAccessReportsFromPermissionNames } from '@/lib/permissions'
import { hasFinancials } from '@/lib/financials-access'
import { COACHING_ROLES } from '@/lib/reports-tabs'
import { createServiceClient } from '@/lib/supabase/service'

const ALLOWED_ROLES: readonly string[] = COACHING_ROLES

export default async function CoachingPage() {
  const { profile } = await requireAuth()

  if (!ALLOWED_ROLES.includes(profile.role)) {
    redirect('/dashboard')
  }

  const isManager = ['admin', 'sales_manager', 'setter_manager', 'regional_manager'].includes(profile.role)

  // The other tabs follow the Reports page's own gates (it answers 403 without a reports view permission; Forecast needs financials).
  const perms = await resolveEffectivePermissionNames(createServiceClient(), profile.id, profile)
  const reportsAccess = canAccessReportsFromPermissionNames(perms)

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8">
        <ReportsTabs active="coaching" overview={reportsAccess} forecast={reportsAccess && hasFinancials(perms)} coaching />
      </div>
      <CoachingClient
        currentUserId={profile.id}
        currentUserName={profile.full_name || 'You'}
        currentUserRole={profile.role}
        isManager={isManager}
      />
    </div>
  )
}
