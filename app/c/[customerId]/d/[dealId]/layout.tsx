import Nav from '@/components/Nav'
import FileHeader from '@/components/customer-file/FileHeader'
import { loadHeaderExtrasOnce } from '@/lib/customer-file/customer-extras'
import { requireAuth } from '@/lib/auth'
import { canDeleteDeal } from '@/lib/deal-delete-guard'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { builderBarOpts, fileBar } from '@/lib/customer-file/bar'
import { loadFileAbilities, mayStartDeal } from '@/lib/customer-file/abilities'
import { customerFileDefaultFor } from '@/lib/customer-file/redirects'
import { loadFile } from '@/lib/customer-file/load'
import { loadFileMoneyOnce, loadLastContactOnce } from '@/lib/customer-file/header-money'
import { loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export default async function CustomerFileLayout({ children, params }: { children: React.ReactNode; params: { customerId: string; dealId: string } }) {
  const ctx = await loadFile(params.customerId, params.dealId)
  const admin = createServiceClient()
  const { profile } = await requireAuth()
  const { canSendForm: canSendForSignature, canEditCustomer } = await loadFileAbilities(ctx)
  const orgProfile = await loadOrgProfile(admin, ctx.viewer.orgId)
  // A builder (new-build category, property tools on) gets the lots path up front. Anyone else: null, with no extra read.
  // Both reads are independent: run them together. The slim header read (shared with the page's Property card), not the Overview's full one.
  const [builder, extras, moneyRead, lastContact] = await Promise.all([
    loadBuilderState(ctx.viewer, params.customerId, ctx.category).catch(() => null),
    loadHeaderExtrasOnce(admin, ctx.viewer, params.customerId).catch(() => null),
    loadFileMoneyOnce(params.customerId, params.dealId).catch(() => null),
    loadLastContactOnce(params.customerId, ctx.viewer.orgId).catch(() => undefined),
  ])
  const newDeal = !!extras && mayStartDeal(ctx.viewer, canEditCustomer, ctx.profile.role)
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <FileHeader ctx={ctx} money={moneyRead?.header ?? null} lastContact={lastContact} canSendForSignature={canSendForSignature} canEditCustomer={canEditCustomer} builder={builder} deleteDeal={canDeleteDeal(profile)} moreLinks={ctx.deal.lead_id && !customerFileDefaultFor(profile.role, orgProfile.id) ? [{ key: 'open-lead', label: 'Open the lead', href: `/leads/${ctx.deal.lead_id}` }] : []} phoneAdds={[...(extras?.access.edit && extras.propertiesReady && !builder ? ['add-property' as const] : []), ...(newDeal ? ['new-deal' as const] : [])]} />
      <div className={`mx-auto max-w-7xl px-4 pt-3 sm:pt-4 ${fileBar(ctx, builderBarOpts(ctx, builder)).show ? 'pb-28 lg:pb-4' : 'pb-4'}`}>
        <main className="min-w-0">{children}</main>
      </div>
    </div>
  )
}
