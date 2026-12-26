export const dynamic = 'force-dynamic'

import { createServiceClient } from '@/lib/supabase/service'
import { customerSignedDocPath } from '@/lib/files/files-object'
import { getDocumentBrand } from '@/lib/org-brand'
import { findBySigningTokenOnThisHost } from '@/lib/signing-fence'
import { noticeOfCancellation } from '@/lib/contracts/terms'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { esignDisclosure } from '@/lib/signing/consent'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import { contractDocumentTitle, ensureEnvelope } from '@/lib/signing/envelope'
import { CustomerNotice, CUSTOMER_PRIMARY, given } from '@/components/customer/ui'
import { loadCompanyFace } from '@/lib/portal/brand'
import CustomerSigningForm from './CustomerSigningForm'

export default async function ContractSigningPage({
  params,
}: {
  params: { token: string }
}) {
  const supabase = createServiceClient()

  const contract = await findBySigningTokenOnThisHost(supabase, 'contract', params.token)

  // Company identity from the contract's org (no contract → the default identity).
  const brand = await getDocumentBrand(supabase, contract?.org_id)

  const company = { name: brand.name, ...(contract ? await loadCompanyFace(supabase, contract.org_id) : { logoHref: null, color: '' }) }

  if (!contract) {
    return (
      <CustomerNotice title="Contract Not Found" company={company}>
        <p className="text-base">This contract link is invalid or has been removed. Please contact {brand.name} for assistance.</p>
      </CustomerNotice>
    )
  }

  if (new Date(contract.token_expires_at) < new Date()) {
    return (
      <CustomerNotice title="Link Expired" company={company}>
        <p className="text-base">This contract signing link has expired. Please contact {brand.name} to request a new link.</p>
        {given(brand.phone) || brand.email ? (
          <p className="mt-4 break-words text-base">
            {given(brand.phone) ? <span className="block">Phone: {brand.phone}</span> : null}
            {brand.email ? <span className="block">Email: {brand.email}</span> : null}
          </p>
        ) : null}
      </CustomerNotice>
    )
  }

  if (contract.status === 'completed') {
    const agreementLabel = contract.agreement_type === 'contingency' ? 'agreement' : 'contract'

    return (
      <CustomerNotice title="Agreement Already Signed" company={company}>
        <p className="text-base">This {agreementLabel} has already been signed. A copy has been sent to your email.</p>
        {contract.pdf_url && (
          <a
            href={customerSignedDocPath('contract', params.token)}
            target="_blank"
            rel="noopener noreferrer"
            className={`${CUSTOMER_PRIMARY} mt-4 inline-flex items-center`}
          >
            Download Signed Agreement
          </a>
        )}
      </CustomerNotice>
    )
  }

  if (contract.status === 'voided') {
    // A customer who declined sees that, not "voided" (the company's own words for what happened).
    const env = contract.customer_signed_at ? null : await ensureEnvelope(supabase, 'contract', contract).catch(() => 'not_ready' as const)
    if (env && env !== 'not_ready' && env.status === 'declined') {
      return (
        <CustomerNotice title="You declined to sign" company={company}>
          <p className="text-base">{brand.name} has been told. Please contact them if you change your mind.</p>
        </CustomerNotice>
      )
    }
    return (
      <CustomerNotice title="Contract Voided" company={company}>
        <p className="text-base">This contract has been voided and is no longer valid. Please contact {brand.name} for more information.</p>
      </CustomerNotice>
    )
  }

  // Shown as if signed now — the PDF computes the same notice from the signing time.
  const cancellationNotice = noticeOfCancellation(new Date().toISOString(), brand, await loadOrgTimeZone(supabase, contract.org_id))

  // The page gets the contract, never the stored token columns (hash, encrypted copy, old plaintext).
  const { signing_token: _t, signing_token_hash: _h, signing_token_enc: _e, ...contractForPage } = contract
  void _t; void _h; void _e

  const signing = await loadSigningSettings(supabase, contract.org_id)
  // The agreement's name as this contract carries it (frozen by its envelope once sent).
  const agreementLabel = await contractDocumentTitle(supabase, 'contract', contract)
  const consent = signing.consentStep && !contract.quote_approval_id ? esignDisclosure({ name: brand.name, phone: brand.phone, email: brand.email }) : null

  return (
    <CustomerSigningForm
      contract={contractForPage as never}
      token={params.token}
      brand={brand}
      cancellationNotice={cancellationNotice}
      consent={consent}
      declineEnabled={signing.declineEnabled && !contract.quote_approval_id}
      agreementLabel={agreementLabel}
      logoHref={company.logoHref}
      color={company.color}
    />
  )
}
