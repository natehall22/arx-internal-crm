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
  // Cycles are gone (2026-12-30): a saved link to them lands on what replaced their payout queue.
  if (params.tab === 'cycles') redirect('/admin/sisu/incentives?tab=prizes')
  const initialTab = params.tab === 'badges' || params.tab === 'prizes' ? params.tab : 'heats'

  return (
    <AdminIncentivesClient currentUserId={authUser.id} initialTab={initialTab} />
  )
}
