/**
 * GET ?user_ids=a,b&date=YYYY-MM-DD — jobs sold on that date crediting any of these people (salesperson, deal setter or
 * deal owner). The comp plans screen uses it to warn "already has a sale today; it will be paid on the new plan".
 * Read-only. Payroll admins only (payrollAdminAllowed).
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isYmd, loadSalesOnDate } from '@/lib/comp-plan-team-override'
import { payrollAdminAllowed } from '@/lib/payroll-admin-api'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!(await payrollAdminAllowed(profile))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const params = new URL(request.url).searchParams
  const date = params.get('date')
  const ids = (params.get('user_ids') ?? '').split(',').map((s) => s.trim()).filter((s) => UUID.test(s)).slice(0, 50)
  if (!isYmd(date) || ids.length === 0) return NextResponse.json({ error: 'Pick people and a date.' }, { status: 400 })
  try {
    const sales = await loadSalesOnDate(createServiceClient(), profile.org_id, ids, date)
    return NextResponse.json({ sales })
  } catch (error) {
    console.error('sales on date failed', error)
    return NextResponse.json({ error: 'Could not check sales for that day.' }, { status: 500 })
  }
}
