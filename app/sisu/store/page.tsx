export const dynamic = 'force-dynamic'

import BackLink from '@/components/BackLink'

import Nav from '@/components/Nav'
import StoreClient from '@/components/sisu/StoreClient'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export default async function StorePage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-4">
        <BackLink href="/sisu/contests" label="Contests" className="mb-3" />
        <StoreClient />
      </main>
    </div>
  )
}
