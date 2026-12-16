import { requireAuth } from '@/lib/auth'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect } from 'next/navigation'
import { PipelineFrame } from '@/components/pipeline/PipelineFrame'
import { pipelineTabs } from '@/lib/pipeline-tabs'
import LeadsClient from './LeadsClient'

export default async function LeadsPage() {
  const { profile, authUser: user } = await requireAuth()
  const admin = createServiceClient()

  const { fullAccess, permissionNames } = await resolveEffectivePermissionNames(admin, user.id, {
    role: profile.role,
    custom_role_id: profile.custom_role_id,
  })

  const tabs = pipelineTabs({ fullAccess, permissionNames }, profile.role)

  if (!tabs.leads) {
    redirect('/dashboard')
  }

  const canViewInbound =
    fullAccess ||
    ['admin', 'regional_manager', 'operations'].includes(profile.role) ||
    effectiveHasPermission({ fullAccess, permissionNames }, 'leads:view_inbound') ||
    effectiveHasPermission({ fullAccess, permissionNames }, 'leads:manage_inbound') ||
    effectiveHasPermission({ fullAccess, permissionNames }, 'leads:claim_inbound')

  const { data: campaigns } = await admin
    .from('campaigns')
    .select('id, name')
    .eq('org_id', profile.org_id)
    .eq('is_active', true)
    .order('name')

  const { data: leadSources } = await admin
    .from('lead_sources')
    .select('id, name')
    .eq('org_id', profile.org_id)
    .order('name')

  let users: { id: string; full_name: string }[] = []
  if (['admin', 'regional_manager', 'sales_manager'].includes(profile.role)) {
    const { data: usersData } = await admin
      .from('users')
      .select('id, full_name')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .order('full_name')
    users = usersData || []
  }

  return (
    <PipelineFrame active="leads" tabs={tabs}>
      <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}>
      <LeadsClient
        profile={profile}
        canViewInbound={canViewInbound}
        campaigns={campaigns || []}
        leadSources={leadSources || []}
        users={users}
      />
      </MotionMemoryProvider>
    </PipelineFrame>
  )
}
