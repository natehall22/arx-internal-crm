/** What reports this viewer is offered (GET /api/reports/run and the AI connector's run_report both ask here). */
import { DATASETS } from '@/lib/reporting/catalog'
import { reportColumnHidden } from '@/lib/org-features'
import { companyReportHidden, datasetOffered, type ReportContext } from '@/lib/reporting/run'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import { REPORT_TEMPLATES, specColumns, specTouchesFinancials } from '@/lib/reporting/templates'

/**
 * The basic reports: what a company without the full reports (`fullReports`, lib/org-features.ts) runs. A door or insurance one still
 * needs its own feature on (reportDatasetHidden). Everything else, and saving, emailing, the forecast, coaching, labor hours and
 * goals, is the full reports.
 */
export const BASIC_REPORT_KEYS: readonly string[] = [
  'sales-by-month', 'sales-by-closer', 'sales-by-source', 'pipeline-by-stage', 'leads-by-source', 'appointments-by-type',
  'revenue-by-month', 'revenue-by-service', 'payments-by-month', 'ar-aging', 'jobs-by-status',
  'doors-by-rep', 'doors-by-result', 'sets-by-setter', 'sits-by-closer', 'claims-by-stage',
]
const BASIC_REPORT_DATASETS: ReadonlySet<string> = new Set(REPORT_TEMPLATES.filter((t) => BASIC_REPORT_KEYS.includes(t.key)).map((t) => t.spec.dataset))
const fullReports = (ctx: Pick<ReportContext, 'features'>) => !ctx.features || ctx.features.fullReports

/** May a person of this company run this report from the Reports screens? (Dashboard and Today cards run their own fixed ones.) */
export function reportInPlan(ctx: Pick<ReportContext, 'features'>, spec: Pick<ReportSpec, 'dataset'>): boolean {
  return fullReports(ctx) || BASIC_REPORT_DATASETS.has(spec.dataset)
}

/** Dataset definitions the viewer may use (finance-only columns/datasets removed, switched-off features hidden). */
export function offeredDatasets(ctx: ReportContext) {
  return Object.values(DATASETS)
    .filter((d) => datasetOffered(ctx, d.key))
    .filter((d) => reportInPlan(ctx, { dataset: d.key }))
    .filter((d) => (ctx.finance || !d.financeOnly) && !companyReportHidden(ctx, d))
}

/** Starter templates the viewer may run: no finance for people without it, only offered datasets, the profile's starter set. */
export function offeredTemplates(ctx: ReportContext) {
  const allowed = new Set(offeredDatasets(ctx).map((d) => d.key))
  const starter = ctx.starterReports ? new Set(ctx.starterReports) : null
  return REPORT_TEMPLATES.filter((t) => fullReports(ctx) || BASIC_REPORT_KEYS.includes(t.key))
    .filter((t) => !specColumns(t.spec).some((c) => ctx.features && reportColumnHidden(t.spec.dataset, c, ctx.features)))
    .filter((t) => (ctx.finance || !specTouchesFinancials(t.spec, ctx.scope)) && allowed.has(t.spec.dataset) && (!starter || starter.has(t.key)))
    // Builders only for a company that builds for them (`withBuilders`); everyone has Profit by customer.
    .filter((t) => t.key !== 'profit-by-builder' || ctx.builders === true)
}
