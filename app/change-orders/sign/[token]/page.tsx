export const dynamic = 'force-dynamic'

import { createServiceClient } from '@/lib/supabase/service'
import { addedDaysOf } from '@/lib/funding/change-orders'
import { getDocumentBrand } from '@/lib/org-brand'
import { findBySigningTokenOnThisHost } from '@/lib/signing-fence'
import { esignDisclosure } from '@/lib/signing/consent'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import { CustomerNotice } from '@/components/customer/ui'
import { loadCompanyFace } from '@/lib/portal/brand'
import CustomerSigningForm from './CustomerSigningForm'

export default async function ChangeOrderSigningPage({
  params,
}: {
  params: { token: string }
}) {
  const supabase = createServiceClient()

  const changeOrder = await findBySigningTokenOnThisHost(
    supabase,
    'change-order',
    params.token,
    'id, org_id, co_number, description, customer_print_name, status, token_expires_at, updated_total, updated_remaining, original_amount, project_id'
  )

  if (!changeOrder) {
    return (
      <CustomerNotice title="Link Not Found">
        <p className="text-base">This change order link is invalid.</p>
      </CustomerNotice>
    )
  }

  const brand = await getDocumentBrand(supabase, changeOrder.org_id)
  const face = await loadCompanyFace(supabase, changeOrder.org_id)
  const company = { name: brand.casualName, phone: brand.phone, email: brand.email, ...face }

  if (!changeOrder.token_expires_at || new Date(changeOrder.token_expires_at) < new Date()) {
    return (
      <CustomerNotice title="Link Expired" company={company}>
        <p className="text-base">This signing link has expired. Please contact {brand.casualName}.</p>
      </CustomerNotice>
    )
  }

  if (changeOrder.status === 'completed') {
    return (
      <CustomerNotice title="Already Signed" company={company}>
        <p className="text-base">This change order has already been signed.</p>
      </CustomerNotice>
    )
  }

  if (changeOrder.status !== 'pending_customer') {
    return (
      <CustomerNotice title="No Longer Open" company={company}>
        <p className="text-base">This change order is no longer open for signing. Please contact {brand.casualName}.</p>
      </CustomerNotice>
    )
  }
  // The job address as the signed document prints it (the project's).
  const { data: project } = await supabase.from('projects').select('address_text').eq('id', changeOrder.project_id).eq('org_id', changeOrder.org_id).maybeSingle()
  const addedDays = await addedDaysOf(supabase, String(changeOrder.org_id), String(changeOrder.id))
  const signing = await loadSigningSettings(supabase, changeOrder.org_id)
  return (
    <CustomerSigningForm
      changeOrder={{ ...changeOrder, address: (project as { address_text?: string | null } | null)?.address_text ?? '', added_days: addedDays } as never}
      token={params.token}
      consent={signing.consentStep ? esignDisclosure({ name: brand.name, phone: brand.phone, email: brand.email }) : null}
      declineEnabled={signing.declineEnabled}
      companyName={brand.casualName}
      logoHref={face.logoHref}
      color={face.color}
      phone={brand.phone}
      email={brand.email}
    />
  )
}
