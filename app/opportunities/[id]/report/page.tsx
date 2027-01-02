export const dynamic = 'force-dynamic'

import { dealHiddenFrom } from '@/lib/category-scope'
import { redirect, notFound } from 'next/navigation'
import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { REPORT_EDIT_ROLES } from '@/lib/inspection-report/types'
import {
  attachSignedUrls,
  fetchReportPhotos,
  getOrCreateReport,
  normalizeReportDocForOrg,
} from '@/lib/inspection-report/server'
import { getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { getOrgFeatures } from '@/lib/org-features-server'
import { loadOrgProfile, roofSectionsAvailable } from '@/lib/org-profile'
import { reportColors } from '@/lib/inspection-report/colors'
import ReportBuilder from '@/components/inspection-report/ReportBuilder'

// Full-screen phone-first builder (no CRM nav chrome — the rep is on a roof).
export default async function OpportunityReportPage({ params }: { params: { id: string } }) {
  const { profile } = await requireAuth()
  if (await dealHiddenFrom(createServiceClient(), profile, params.id)) notFound()
  if (!REPORT_EDIT_ROLES.has(profile.role)) {
    redirect(`/opportunities/${params.id}`)
  }

  const admin = createServiceClient()
  // The roof report is a roofing / insurance document: other companies' URLs 404 (an existing report stays reachable).
  if (!roofSectionsAvailable(await loadOrgProfile(admin, profile.org_id), await getOrgFeatures(profile.org_id)).report) {
    const { data: existing } = await admin.from('inspection_reports').select('id').eq('opportunity_id', params.id).eq('org_id', profile.org_id).limit(1).maybeSingle()
    if (!existing) notFound()
  }
  const result = await getOrCreateReport(admin, {
    opportunityId: params.id,
    profile,
  })
  if ('error' in result) notFound()

  const { report } = result
  const photos = await attachSignedUrls(admin, await fetchReportPhotos(admin, report.id, profile.org_id))
  const { doc: initialDoc } = await normalizeReportDocForOrg(admin, report.doc, report)

  // customer email for the send dialog (customer preferred, lead as fallback)
  let customerEmail: string | null = null
  const { data: opp } = await admin
    .from('opportunities')
    .select('customer_id, lead_id')
    .eq('id', params.id)
    .eq('org_id', profile.org_id)
    .maybeSingle()
  const [custRes, leadRes] = await Promise.all([
    opp?.customer_id
      ? admin.from('customers').select('email').eq('id', opp.customer_id).maybeSingle()
      : Promise.resolve({ data: null }),
    opp?.lead_id
      ? admin.from('leads').select('email').eq('id', opp.lead_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  customerEmail = custRes.data?.email || leadRes.data?.email || null
  const brand = await getOrgBrand(admin, profile.org_id)
  const { data: org } = await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()

  return (
    <ReportBuilder
      reportId={report.id}
      opportunityId={params.id}
      shareToken={report.share_token}
      pdfGeneratedAt={report.pdf_generated_at}
      pdfSizeBytes={report.pdf_size_bytes}
      lastSentTo={report.last_sent_to}
      updatedAt={report.doc_updated_at ?? report.updated_at}
      initialDoc={initialDoc}
      initialPhotos={photos.map((p) => ({
        id: p.id,
        url: p.url ?? null,
        width: p.width,
        height: p.height,
      }))}
      customerEmail={customerEmail}
      companyShortName={brand.shortName}
      useBundledLogo={usesOriginalCompanyAssets(brand)}
      colors={reportColors(org?.settings, usesOriginalCompanyAssets(brand))}
    />
  )
}
