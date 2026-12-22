export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import { InventoryScreen, type InventoryData } from '@/components/equipment/InventoryScreen'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { resolveStockActor } from '@/lib/equipment-db'
import { listInventory, listStockVendors } from '@/lib/inventory-db'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

/** Inventory (company switch `inventory`, default off → 404). Owners / admin / operations only; everyone else 404. Rules: lib/equipment.ts. */
export default async function InventoryPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'inventory')
  const admin = createServiceClient()
  const actor = await resolveStockActor(admin, profile as never)
  if (!actor.manage) notFound()
  const list = await listInventory(admin, actor)
  if ('ok' in list) notFound()
  const initial: InventoryData = list.ready
    ? { ready: true, rows: list.rows, vendors: await listStockVendors(admin, actor.orgId) }
    : { ready: false, rows: [], vendors: [] }
  return (
    <PageShell width="detail">
      <InventoryScreen initial={initial} />
    </PageShell>
  )
}
