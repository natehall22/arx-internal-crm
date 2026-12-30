import { redirect } from 'next/navigation'

import PointsSettingsClient from '@/components/sisu/PointsSettingsClient'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { loadPointsSettings } from '@/lib/sisu-work-points-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Owner / admin: what each action is worth, and the focus. The API checks again. */
export default async function SisuPointsPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  const initial = await loadPointsSettings(createServiceClient(), profile.org_id, profile)
  if (!initial) redirect('/sisu')
  return <PointsSettingsClient initial={initial} />
}
