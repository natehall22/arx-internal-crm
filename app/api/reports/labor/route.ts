import { NextRequest, NextResponse } from 'next/server'

import { dayText } from '@/components/reports/format'
import { laborGate } from '@/lib/job-labor-access'
import { laborCapNote, laborReportCsv, laborReportTable, loadLaborReport, type LaborReportFilters } from '@/lib/job-labor-db'
import { parseLaborReportQuery } from '@/lib/job-labor'
import { getOrgBrand } from '@/lib/org-brand'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { sheetToXlsx, XLSX_MIME } from '@/lib/xlsx-export'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET ?from=YYYY-MM-DD&to=YYYY-MM-DD[&crew&lead&development&builder&workType&unit&actualOnly=1][&format=csv|xlsx]
 * Labor hours by job + averages (hours per pallet / unit). Job board only; dollars only with reports:financials.
 */
export async function GET(req: NextRequest) {
  const g = await laborGate()
  if (!g.ok) return g.res
  const planOff = await orgFeatureOffResponse(g.c.orgId, 'fullReports')
  if (planOff) return planOff
  const parsed = parseLaborReportQuery(req.nextUrl.searchParams)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const filters: LaborReportFilters = parsed.filters
  try {
    const report = await loadLaborReport(g.c.admin, g.c.orgId, filters, { withMoney: g.c.withMoney })
    // Excel has the CSV's gate, rows and columns.
    if (req.nextUrl.searchParams.get('format') === 'xlsx') {
      const name = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? id
      const on = [
        filters.workType ? `Work type: ${report.options.workTypes.find((w) => w.slug === filters.workType)?.label ?? filters.workType}` : '',
        filters.crewId ? `Crew: ${name(report.options.crews, filters.crewId)}` : '',
        filters.leadUserId ? `Crew lead: ${name(report.options.leads, filters.leadUserId)}` : '',
        filters.development ? `Development: ${filters.development}` : '',
        filters.builderId ? `Builder: ${name(report.options.builders, filters.builderId)}` : '',
        filters.actualOnly ? 'Only jobs where the crew entered pallets used' : '',
      ].filter(Boolean)
      const sheet = { file: `labor-hours-${filters.from}-to-${filters.to}`, title: 'Labor hours', company: (await getOrgBrand(g.c.admin, g.c.orgId)).name, dates: `${dayText(filters.from)} to ${dayText(filters.to)}`, filters: on, ...laborReportTable(report, g.c.withMoney), notes: [laborCapNote(report)] }
      return new NextResponse(sheetToXlsx(sheet) as unknown as BodyInit, { headers: { 'Content-Type': XLSX_MIME, 'Content-Disposition': `attachment; filename="${sheet.file}.xlsx"`, 'Cache-Control': 'no-store' } })
    }
    if (req.nextUrl.searchParams.get('format') === 'csv') {
      return new NextResponse(laborReportCsv(report, g.c.withMoney), {
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="labor-hours-${filters.from}-to-${filters.to}.csv"`, 'Cache-Control': 'no-store' },
      })
    }
    return NextResponse.json({ ...report, withMoney: g.c.withMoney })
  } catch (e) {
    console.error('[labor-report] failed', e)
    return NextResponse.json({ error: 'Couldn’t build the labor report. Try again.' }, { status: 500 })
  }
}
