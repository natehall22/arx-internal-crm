export const dynamic = 'force-dynamic'

import { EquipmentScreen, type EquipmentData } from '@/components/equipment/EquipmentScreen'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { listEquipment, listStockPeople, resolveStockActor } from '@/lib/equipment-db'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Equipment (company switch `equipment`, default off → 404). Owners / admin / operations see and manage everything; everyone else
 * (field roles included) sees only what is assigned to them. Rules: lib/equipment.ts.
 */
export default async function EquipmentPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'equipment')
  const admin = createServiceClient()
  const actor = await resolveStockActor(admin, profile as never)
  const list = await listEquipment(admin, actor)
  const initial: EquipmentData = list.ready
    ? { ready: true, rows: list.rows, today: list.today, manage: actor.manage, people: actor.manage ? await listStockPeople(admin, actor.orgId) : [] }
    : { ready: false, rows: [], manage: actor.manage, people: [] }
  return (
    <PageShell width="detail">
      <EquipmentScreen initial={initial} />
    </PageShell>
  )
}
