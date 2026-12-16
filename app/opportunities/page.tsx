import { redirect } from 'next/navigation'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { requireAuth } from '@/lib/auth'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { PipelineFrame } from '@/components/pipeline/PipelineFrame'
import DealsView from '@/components/pipeline/DealsView'
import { pipelineTabs } from '@/lib/pipeline-tabs'
import { wonGoesToCustomers } from '@/lib/pipeline-stage-db'
import { CUSTOMERS_BOUGHT_PATH } from '@/lib/customer-tiles'

/** The Opportunities view of the Pipeline page (same address as always; the list, its filters and saved views are unchanged). */
export default async function OpportunitiesPage({ searchParams }: { searchParams?: { stage?: string } }) {
  const { profile, authUser: user } = await requireAuth()
  const effective = await resolveEffectivePermissionNames(createServiceClient(), user.id, {
    role: profile.role,
    custom_role_id: profile.custom_role_id,
  })
  // The old Customers tab (?stage=customer, bookmarks) is the Customers page now, for people whose won deals live there; others keep them here.
  if (searchParams?.stage === 'customer' && wonGoesToCustomers(profile, effective)) redirect(CUSTOMERS_BOUGHT_PATH)
  // This address always shows its own view, whatever the menu rule says (the list API still decides what rows come back).
  const tabs = { ...pipelineTabs(effective, profile.role), deals: true }
  return (
    <PipelineFrame active="deals" tabs={tabs}>
      <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><DealsView /></MotionMemoryProvider>
    </PipelineFrame>
  )
}
