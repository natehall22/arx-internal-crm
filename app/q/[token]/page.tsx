import type { Metadata } from 'next'

import { signingTokenOf } from '@/lib/signing-tokens'
import { orgAppUrl } from '@/lib/company-links'
import { customerSignedDocPath } from '@/lib/files/files-object'
import { loadOrgFeatures } from '@/lib/org-features'
import { depositStateFor, finalizeApproval, loadApproval } from '@/lib/quotes/approve'
import { resolvePublicQuoteLink, touchQuoteLink } from '@/lib/quotes/links'
import { approvalOneTimeCents } from '@/lib/quotes/recurring'
import { approvalPdfPath } from '@/lib/quotes/approval-pdf-path'
import { buildQuoteView, companyForQuote, loadQuoteContext, loadQuotePhotos, type QuoteView } from '@/lib/quotes/load'
import { customerQuotePagesOn, softWashOnlyQuotes } from '@/lib/soft-wash'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import QuoteClient from '@/components/quotes/QuoteClient'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = { title: 'Your quote', robots: { index: false, follow: false }, referrer: 'no-referrer' }

/**
 * The customer's quote page (no login, no Nav, the company's brand only). A bad / expired / revoked token, a link opened on
 * another company's address, or a company with the switch off all look the same: "not active".
 */
export default async function QuotePage({ params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const link = await resolvePublicQuoteLink(admin, params.token)
  const features = link ? await loadOrgFeatures(admin, link.org_id) : null
  if (!link || !features || !customerQuotePagesOn(features)) return <QuoteClient token={params.token} view={null} />
  const orgId = link.org_id
  const ctx = await loadQuoteContext(admin, orgId, link.proposal_id)
  // Only the door soft wash is on: no other quote is served here.
  if (!ctx || (softWashOnlyQuotes(features) && !ctx.softWash)) return <QuoteClient token={params.token} view={null} />
  await touchQuoteLink(admin, link).catch(() => null)
  const p = ctx.proposal
  await orgDb(admin, orgId).from('proposals').update({ viewed_at: new Date().toISOString() }).eq('id', p.id).is('viewed_at', null)

  let approval = await loadApproval(admin, orgId, p.id)
  // An approval that stopped half way is finished the next time anyone opens the page.
  if (approval && !approval.finalized_at) {
    await finalizeApproval(admin, orgId, approval.id, { pageUrl: `${await orgAppUrl(orgId)}/q/${params.token}` })
    approval = await loadApproval(admin, orgId, p.id)
  }
  const company = await companyForQuote(admin, orgId)
  let state: QuoteView['state'] = 'open'
  let approvalView: QuoteView['approval'] = null
  if (approval) {
    state = 'approved'
    let copyHref: string | null = null
    if (approval.contract_id) {
      const { data: c } = await orgDb(admin, orgId).from('order_form_contracts').select('signing_token, signing_token_enc, pdf_url').eq('id', approval.contract_id).maybeSingle()
      const row = c as { signing_token?: string | null; signing_token_enc?: string | null; pdf_url?: string | null } | null
      const copyToken = signingTokenOf(row)
      if (copyToken && row?.pdf_url) copyHref = customerSignedDocPath('contract', copyToken)
    } else if (approval.finalized_at && (await approvalPdfPath(admin, orgId, approval))) {
      // A plan-only approval has no contract: the copy comes through the quote link itself.
      copyHref = `/api/q/${params.token}/pdf`
    }
    const dep = approval.finalized_at ? await depositStateFor(admin, orgId, approval) : null
    approvalView = {
      typedName: approval.typed_name,
      approvedAt: approval.approved_at,
      // The one-time total the customer sees; a plan-only approval stores its recurring estimate in total_cents as a placeholder, so this reads 0 there.
      totalCents: approvalOneTimeCents(approval),
      depositCents: approval.deposit_cents,
      taxCents: approval.tax_cents,
      chosenNames: [...approval.snapshot.lines.filter((l) => l.chosen && l.optional).map((l) => l.name), ...(approval.snapshot.recurring ?? []).filter((r) => r.chosen && r.optional).map((r) => r.name)],
      depositState: !dep ? 'pending' : dep.state,
      canPayOnline: dep?.canPayOnline ?? false,
      copyHref,
    }
  } else if (p.expires_at && Date.parse(p.expires_at) < Date.now()) state = 'expired'
  else if (!['draft', 'sent', 'viewed'].includes(String(p.status))) state = 'unavailable'
  return <QuoteClient token={params.token} view={buildQuoteView({ ctx, state, company, approval: approvalView, photos: await loadQuotePhotos(admin, orgId, ctx) })} />
}
