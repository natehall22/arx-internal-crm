export const dynamic = 'force-dynamic'

import Nav from '@/components/Nav'
import ContestsClient from '@/components/sisu/ContestsClient'
import { redirect } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { contestsAvailable } from '@/lib/sisu-contests-db'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { createServiceClient } from '@/lib/supabase/service'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

export default async function ContestsPage() {
  const { profile } = await requireAuth({ next: '/sisu/contests' })
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  // Before the contests database update only owners / admins land here (they are told what is waiting).
  if (!isContestAdmin(profile) && !(await contestsAvailable(createServiceClient(), profile.org_id))) redirect('/sisu')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-7xl px-4 py-4 sm:px-6 lg:px-8">
        <ContestsClient />
      </main>
    </div>
  )
}
