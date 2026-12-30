/** GET ?year=2026[&format=csv] — what each person was paid in a calendar year, by pay date and by how they are paid (payroll admins). */
import { NextRequest, NextResponse } from 'next/server'

import { canSeeFinancials } from '@/lib/financials-access'
import { loadPayYear, payYearCsv } from '@/lib/pay-year'
import { requirePayrollAdminApi } from '@/lib/payroll-admin-api'
import { orgTodayYmd } from '@/lib/project-tools/org-today'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const { admin, profile } = a
  try {
    const thisYear = Number((await orgTodayYmd(admin, profile.org_id)).slice(0, 4))
    const raw = request.nextUrl.searchParams.get('year')
    const year = raw === null ? thisYear : Number(raw)
    // Next year too: the last pay week of December is often paid in January.
    if (!Number.isInteger(year) || year < 2020 || year > thisYear + 1) return NextResponse.json({ error: 'Pick a year' }, { status: 400 })
    const data = await loadPayYear(admin, profile.org_id, year, { viewer: profile, prizeDollars: await canSeeFinancials(admin, profile) })
    if (request.nextUrl.searchParams.get('format') !== 'csv') return NextResponse.json({ ...data, thisYear }, { headers: { 'Cache-Control': 'no-store' } })
    return new NextResponse(payYearCsv(data), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="pay-by-person-${year}.csv"`, 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('GET pay-year', e)
    return NextResponse.json({ error: 'Could not add up the year' }, { status: 500 })
  }
}
