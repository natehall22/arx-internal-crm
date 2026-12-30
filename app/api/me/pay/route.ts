/** GET /api/me/pay — the signed-in person's own pay (this week, coming, paid). Never anyone else's. */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { paidAsOn } from '@/lib/paid-as'
import { loadPaidAsOrNone } from '@/lib/paid-as-db'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { canSeeMyPay, loadMyPay } from '@/lib/my-pay'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export async function GET() {
  if (!isPayWeekEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const planOff = await orgFeatureOffResponse(ctx.profile.org_id, 'payroll')
  if (planOff) return planOff
  try {
    const admin = createServiceClient()
    if (!(await canSeeMyPay(admin, ctx.profile.org_id, ctx.profile.id, ctx.profile.role))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { org_id, id } = ctx.profile
    const [pay, book, today] = await Promise.all([loadMyPay(admin, org_id, id, new Date()), loadPaidAsOrNone(admin, org_id, id), orgTodayYmd(admin, org_id)])
    return NextResponse.json({ ...pay, paidAs: paidAsOn(book.byUser.get(id), today) })
  } catch (e) {
    console.error('GET /api/me/pay', e)
    return NextResponse.json({ error: 'Could not load your pay' }, { status: 500 })
  }
}
