/**
 * "Paid as" (W-2, 1099, owner draws) and W-9 on file. The people who may change pay plans, nobody else.
 * GET    ?user=id                          one person: today's answer, every start day, W-9, paid by the hour
 * POST   { userIds, paidAs, startsOn?, onlyNotSet? }  set one or many (no start day = from the start; onlyNotSet = leave anyone already answered alone)
 * PATCH  { userId, w9OnFile }              W-9 yes / no
 * DELETE { userId, startsOn }              take one start day off
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { loadPersonPaidAs, removePaidAs, savePaidAs, saveW9, type PaidAsWrite } from '@/lib/paid-as-db'
import { payrollAdminAllowed } from '@/lib/payroll-admin-api'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } }

async function gate() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  if (!(await payrollAdminAllowed(profile))) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  const planOff = await orgFeatureOffResponse(profile.org_id, 'payroll')
  if (planOff) return { error: planOff } as const
  return { profile, admin: createServiceClient() } as const
}

const answer = (r: PaidAsWrite) => (r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status }))
type Body = Record<string, unknown>
const bodyOf = async (request: NextRequest): Promise<Body> => {
  const b = await request.json().catch(() => null)
  return b && typeof b === 'object' ? (b as Body) : {}
}

export async function GET(request: NextRequest) {
  const a = await gate()
  if ('error' in a) return a.error
  try {
    const person = await loadPersonPaidAs(a.admin, a.profile.org_id, request.nextUrl.searchParams.get('user') ?? '')
    return person ? NextResponse.json(person, NO_STORE) : NextResponse.json({ error: 'Person not found' }, { status: 404 })
  } catch (e) {
    console.error('GET paid-as', e)
    return NextResponse.json({ error: 'Could not load how this person is paid' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const a = await gate()
  if ('error' in a) return a.error
  const b = await bodyOf(request)
  return answer(await savePaidAs(a.admin, a.profile.org_id, a.profile.id, { userIds: b.userIds, paidAs: b.paidAs, startsOn: b.startsOn, onlyNotSet: b.onlyNotSet }))
}

export async function PATCH(request: NextRequest) {
  const a = await gate()
  if ('error' in a) return a.error
  const b = await bodyOf(request)
  return answer(await saveW9(a.admin, a.profile.org_id, a.profile.id, { userId: b.userId, onFile: b.w9OnFile }))
}

export async function DELETE(request: NextRequest) {
  const a = await gate()
  if ('error' in a) return a.error
  const b = await bodyOf(request)
  return answer(await removePaidAs(a.admin, a.profile.org_id, a.profile.id, { userId: b.userId, startsOn: b.startsOn }))
}
