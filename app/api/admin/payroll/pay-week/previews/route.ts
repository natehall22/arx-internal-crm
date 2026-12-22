/**
 * Pay previews (lib/payroll-pay-preview-email.ts). Payroll admins only (owners included); the schedule is owners only.
 *   GET  ?period=id — per person: preview sends this week, who has no email / is switched off, and the automatic schedule.
 *   POST { periodId, userIds? } — "Send pay previews" (everyone with pay lines, or the people named): the ONE send function.
 *   PUT  { auto, weekday, hour } — "Send pay previews automatically on <weekday> <time>" (owners).
 *   PATCH { userId, email } — "Add email" on a No email row: fills a missing email only (payroll admins).
 */
import { NextRequest, NextResponse } from 'next/server'

import { requirePayrollAdminApi } from '@/lib/payroll-admin-api'
import { addPayEmail, loadPayPreviewState, savePayPreviewSchedule, sendPayPreviews } from '@/lib/payroll-pay-preview-email'
import { isUuid } from '@/lib/payroll-pay-week'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const periodId = request.nextUrl.searchParams.get('period')
  if (!isUuid(periodId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    const state = await loadPayPreviewState(a.admin, a.profile.org_id, periodId as string, a.profile.id)
    if (!state) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json({ state }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('GET pay-week previews', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const body = (await request.json().catch(() => null)) as { periodId?: unknown; userIds?: unknown } | null
  if (!isUuid(body?.periodId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  let userIds: string[] | undefined
  if (body?.userIds !== undefined) {
    if (!Array.isArray(body.userIds) || body.userIds.length === 0 || body.userIds.length > 500 || !body.userIds.every((x) => isUuid(x))) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
    userIds = body.userIds as string[]
  }
  try {
    const res = await sendPayPreviews(a.admin, { orgId: a.profile.org_id, periodId: body!.periodId as string, actorUserId: a.profile.id, trigger: 'manual', userIds })
    if (!res.ok) return NextResponse.json({ error: res.error, code: res.code }, { status: res.status })
    return NextResponse.json(res)
  } catch (e) {
    console.error('POST pay-week previews', e)
    return NextResponse.json({ error: "Couldn't send the pay previews." }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const body = (await request.json().catch(() => null)) as { auto?: unknown; weekday?: unknown; hour?: unknown } | null
  if (!body) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    const res = await savePayPreviewSchedule(a.admin, { orgId: a.profile.org_id, actorUserId: a.profile.id, auto: body.auto, weekday: body.weekday, hour: body.hour })
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
    return NextResponse.json(res)
  } catch (e) {
    console.error('PUT pay-week previews', e)
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const body = (await request.json().catch(() => null)) as { userId?: unknown; email?: unknown } | null
  if (!isUuid(body?.userId)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    const res = await addPayEmail(a.admin, { orgId: a.profile.org_id, actorUserId: a.profile.id, userId: body!.userId as string, email: body!.email })
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
    return NextResponse.json(res)
  } catch (e) {
    console.error('PATCH pay-week previews', e)
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }
}
