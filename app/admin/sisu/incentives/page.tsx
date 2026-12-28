import { requireAuth } from '@/lib/auth'
import { redirect } from 'next/navigation'

import { getOrgFeatures, requireOrgFeaturePage } from '@/lib/org-features-server'
import AdminIncentivesClient from './AdminIncentivesClient'

type PageProps = {
  searchParams: Promise<{ tab?: string }>
}

export default async function SisuIncentivesPage({ searchParams }: PageProps) {
  // requireAuth (not raw auth.getUser): same login redirect, plus the deployment-org fence.
  const { authUser, profile } = await requireAuth()
  // Sisu incentives switched off (Settings → Features): the hub keeps only the pay tool (Setter Ramp).
  const features = await getOrgFeatures(profile.org_id)
  if (!features.incentives && features.payroll) redirect('/admin/sisu/setter-ramp')
  await requireOrgFeaturePage(profile.org_id, 'incentives')

  const params = await searchParams
  const initialTab = params.tab === 'badges' ? 'badges' : 'heats'

  return (
    <div className="rounded-xl border border-surface-line bg-gray-50 p-6 shadow-sm">
      <AdminIncentivesClient currentUserId={authUser.id} initialTab={initialTab} />
    </div>
  )
}
