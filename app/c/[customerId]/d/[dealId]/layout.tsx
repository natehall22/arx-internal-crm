import Nav from '@/components/Nav'
import FileHeader from '@/components/customer-file/FileHeader'
import { HeaderAddActions } from '@/components/customer-file/CustomerRecords'
import { loadHeaderExtras } from '@/lib/customer-file/customer-extras'
import DesktopOnly from '@/components/customer-file/DesktopOnly'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import { requireAuth } from '@/lib/auth'
import { canDeleteDeal } from '@/lib/deal-delete-guard'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { builderBarOpts, fileBar } from '@/lib/customer-file/bar'
import { loadFileAbilities, mayStartDeal } from '@/lib/customer-file/abilities'
import { customerFileDefaultFor } from '@/lib/customer-file/redirects'
import { currentStageSection, surfaceOfSection } from '@/lib/customer-file/sections'
import { loadFile } from '@/lib/customer-file/load'
import { loadLastContacts } from '@/lib/customer-last-contact'
import { loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export default async function CustomerFileLayout({ children, params }: { children: React.ReactNode; params: { customerId: string; dealId: string } }) {
  const ctx = await loadFile(params.customerId, params.dealId)
  const admin = createServiceClient()
  const { authUser, profile } = await requireAuth()
  const { canSendForm: canSendForSignature, canEditCustomer } = await loadFileAbilities(ctx)
  // Service and builder companies: "Last contact: Nov 12 · call by Jake" under the name (roofing shows nothing new).
  const orgProfile = await loadOrgProfile(admin, ctx.viewer.orgId)
  const lastContact = orgProfile.features.servicePlans || orgProfile.features.projectTools ? ((await loadLastContacts(admin, ctx.viewer.orgId, authUser.id, [params.customerId])).get(params.customerId) ?? null) : undefined
  // A builder (new-build category, property tools on) gets the lots path up front. Anyone else: null, with no extra read.
  // Both reads are independent: run them together. The slim header read, not the Overview's full one.
  const [builder, extras] = await Promise.all([
    loadBuilderState(ctx.viewer, params.customerId, ctx.category).catch(() => null),
    loadHeaderExtras(admin, ctx.viewer, params.customerId).catch(() => null),
  ])
  // "+ Add property" and "New deal" beside the address from the first paint (the Properties card sits in the Overview section, which may be closed). No property button for a builder.
  const headerAdds = extras ? <HeaderAddActions phoneInMore customerId={params.customerId} customerName={ctx.customer.name} extras={extras} property={!builder} newDeal={mayStartDeal(ctx.viewer, canEditCustomer, ctx.profile.role)} propertiesHref={`/c/${params.customerId}/d/${params.dealId}/overview#properties`} /> : null
  const newDeal = !!extras && mayStartDeal(ctx.viewer, canEditCustomer, ctx.profile.role)
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <FileHeader ctx={ctx} canSendForSignature={canSendForSignature} canEditCustomer={canEditCustomer} lastContact={lastContact} builder={builder} propertyAdd={headerAdds} deleteDeal={canDeleteDeal(profile)} moreLinks={ctx.deal.lead_id && !customerFileDefaultFor(profile.role, orgProfile.id) ? [{ key: 'open-lead', label: 'Open the lead', href: `/leads/${ctx.deal.lead_id}` }] : []} phoneAdds={[...(extras?.access.edit && extras.propertiesReady && !builder ? ['add-property' as const] : []), ...(newDeal ? ['new-deal' as const] : [])]} />
      <div className={`mx-auto grid max-w-7xl gap-4 px-4 pt-3 sm:pt-4 lg:grid-cols-[minmax(0,1fr)_24rem] ${fileBar(ctx, builderBarOpts(ctx, builder)).show ? 'pb-28 lg:pb-4' : ''}`}>
        <main className="min-w-0">{children}</main>
        <aside className="hidden lg:block">
          <div className="sticky top-16">
            <DesktopOnly>
              <ThreadPanel customerId={params.customerId} dealId={params.dealId} canSeeMoney={ctx.canViewJobBilling} surface={surfaceOfSection(currentStageSection(ctx.stages, ctx.landing))} />
            </DesktopOnly>
          </div>
        </aside>
      </div>
    </div>
  )
}
