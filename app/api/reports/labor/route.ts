import { NextRequest, NextResponse } from 'next/server'

import { laborGate } from '@/lib/job-labor-access'
import { laborReportCsv, loadLaborReport, type LaborReportFilters } from '@/lib/job-labor-db'
import { parseLaborReportQuery } from '@/lib/job-labor'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET ?from=YYYY-MM-DD&to=YYYY-MM-DD[&crew&lead&development&builder&workType&unit&actualOnly=1][&format=csv]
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
