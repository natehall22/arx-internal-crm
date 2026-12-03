import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { PipelineFrame } from '@/components/pipeline/PipelineFrame'
import DealsView from '@/components/pipeline/DealsView'
import { pipelineTabs } from '@/lib/pipeline-tabs'
import { canAccessCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { CUSTOMERS_WON_PATH } from '@/lib/pipeline-tiles'

/** The Opportunities view of the Pipeline page (same address as always; the list, its filters and saved views are unchanged). */
export default async function OpportunitiesPage({ searchParams }: { searchParams?: { stage?: string } }) {
  const { profile, authUser: user } = await requireAuth()
  const effective = await resolveEffectivePermissionNames(createServiceClient(), user.id, {
    role: profile.role,
    custom_role_id: profile.custom_role_id,
  })
  const canOpenCustomers = canAccessCustomerRecordsFromPermissionNames(effective)
  // The old Customers tab (?stage=customer, bookmarks) is the Customers page now.
  if (searchParams?.stage === 'customer' && canOpenCustomers) redirect(CUSTOMERS_WON_PATH)
  // This address always shows its own view, whatever the menu rule says (the list API still decides what rows come back).
  const tabs = { ...pipelineTabs(effective, profile.role), deals: true }
  return (
    <PipelineFrame active="deals" tabs={tabs}>
      <DealsView canOpenCustomers={canOpenCustomers} />
    </PipelineFrame>
  )
}
