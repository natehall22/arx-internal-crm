export const dynamic = 'force-dynamic'

import BackLink from '@/components/BackLink'

import Nav from '@/components/Nav'
import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import { redirect } from 'next/navigation'

import { MotionMemoryProvider } from '@/components/ui/count-to'
import { requireAuth } from '@/lib/auth'
import { motionStartFor } from '@/lib/count-motion-server'
import { contestsAvailable } from '@/lib/sisu-contests-db'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { createServiceClient } from '@/lib/supabase/service'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export default async function ContestPage({ params }: { params: { id: string } }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  // Before the contests database update only owners / admins land here (they are told what is waiting).
  if (!isContestAdmin(profile) && !(await contestsAvailable(createServiceClient(), profile.org_id))) redirect('/sisu')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-4">
        <BackLink href="/sisu/contests" label="Contests" className="mb-3" />
        <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}>
          <ContestBoardClient contestId={params.id} memoryPrefix="sisu-contest" />
        </MotionMemoryProvider>
      </main>
    </div>
  )
}
