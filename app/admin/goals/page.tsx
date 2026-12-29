import { notFound } from 'next/navigation'
import SettingsShell from '@/components/admin/SettingsShell'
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
    <SettingsShell title="Goals & Forecast" subtitle="Monthly targets, scorecard and revenue forecast">
      <GoalsClient />
    </SettingsShell>
  )
}
