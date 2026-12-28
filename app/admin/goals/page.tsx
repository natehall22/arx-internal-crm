import { notFound } from 'next/navigation'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'
import GoalsClient from './GoalsClient'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export default async function AdminGoalsPage() {
  const { profile } = await requireAuth()
  if (!isOrgSuperuserRoleSlug(profile.role)) {
    notFound()
  }
  await requireOrgFeaturePage(profile.org_id, 'fullReports')

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="mx-auto max-w-7xl px-4 py-8 max-sm:py-3 sm:px-6 lg:px-8">
        <SettingsBackLink />
        <div className="mb-8 max-sm:mb-3">
          <h1 className="look-h1 text-ui-title text-ink">Goals &amp; Forecast</h1>
          <p className="mt-2 text-gray-600 max-sm:mt-0 max-sm:text-sm">Monthly targets, scorecard, and revenue forecasting</p>
        </div>
        <GoalsClient />
      </div>
    </div>
  )
}
