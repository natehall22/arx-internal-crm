export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'

import BackLink from '@/components/BackLink'
import Nav from '@/components/Nav'
import StoreManageClient from '@/components/sisu/StoreManageClient'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { isContestAdmin } from '@/lib/sisu-contest-rules'

/** Owner / admin only; everyone else gets the rep store. The API checks again. */
export default async function ManageStorePage() {
  const { profile } = await requireAuth({ next: '/sisu/store/manage' })
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  if (!isContestAdmin(profile)) redirect('/sisu/store')
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <main className="mx-auto max-w-3xl px-4 py-4">
        <BackLink href="/sisu/store" label="Prize store" className="mb-3" />
        <StoreManageClient />
      </main>
    </div>
  )
}
