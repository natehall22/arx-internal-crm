import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import Nav from '@/components/Nav'
import { PageHeader } from '@/components/ui/page-header'
import LeadFormWithReferral from '@/components/LeadFormWithReferral'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { loadOrgProfile, t } from '@/lib/org-profile'
import { loadCompanyServiceChoices } from '@/lib/lead-intake-db'
import { readLeadIntakeSettings } from '@/lib/lead-intake'
import { manualLeadSourcesFor } from '@/lib/lead-sources'

export default async function NewLeadPage() {
  const { profile } = await requireAuth()
  const supabase = createServiceClient()
  const canScheduleInspection = await userHasSchedulingCreate(supabase, profile.id, profile)

  const profile_ = await loadOrgProfile(supabase, profile.org_id)
  const serviceChoices = await loadCompanyServiceChoices(supabase, profile.org_id).catch(() => [] as string[])
  const { data: orgRow } = await supabase.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
  const routingMode = readLeadIntakeSettings((orgRow?.settings ?? null) as Record<string, unknown> | null).routing.mode
  // Only a company that set up lead routing gets the Owner choice; everyone else keeps "the person typing owns it".
  let ownerChoices: Array<{ id: string; name: string }> | null = null
  if (routingMode !== 'person') {
    const { data: people } = await supabase
      .from('users')
      .select('id, full_name')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .order('full_name', { ascending: true })
    ownerChoices = (people ?? []).map((u: { id: string; full_name: string | null }) => ({ id: u.id, name: u.full_name || 'Unnamed' }))
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-8">
        <PageHeader back={{ href: '/leads', label: 'Leads' }} title="New Lead" />
        <div className="bg-white shadow rounded-lg p-4 sm:p-6">
          <LeadFormWithReferral 
            orgId={profile.org_id} 
            userId={profile.id}
            canScheduleInspection={canScheduleInspection}
            nameLabel={t(profile_, 'leadName')}
            inspectionWord={t(profile_, 'inspection').toLowerCase()}
            serviceChoices={serviceChoices}
            ownerChoices={ownerChoices}
            leadSources={manualLeadSourcesFor(profile_.hiddenLeadSources)}
          />
        </div>
        {/* Room for the pinned submit bar on a phone, under the card rather than inside it. */}
        <div aria-hidden="true" className="h-16 sm:hidden" />
      </div>
    </div>
  )
}
