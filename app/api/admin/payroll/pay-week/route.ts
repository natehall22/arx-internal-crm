/** GET /api/admin/payroll/pay-week[?period=id] — everything the "Pay this week" screen shows (payroll admins only). */
import { NextRequest, NextResponse } from 'next/server'

import { loadWeekPaidAs } from '@/lib/paid-as-db'
import { requirePayrollAdminApi } from '@/lib/payroll-admin-api'
import { isUuid, loadPayWeek } from '@/lib/payroll-pay-week'
import { readExportProvider } from '@/lib/payroll-provider-export'
import { isSuperAdmin } from '@/lib/super-admin'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const periodId = request.nextUrl.searchParams.get('period')
  if (periodId && !isUuid(periodId)) return NextResponse.json({ error: 'Bad period' }, { status: 400 })
  try {
    // Office staff prepare the week; only an owner (super admin) sees the Approve button and can change the pay week.
    // The company settings (export provider) are read beside the week, not after it.
    const [week, { data: org }] = await Promise.all([
      loadPayWeek(a.admin, a.profile.org_id, new Date(), periodId),
      a.admin.from('orgs').select('settings').eq('id', a.profile.org_id).maybeSingle(),
    ])
    // Beside the finished week, never part of it: a label, so a week reads and approves the same without it.
    const paidAs = await loadWeekPaidAs(a.admin, a.profile.org_id, week)
    return NextResponse.json({ ...week, paidAs, viewer: { canApprove: isSuperAdmin(a.profile), canEditSchedule: isSuperAdmin(a.profile), exportProvider: readExportProvider((org as { settings?: unknown } | null)?.settings) } })
  } catch (e) {
    console.error('GET pay-week', e)
    return NextResponse.json({ error: 'Could not load this week' }, { status: 500 })
  }
}
