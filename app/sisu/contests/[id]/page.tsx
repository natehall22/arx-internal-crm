export const dynamic = 'force-dynamic'

import BackLink from '@/components/BackLink'

import Nav from '@/components/Nav'
import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export default async function ContestPage({ params }: { params: { id: string } }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-4">
        <BackLink href="/sisu/contests" label="Contests" className="mb-3" />
        <ContestBoardClient contestId={params.id} />
      </main>
    </div>
  )
}
