export const dynamic = 'force-dynamic'

import Nav from '@/components/Nav'
import ContestsClient from '@/components/sisu/ContestsClient'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export default async function ContestsPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-4">
        <ContestsClient />
      </main>
    </div>
  )
}
