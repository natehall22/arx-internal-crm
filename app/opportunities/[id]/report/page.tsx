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
import { getOrgBrand } from '@/lib/org-brand'
import { loadBrandKit } from '@/lib/org-brand-kit'
import { kitLogoHref } from '@/lib/files/files-object'
import { getOrgFeatures } from '@/lib/org-features-server'
import { loadOrgProfile, roofSectionsAvailable } from '@/lib/org-profile'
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
  const [brand, { kit, ok: kitOk }, { data: org }] = await Promise.all([
    getOrgBrand(admin, profile.org_id),
    loadBrandKit(admin, profile.org_id),
    admin.from('orgs').select('logo_url, settings').eq('id', profile.org_id).maybeSingle(),
  ])
  // The report's cover logo (a dark cover): the company's kit report logo, else its own logo-dark, else the company-name text.
  // The built PDF is stored, so an unreadable kit or a kit logo that fails to load stops the build instead (logoRequired).
  const logoHref = kitOk ? kitLogoHref(profile.org_id, org, kit.reportLogo, 'report') : null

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
      logoHref={logoHref}
      logoUnavailable={!kitOk}
      logoRequired={kitOk && kit.reportLogo !== null}
    />
  )
}
