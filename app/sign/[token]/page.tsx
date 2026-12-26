export const dynamic = 'force-dynamic'

import Link from 'next/link'

import { CustomerNotice, CUSTOMER_PRIMARY, type CustomerFace } from '@/components/customer/ui'
import { getAuthContext } from '@/lib/auth'
import SignerFlow, { type SignerField } from '@/components/signing/SignerFlow'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCompanyFace } from '@/lib/portal/brand'
import { parseAutoValue } from '@/lib/signing/requests/auto-dates'
import { getDocumentBrand } from '@/lib/org-brand'
import { esignDisclosure } from '@/lib/signing/consent'
import { findSignerByToken, requestExpired } from '@/lib/signing/requests/db'
import { canSignNow, signingWave } from '@/lib/signing/requests/types'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import { createServiceClient } from '@/lib/supabase/service'

function Message({ title, body, company }: { title: string; body: string; company?: CustomerFace }) {
  return (
    <CustomerNotice title={title} company={company}>
      <p className="text-base">{body}</p>
    </CustomerNotice>
  )
}

/** A signer's own link: /sign/<token>. Public (the token is the credential), host-fenced, company brand only. */
export default async function SignPage({ params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const found = await findSignerByToken(admin, params.token)
  if (!found) return <Message title="Link not found" body="This signing link is not valid. Please ask the sender for a new one." />
  const { signer, request, signers, fields } = found
  const brand = await getDocumentBrand(admin, request.org_id)
  const face = await loadCompanyFace(admin, request.org_id)
  const company = { name: brand.name, phone: brand.phone, email: brand.email, ...face }
  if (request.status === 'voided') return <Message company={company} title="No longer open" body={`${brand.name} cancelled this document. Please contact them if you have questions.`} />
  if (request.status === 'declined') return <Message company={company} title="Not signed" body={`This document was declined, so it is closed. Please contact ${brand.name}.`} />
  if (request.status === 'pending' && signer.status !== 'signed' && requestExpired(request)) return <Message company={company} title="This link has expired" body={`Please ask ${brand.name} to send you a new one.`} />

  // The company's own countersignature is made signed in, as the named staff user.
  if (signer.is_company && signer.status !== 'signed' && request.status === 'pending') {
    const auth = await getAuthContext().catch(() => null)
    if (!auth || auth.authUser.id !== signer.company_user_id) {
      return (
        <CustomerNotice title="Sign in to countersign" company={company}>
          <p className="mb-4 text-base">This one is signed by {signer.name} with their {brand.name} login.</p>
          <Link href={`/login?next=${encodeURIComponent(`/sign/${params.token}`)}`} className={`${CUSTOMER_PRIMARY} inline-flex items-center justify-center`}>Sign in</Link>
        </CustomerNotice>
      )
    }
  }
  const settings = await loadSigningSettings(admin, request.org_id)
  const roleLabels = new Map(signers.map((s) => [s.role_key, s.role_label]))
  const view: SignerField[] = fields.map((f) => ({ id: f.id, roleKey: f.role_key, kind: f.kind, page: f.page, x: f.x, y: f.y, w: f.w, h: f.h, required: f.required, ...(f.label ? { label: f.label } : {}), ...(f.kind === 'date' && parseAutoValue(f.value) ? { auto: parseAutoValue(f.value)!.auto } : {}), mine: f.role_key === signer.role_key, roleLabel: roleLabels.get(f.role_key) ?? '' }))
  const turn = request.status === 'pending' && signer.status !== 'signed' ? canSignNow(request.signing_order, signers, signer.id) : true
  const earlier = signers.filter((s) => signingWave(request.signing_order, s, signers) < signingWave(request.signing_order, signer, signers) && s.status !== 'signed').sort((a, b) => a.order_index - b.order_index)[0]
  return (
    <SignerFlow
      token={params.token}
      title={request.title}
      companyName={brand.name}
      logoHref={face.logoHref}
      color={face.color}
      phone={brand.phone}
      email={brand.email}
      signerName={signer.name}
      roleLabel={signer.role_label}
      fields={view}
      timeZone={await loadOrgTimeZone(admin, request.org_id)}
      consent={settings.consentStep ? esignDisclosure({ name: brand.name, phone: brand.phone, email: brand.email }) : null}
      declineEnabled={settings.declineEnabled}
      alreadySigned={signer.status === 'signed'}
      completed={request.status === 'completed'}
      waitingFor={!turn && earlier ? earlier.role_label : null}
    />
  )
}
