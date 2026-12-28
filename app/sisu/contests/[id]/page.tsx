export const dynamic = 'force-dynamic'

import BackLink from '@/components/BackLink'

import Nav from '@/components/Nav'
import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import { redirect } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { contestsAvailable } from '@/lib/sisu-contests-db'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { createServiceClient } from '@/lib/supabase/service'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export default async function ContestPage({ params }: { params: { id: string } }) {
  const { profile } = await requireAuth({ next: `/sisu/contests/${encodeURIComponent(params.id)}` })
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  // Before the contests database update only owners / admins land here (they are told what is waiting).
  if (!isContestAdmin(profile) && !(await contestsAvailable(createServiceClient(), profile.org_id))) redirect('/sisu')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-5xl px-4 py-4 sm:px-6 lg:px-8">
        <BackLink href="/sisu/contests" label="Contests" className="mb-3" />
          <ContestBoardClient contestId={params.id} />
      </main>
    </div>
  )
}
