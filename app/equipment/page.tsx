export const dynamic = 'force-dynamic'

import { EquipmentScreen } from '@/components/equipment/EquipmentScreen'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { resolveStockActor } from '@/lib/equipment-db'
import { loadEquipmentPageData } from '@/lib/equipment-page-data'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Fleet & equipment (company switch `equipment`, default off → 404). Owners / admin / operations see and manage everything; everyone
 * else (field roles included) sees only what is assigned to them or their crew. Rules: lib/equipment.ts.
 */
export default async function EquipmentPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'equipment')
  const admin = createServiceClient()
  const actor = await resolveStockActor(admin, profile as never)
  const initial = await loadEquipmentPageData(admin, actor)
  return (
    <PageShell width="list">
      <EquipmentScreen initial={initial} />
    </PageShell>
  )
}
