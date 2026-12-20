/**
 * The "pay approved" email to accounting (lib/payroll-accounting-email.ts). Payroll admins only.
 *   GET  ?period=id — where this week's email stands ("Sent to Becky · 8:31 AM", "Couldn't send"), null for a week not approved.
 *   POST { periodId } — Resend / Send to accounting: the same one send function as the approve hook (idempotent per approval).
 */
import { NextRequest, NextResponse } from 'next/server'

import { loadAccountingState, sendApprovedPayToAccounting } from '@/lib/payroll-accounting-email'
import { requirePayrollAdminApi } from '@/lib/payroll-admin-api'
import { isUuid } from '@/lib/payroll-pay-week'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const periodId = request.nextUrl.searchParams.get('period')
  if (!isUuid(periodId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    return NextResponse.json({ state: await loadAccountingState(a.admin, a.profile.org_id, periodId as string, a.profile.id) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('GET pay-week accounting', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const body = (await request.json().catch(() => null)) as { periodId?: unknown } | null
  if (!isUuid(body?.periodId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    const res = await sendApprovedPayToAccounting(a.admin, { orgId: a.profile.org_id, periodId: body.periodId as string, actorUserId: a.profile.id, trigger: 'manual' })
    if (!res.ok) return NextResponse.json({ error: res.error, code: res.code }, { status: res.status })
    return NextResponse.json(res)
  } catch (e) {
    console.error('POST pay-week accounting', e)
    return NextResponse.json({ error: "Couldn't send the approved pay email." }, { status: 500 })
  }
}
