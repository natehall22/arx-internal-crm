/**
 * Parity guard for the job page (docs/job-page-parity-2026-10.md): every card the old page had must still be
 * rendered by JobDetailClient. Since the cutover (2026-12-02) the tabbed page is the only job page.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const src = readFileSync(join(process.cwd(), 'app/ops/jobs/[id]/JobDetailClient.tsx'), 'utf8')

const CARDS = [
  'JobTradesCard', 'FinalPhotosCard', 'SupplierOrdersCard', 'MaterialsOrderCard', 'JobMaterialsCard', 'SoldScopeCard',
  'OperationsSnapshotCard', 'JobFileWorkspaceCard', 'JobPaymentsCard', 'JobInvoicesCard', 'JobWorkOrdersCard', 'ChangeOrdersSection',
  'InsuranceCard', 'PayrollAttributionEditor', 'JobRunSheetRow', 'JobCustomerRow', 'JobTabBar', 'JobPanel', 'RecordTiles', 'JobProgressNext', 'JobQuickLinks',
  'SettledExternallyCard', 'JobReadyToPayBanner', 'CompleteJobModal',
]

describe('job page parity', () => {
  it.each(CARDS)('%s is still rendered', (name) => {
    expect(src).toMatch(new RegExp(`<${name}[\\s/>]`))
  })

  it('one job page: no per-person switch, no old body', () => {
    expect(src).not.toMatch(/\bv2\b/)
    expect(src).not.toContain('jobPageV2')
    expect(src).not.toContain('job-page-v2')
    expect(src).not.toContain('mobileTab')
    expect(src).not.toContain('JobDocumentsBanner')
    const view = readFileSync(join(process.cwd(), 'app/ops/jobs/[id]/JobView.tsx'), 'utf8')
    expect(view).not.toContain('jobPageV2')
  })

  it('the inspection report link is on the Files tab (Related), not only in the desktop side panel', () => {
    expect(src).toMatch(/<JobPanel tab="files"[\s\S]*<JobQuickLinks[\s\S]*<\/JobPanel>/)
    const related = readFileSync(join(process.cwd(), 'components/job/JobQuickLinks.tsx'), 'utf8')
    expect(related).toContain('/api/inspection-reports/${job.roof_report.id}/pdf?redirect=1')
  })

  it('money and profit blocks keep their permission gates', () => {
    expect(src).toContain('canViewProfitability && canViewReportFinancials')
    // Every money number and card sits behind job billing access (the "Balance owed" line it replaced did too).
    expect(src).toContain('const unpaidForTabs = canViewJobBilling && paymentSummary ? unpaidContractCents : null')
    expect(src).toMatch(/\{canViewJobBilling \? \(\s*<JobPaymentsCard/)
    expect(src).toMatch(/\{canViewJobBilling && \(\s*<div[^>]*id="invoices-section"[^>]*>\s*<JobInvoicesCard/)
    expect(src).toMatch(/\{canViewJobBilling \? \(\s*<div data-testid="job-money"[^>]*>[\s\S]{0,900}<PanelFact label=\{balanceCovers/)
    expect(src.match(/<JobPaymentsCard|<JobInvoicesCard|label=\{balanceCovers/g)).toHaveLength(3)
  })
})
