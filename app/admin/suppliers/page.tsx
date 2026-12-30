import SettingsShell from '@/components/admin/SettingsShell'
import { EmptyState } from '@/components/ui/empty-state'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { canManageSuppliers } from '@/lib/supplier-admin'

import SuppliersClient from './SuppliersClient'

export const dynamic = 'force-dynamic'

export default async function SuppliersPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'jobCosts')
  if (!canManageSuppliers(profile)) {
    return (
      <SettingsShell title="Vendors">
        <EmptyState title="Only owners can manage vendors." />
      </SettingsShell>
    )
  }
  return <SuppliersClient />
}
