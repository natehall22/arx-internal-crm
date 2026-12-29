/** @jest-environment node */
/**
 * Job page cutover (2026-12-02): the inspection report link moved from the old page's documents banner to the Files tab
 * "Related" card, so the Customer File and phones reach it. Lawn reads "Report", roofing keeps "Roof Report".
 */
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import { HARNESS_JOB_0037, HARNESS_JOB_LAWN } from '@/e2e/fixtures'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

const page = (settings: unknown, job: unknown = HARNESS_JOB_0037) =>
  renderToStaticMarkup(
    <JobDetailClient
      initialJob={job as never}
      initialTab="files"
      orgProfile={clientOrgProfile(resolveOrgProfile(settings))}
      paymentMethod="finance"
      userRole="admin"
      canViewProfitability={false}
      canDeleteProductionJob={false}
      canViewJobBilling={false}
      canEditPayrollAttribution={false}
      canEditFinancialSource={false}
      financialSourceProposalOptions={[]}
      changeOrdersSection={null}
    />
  )
const related = (html: string) => html.slice(html.indexOf('>Related</h2>'))

describe('job page Related card: inspection report link', () => {
  // Same words as the side panel's Quick links (JobQuickLinks): "Roof report" / "Report".
  it('lawn says "Report", never "Roof"', () => {
    const html = related(page({ profile: { id: 'lawn_landscape', version: 8 } }))
    const link = html.match(/<a [^>]*href="\/api\/inspection-reports\/rr1\/pdf\?redirect=1"[^>]*>([^<]*?) <span/)
    expect(link?.[1]).toBe('Report')
  })
  it('roofing keeps "Roof report"', () => {
    expect(related(page({})).match(/<a [^>]*href="\/api\/inspection-reports\/rr1\/pdf\?redirect=1"[^>]*>([^<]*?) <span/)?.[1]).toBe('Roof report')
  })
  it('no generated report, no link', () => {
    const html = related(page({}, { ...HARNESS_JOB_0037, roof_report: { id: 'rr1', pdf_generated_at: null } }))
    expect(html).not.toContain('/api/inspection-reports/')
  })
})

describe('the whole job page for a lawn company (first paint) says no roofing or ARX word', () => {
  // The rendered counterpart of the e2e lawn crawl's job-page-lawn case, without a browser: what the server paints.
  const { SCREEN_TERMS } = require('../../scripts/roofing-terms.cjs') as { SCREEN_TERMS: RegExp }
  it('lawn fixture + lawn profile', () => {
    const html = renderToStaticMarkup(
      <JobDetailClient
        initialJob={HARNESS_JOB_LAWN as never}
        orgProfile={clientOrgProfile(resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 8 } }))}
        orgFeatures={resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 8 } }).features}
        jobTypeLabel="Lawn care"
        paymentMethod="cash"
        userRole="admin"
        canViewReportFinancials
        canViewProfitability
        canDeleteProductionJob={false}
        canCancelJob
        canViewJobBilling
        canEditPayrollAttribution
        canEditFinancialSource={false}
        isSuperAdmin
        financialSourceProposalOptions={[]}
        changeOrdersSection={null}
      />
    )
    // Visible text only: drop tags, attributes (class names, hrefs, placeholders) and scripts.
    const text = html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ')
    const all = new RegExp(SCREEN_TERMS.source, 'gi')
    const hits = Array.from(text.matchAll(all)).map((m) => text.slice(Math.max(0, m.index! - 50), m.index! + 50).replace(/\s+/g, ' '))
    expect(hits).toEqual([])
  })
})
