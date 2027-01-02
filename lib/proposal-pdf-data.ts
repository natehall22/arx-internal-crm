/**
 * What the proposal PDF is made from: the exact data object the renderer (components/ProposalPDFv2) is fed. Pure and browser-safe.
 * ONE builder for the proposal page's download / snapshot and the emailed PDF (lib/quotes/email-proposal.ts). Images stay as
 * paths / URLs (never bytes); lib/proposal-pdf-images.ts fills them in for the render.
 */
import { filesObjectHrefOrExternal } from '@/lib/files/files-object'
import type { ProposalPdfContent } from '@/lib/proposal-content'
import { getProposalCustomerPricing } from '@/lib/proposal-pricing-visibility'
import type { ProposalPdfSnapshot } from '@/lib/proposal-snapshots'
import { isCountedLine, staffPdfUnpriced } from '@/lib/quotes/pricing'

export function proposalPdfFilename(p: { proposal_number: string; customer_name: string }): string {
  return `${p.proposal_number}_${p.customer_name.replace(/\s+/g, '_')}.pdf`
}

export function buildProposalSnapshot(input: {
  proposal: any
  lineItems: any[]
  measurement: any
  company: any
  content: ProposalPdfContent | null
  rep: any
  inspectionNotes: string[]
  satelliteHidden: boolean
  theme: 'dark' | 'print'
}): ProposalPdfSnapshot {
  const { proposal, lineItems, measurement, company, content, rep, inspectionNotes, satelliteHidden, theme } = input
  // Use custom cover image if set, otherwise fall back to satellite image
  // A `files`-bucket cover goes through the signed-read route (same origin, session cookie); anything else as stored.
  let propertyImageUrl = filesObjectHrefOrExternal(proposal.cover_image_url) ?? undefined
  
  if (!propertyImageUrl) {
    // Generate satellite image URL as fallback
    propertyImageUrl = !satelliteHidden && proposal.customer_address && process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
      ? `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(proposal.customer_address)}&zoom=19&size=800x400&maptype=satellite`
      : undefined
  }

  // Images stay as paths / URLs in the record; the shared renderer fetches them for the PDF (components/proposal-pdf-render.tsx).
  // logo_dark_url is kept only where it changes the render (dark theme, an actual dark logo), so print snapshots and
  // orgs without a dark logo hash exactly as before (lib/proposal-snapshots.ts dedupes on the content hash).
  const companyForPdf = company ? { ...company } : undefined
  if (companyForPdf && (theme !== 'dark' || !companyForPdf.logo_dark_url || companyForPdf.logo_dark_url === companyForPdf.logo_url)) delete companyForPdf.logo_dark_url

  const pricing = getProposalCustomerPricing(proposal)

  const pdfDataV2 = {
    proposal: {
      id: proposal.id,
      proposal_number: proposal.proposal_number,
      customer_name: proposal.customer_name,
      customer_email: proposal.customer_email,
      customer_phone: proposal.customer_phone,
      customer_address: proposal.customer_address,
      title: proposal.title,
      status: proposal.status,
      subtotal: proposal.subtotal,
      discount_amount: proposal.discount_amount,
      discount_percent: proposal.discount_percent,
      tax_rate: proposal.tax_rate,
      tax_amount: proposal.tax_amount,
      tax_lines: proposal.tax_lines ?? null,
      tax_exempt: proposal.tax_exempt ?? null,
      total: pricing.quotedTotal,
      show_only_total_investment: pricing.showOnlyTotalInvestment,
      scope_of_work: proposal.scope_of_work,
      created_at: proposal.created_at,
    },
    // An option the customer has not been sold (unticked on a quote) never prints; roofing has none, so no change.
    // Only the fields the renderer reads (ProposalPDFData): the full rows carry the measurement's raw geometry (often past the
    // snapshot size cap, so no history was kept) and internal line columns the customer never sees.
    lineItems: lineItems
      .filter((li) => isCountedLine(li as { is_optional?: boolean | null; optional_default_on?: boolean | null }))
      .map((li) => ({ id: li.id, category: li.category, name: li.name, unit: li.unit, quantity: li.quantity, unit_price: li.unit_price, line_total: li.line_total, is_adder: li.is_adder, show_to_customer: li.show_to_customer })),
    measurement: measurement
      ? { total_squares: measurement.total_squares, total_area_sqft: measurement.total_area_sqft, predominant_pitch: measurement.predominant_pitch, facet_count: measurement.facet_count }
      : measurement,
    company: companyForPdf,
    // Resolved words for the cover / process / why-us pages: stored with the snapshot so a rebuilt PDF reads the same.
    ...(content ? { content } : {}),
    rep,
    photos: {
      property: propertyImageUrl,
    },
    inspectionNotes: inspectionNotes.length > 0 ? inspectionNotes : undefined,
    ...(pricing.financing ? { financing: pricing.financing } : {}),
    // Added only then, so every priced quote's record hashes as before.
    ...(staffPdfUnpriced(lineItems, Number(proposal.total) || 0, proposal.discount_percent, proposal.discount_amount) ? { unpriced: true } : {}),
  }
  return { v: 1, theme, data: pdfDataV2 as unknown as Record<string, unknown> }
}
