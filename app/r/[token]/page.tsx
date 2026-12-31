import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { createServiceClient } from '@/lib/supabase/service'
import { REPORT_BUCKET } from '@/lib/inspection-report/types'
import { orderedPhotoIds } from '@/lib/inspection-report/pdf'
import { reportColors } from '@/lib/inspection-report/colors'
import { reportShareTitle } from '@/lib/inspection-report/brand-copy'
import { normalizeReportDocForOrg } from '@/lib/inspection-report/server'
import { brandNameRest, brandServiceRegion, brandWebsiteHref, contactPhone, resolveOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { telHref } from '@/lib/format'
import { getRequestHostFence } from '@/lib/company-host-server'
import { SHARE_TOKEN_RE, loadReportLinkSettings, reportLinkOpens } from '@/lib/inspection-report/share-link'

// Public, tokenized share page for a roof inspection report. The customer forwards this
// link to family, neighbors, or their insurance carrier — so it doubles as a branded
// landing page with a clear way to reach the company (identity from the org row, lib/org-brand).

export const dynamic = 'force-dynamic'

// One lookup per request, shared by generateMetadata and the page (React cache): the report row, its
// normalized doc, its org's brand and its rep's phone. null = junk or unknown token, a link turned off (its token was
// replaced), a link opened on another company's address, or one past the company's expiry (lib/inspection-report/share-link.ts).
const loadSharedReport = cache(async (token: string) => {
  if (!SHARE_TOKEN_RE.test(token)) return null
  const admin = createServiceClient()
  // org-scope-ok: lookup by a secret token column; the row names its own company, which the host fence then checks
  const { data: report } = await admin
    .from('inspection_reports')
    .select('id, org_id, created_by_user_id, doc, pdf_storage_path, pdf_size_bytes, pdf_photo_count, pdf_generated_at, last_sent_at, created_at')
    .eq('share_token', token)
    .maybeSingle()
  if (!report) return null
  const [fence, linkSettings] = await Promise.all([getRequestHostFence(), loadReportLinkSettings(admin, report.org_id)])
  if (!reportLinkOpens(report, fence, linkSettings)) return null
  return { admin, report, ...(await normalizeReportDocForOrg(admin, report.doc, report)) }
})

// Title is the report's company; a bad/unknown token still gets the default title (the page itself 404s).
export async function generateMetadata({ params }: { params: { token: string } }): Promise<Metadata> {
  const loaded = await loadSharedReport(params.token)
  return { title: reportShareTitle(loaded?.brand ?? resolveOrgBrand(null)), robots: { index: false, follow: false } }
}

export default async function SharedReportPage({ params }: { params: { token: string } }) {
  // Tokens are 64 hex chars; junk is rejected without a DB round trip
  const loaded = await loadSharedReport(params.token)
  if (!loaded || !loaded.report.pdf_storage_path) notFound()
  const { admin, report, doc, brand, repPhone } = loaded

  const { data: signed } = await admin.storage
    .from(REPORT_BUCKET)
    .createSignedUrl(report.pdf_storage_path, 60 * 60)
  if (!signed?.signedUrl) notFound()

  const { data: org } = await admin.from('orgs').select('settings').eq('id', report.org_id).maybeSingle()
  const c = reportColors(org?.settings, usesOriginalCompanyAssets(brand))

  // the report's rep (its creator) is who the customer calls; no dialable phone on file → the company phone
  const phone = contactPhone(brand, repPhone)
  const nameRest = brandNameRest(brand)
  const phoneHref = telHref(phone)
  const websiteHref = brandWebsiteHref(brand)
  const address = doc.propertyAddressHeader
  // Count snapshotted at PDF-finalize time so later doc edits can't disagree with the file;
  // fall back to the doc for reports finalized before the snapshot column existed.
  const photoCount = report.pdf_photo_count ?? orderedPhotoIds(doc, () => true).length
  const generatedOn = report.pdf_generated_at
    ? new Date(report.pdf_generated_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    : null
  const sizeMb = report.pdf_size_bytes ? (report.pdf_size_bytes / 1048576).toFixed(1) : null

  return (
    <div style={{ minHeight: '100vh', background: c.frame }} /* contrast-ok: dark frame (reportColors keeps it dark), light words on it, the rest sits on the white card */ className="flex flex-col items-center px-4 py-10">
      <div className="w-full max-w-xl">
        {/* Brand header */}
        <div
          className="rounded-t-xl px-6 py-5 text-center"
          style={{ background: c.dark, borderBottom: `3px solid ${c.accent}` }} /* contrast-ok: light header words on the dark band, 7:1+ */
        >
          <div className="text-2xl font-bold tracking-widest" style={{ color: c.cream }}>
            {nameRest === null ? (
              brand.name.toUpperCase()
            ) : (
              <>
                {brand.shortName} <span style={{ color: c.accent }}>{nameRest.toUpperCase()}</span>
              </>
            )}
          </div>
          <div className="mt-1 text-xs uppercase tracking-wider" style={{ color: c.onFrame }}>
            Roof Inspection Report
          </div>
        </div>

        {/* Report card */}
        <div className="rounded-b-xl bg-white p-6 shadow-xl">
          <h1 className="text-xl font-bold" style={{ color: '#2c2c2a' }}>
            {doc.cover.title.replace(/\n/g, ' ') || 'Roof Inspection Report'}
          </h1>
          {address ? (
            <p className="mt-1 text-sm font-medium" style={{ color: '#55544f' }}>
              {address}
            </p>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm" style={{ color: '#2c2c2a' }}>
            {photoCount > 0 ? (
              <span>
                <strong>{photoCount}</strong> documented photograph{photoCount !== 1 ? 's' : ''}
              </span>
            ) : null}
            {generatedOn ? (
              <span>
                Prepared <strong>{generatedOn}</strong>
              </span>
            ) : null}
          </div>

          <a
            href={signed.signedUrl}
            target="_blank"
            rel="noopener"
            className="mt-6 block w-full rounded-lg py-3.5 text-center text-base font-bold"
            style={{ background: c.button, color: c.buttonInk }}
          >
            View the full report (PDF{sizeMb ? `, ${sizeMb} MB` : ''})
          </a>

          <p className="mt-3 text-center text-xs" style={{ color: '#55544f' }}>
            This report is prepared for the homeowner and may be shared with their insurance carrier.
          </p>

          {/* CTA — the report travels; every reader is a potential inspection */}
          <div
            className="mt-6 rounded-lg p-4"
            style={{ background: c.fill, borderLeft: `5px solid ${c.accentInk}` }}
          >
            <div className="font-bold" style={{ color: '#2c2c2a' }}>
              Think your roof may have been impacted too?
            </div>
            <p className="mt-1 text-sm" style={{ color: '#333333' }}>
              {brand.shortName} provides free, no-obligation roof inspections across the {brandServiceRegion(brand)} area — with the
              same measured photo documentation you see in this report.
            </p>
            {phoneHref ? (
              <a
                href={phoneHref}
                className="mt-3 inline-block rounded-lg px-5 py-2.5 text-sm font-bold"
                style={{ background: c.dark, color: c.cream }} /* contrast-ok: light words on the dark button, 7:1+ */
              >
                Call {phone}
              </a>
            ) : null}
            {websiteHref ? (
              <a
                href={websiteHref}
                target="_blank"
                rel="noopener"
                className={`${phoneHref ? 'ml-3 ' : ''}mt-3 inline-block rounded-lg px-5 py-2.5 text-sm font-bold`}
                style={{ border: `1px solid ${c.dark}`, color: '#2c2c2a' }}
              >
                {brand.website}
              </a>
            ) : null}
          </div>
        </div>

        <p className="mt-4 text-center text-xs" style={{ color: c.onFrame }}>
          {brand.name} &nbsp;|&nbsp; {brand.serviceArea} &nbsp;|&nbsp; {phone}
        </p>
      </div>
    </div>
  )
}
