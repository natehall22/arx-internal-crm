export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import BuildersView from '@/components/builders/BuildersView'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { loadBuildersList, resolveBuilderViewAccess } from '@/lib/builders-db'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Sell → Builders: the company's builder customers as cards; a card opens the side panel that drills builder → developments → lots →
 * jobs. Staff only (there is no builder login). Same people as Customers, never field roles, property tools on (else 404).
 */
export default async function BuildersPage() {
  const { profile, authUser } = await requireAuth()
  const admin = createServiceClient()
  const access = await resolveBuilderViewAccess(admin, profile, authUser.id)
  if (!access) notFound()
  const list = await loadBuildersList(admin, access)
  return (
    <PageShell width="list">
      <BuildersView list={list} />
    </PageShell>
  )
}
