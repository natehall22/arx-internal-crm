/**
 * Everything the proposal page shows for one proposal, server only. ONE loader for `GET /api/proposals/[id]` and the emailed PDF
 * (lib/quotes/email-proposal.ts), so the PDF a customer is emailed is made from the same data as the one the rep downloads.
 * The caller does the access checks (sales documents, category scope) first.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { satellitePhotoHidden } from '@/lib/lead-map-pin'
import { readSalesTaxSettings, readStoredTaxLines } from '@/lib/sales-tax'
import { quoteColor, settingsOfRow } from '@/lib/company-look'
import { ORG_BRAND_COLUMNS, resolveOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { readOrgFeatureSettings, resolveOrgFeatures } from '@/lib/org-features'
import { approvalAuthorizesWork, resolveOrgProfile } from '@/lib/org-profile'
import { resolveProposalContent } from '@/lib/proposal-content'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { orgLogoHref } from '@/lib/files/files-object'

const PRIVILEGED_FINANCING_ROLES = ['admin', 'operations', 'owner']

export function stripFinancingSensitiveFields<T extends Record<string, unknown>>(
  proposal: T,
  role: string | undefined
): T {
  if (PRIVILEGED_FINANCING_ROLES.includes(role || '')) return proposal
  const next = { ...proposal }
  delete next.dealer_fee_percent
  delete next.dealer_fee_amount
  return next as T
}

export type ProposalPageData =
  | { ok: true; data: Record<string, any> }
  | { ok: false; status: 404 | 503; error: string }

export async function loadProposalPageData(
  adminClient: SupabaseClient,
  profile: { org_id: string; role: string },
  proposalId: string
): Promise<ProposalPageData> {
  // Get proposal with creator info
  const { data: proposal, error: proposalError } = await adminClient
    .from('proposals')
    .select('*, users:created_by(full_name, email, phone)')
    .eq('id', proposalId)
    .eq('org_id', profile.org_id)
    .single()

  if (proposalError || !proposal) {
    return { ok: false, status: 404, error: 'Proposal not found' }
  }

  const proposalForClient = stripFinancingSensitiveFields(
    proposal as Record<string, unknown>,
    profile.role
  )

  // Asked now so it runs beside the reads below; short, so the page does not wait on the map.
  const satelliteHidden = satellitePhotoHidden(proposal.customer_address, proposal.cover_image_url)

  // Get company info
  const { data: company } = await adminClient
    .from('orgs')
    .select(`${ORG_BRAND_COLUMNS}, logo_url, settings`)
    .eq('id', profile.org_id)
    .single()

  // Get line items
  const { data: lineItems } = await adminClient
    .from('proposal_line_items')
    .select('*')
    .eq('proposal_id', proposalId)
    .order('sort_order')

  // Get measurement data if opportunity exists
  let measurement = null
  if (proposal.opportunity_id) {
    const { data: measurementData } = await adminClient
      .from('roof_measurements')
      .select('*')
      .eq('opportunity_id', proposal.opportunity_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    measurement = measurementData
  }

  // This quote's own sale agreements: a signed one, else one still out for signature (voided ones are not read).
  const { data: saleAgreements } = await adminClient
    .from('order_form_contracts')
    .select('id, status, pdf_url')
    .eq('org_id', profile.org_id)
    .eq('proposal_id', proposalId)
    .in('agreement_type', SALE_AGREEMENT_TYPES)
    .in('status', ['completed', 'pending_customer'])
    .order('created_at', { ascending: false })
    .limit(20)
  const agreements = (saleAgreements ?? []) as Array<{ status: string; pdf_url: string | null }>
  const signedSaleAgreement = agreements.find((a) => a.status === 'completed')
  const waitingAgreement = signedSaleAgreement ? null : agreements.find((a) => a.status === 'pending_customer')

  const companyBrand = company ? resolveOrgBrand(company) : null
  const orgProfile = resolveOrgProfile(company?.settings)
  // The PDF's note is saved with the copy that goes out, so an unreadable switch is never guessed (one retry, then the page asks for a
  // reload). A company with built-in contracts never reads it.
  let approvalAuthorizes = false
  if (companyBrand && approvalAuthorizesWork(orgProfile, true, usesOriginalCompanyAssets(companyBrand))) {
    const read = () => readOrgFeatureSettings(adminClient, profile.org_id)
    const switches = await read().catch(read).catch(() => null)
    if (!switches) return { ok: false, status: 503, error: 'Could not load this just now. Please reload the page.' }
    approvalAuthorizes = resolveOrgFeatures(switches, switches.entitlements).quoteApproval
  }

  return { ok: true, data: {
    // Sales tax switched off and none on this quote: no "Sales tax (exempt)" row on the page or PDF.
    proposal: readSalesTaxSettings(company?.settings)?.enabled === false && !readStoredTaxLines(proposalForClient.tax_lines)?.length ? { ...proposalForClient, tax_exempt: false } : proposalForClient,
    lineItems: lineItems || [],
    satelliteHidden: await satelliteHidden,
    // Logo as a link through the public logo route (the browser PDF builder fetches it), never a `files` public URL.
    // `settings` is read only to find an older logo value; never send it to the browser.
    // orgs has no website column: the website comes from the org brand (lib/org-brand, settings.brand → default).
    company: company
      ? { ...omitSettings(company), website: companyBrand?.website, ...(readSalesTaxSettings(company.settings)?.enabled === false ? { sales_tax_off: true } : {}), short_name: companyBrand?.shortName, original: companyBrand ? usesOriginalCompanyAssets(companyBrand) : false, logo_url: orgLogoHref(profile.org_id, company), logo_dark_url: orgLogoHref(profile.org_id, company, { variant: 'dark' }) }
      : company,
    rep: proposalForClient.users,
    measurement,
    // The words on the PDF's cover / process / why-us pages, resolved once here (lib/proposal-content.ts) so the snapshot holds what was shown.
    content: resolveProposalContent(company, orgProfile, { approvalAuthorizes }),
    quoteColor: quoteColor(settingsOfRow(company)),
    has_completed_installation_contract: Boolean(signedSaleAgreement),
    agreement: signedSaleAgreement ? { state: 'signed', pdfUrl: signedSaleAgreement.pdf_url } : waitingAgreement ? { state: 'waiting', pdfUrl: null } : null,
  } }
}

function omitSettings<T extends { settings?: unknown }>(row: T): Omit<T, 'settings'> {
  const { settings: _settings, ...rest } = row
  return rest
}
