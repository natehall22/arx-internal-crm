import Nav from '@/components/Nav'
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
      <>
        <Nav />
        <main className="mx-auto max-w-xl p-6 text-[#2c2c2a]">
          <h1 className="look-h1 text-ui-title text-ink">Vendors</h1>
          <p className="mt-2">Only owners can manage vendors.</p>
        </main>
      </>
    )
  }
  return (
    <>
      <Nav />
      <SuppliersClient />
    </>
  )
}
