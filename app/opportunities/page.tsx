import { requireAuth } from '@/lib/auth'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { PipelineFrame } from '@/components/pipeline/PipelineFrame'
import DealsView from '@/components/pipeline/DealsView'
import { pipelineTabs } from '@/lib/pipeline-tabs'

/** The Opportunities view of the Pipeline page (same address as always; the list, its filters and saved views are unchanged). */
export default async function OpportunitiesPage() {
  const { profile, authUser: user } = await requireAuth()
  const effective = await resolveEffectivePermissionNames(createServiceClient(), user.id, {
    role: profile.role,
    custom_role_id: profile.custom_role_id,
  })
  // This address always shows its own view, whatever the menu rule says (the list API still decides what rows come back).
  const tabs = { ...pipelineTabs(effective, profile.role), deals: true }
  return (
    <PipelineFrame active="deals" tabs={tabs}>
      <DealsView />
    </PipelineFrame>
  )
}
