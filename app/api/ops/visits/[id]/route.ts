import { NextResponse } from 'next/server'

import { categoryScopeOf, visitInScope } from '@/lib/category-scope'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { PICK_CREW_FOR_DONE, applyVisitAction } from '@/lib/service-plans-db'
import { isYmd, parseVisitAction } from '@/lib/service-plans'

export const dynamic = 'force-dynamic'

/** POST — one visit: `{ action: 'done' (subId: who did it, for an unassigned visit; required on a door soft wash → 409 code 'pick_crew') | 'skip' (reason) | 'reopen' | 'move' (date) | 'assign' (subId) | 'time' (arriveStart, arriveEnd: 'HH:MM' company zone or null; emergency) }`. jobs:edit only. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const ctx = await servicePlanRouteAuth('edit')
  if (ctx instanceof Response) return ctx
  if (!(await visitInScope(ctx.admin, ctx.orgId, categoryScopeOf(ctx.profile), params.id))) return NextResponse.json({ error: 'Visit not found' }, { status: 404 })
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const action = parseVisitAction(raw)
  if ('error' in action) return NextResponse.json({ error: action.error }, { status: 400 })
  // The Schedule's Undo (move / assign only): only while the visit is still on this day and crew, else 409 code changed_since.
  const ex = (raw?.expect ?? null) as { date?: unknown; subId?: unknown } | null
  if (ex !== null && (typeof ex !== 'object' || !isYmd(ex.date) || (ex.subId !== null && typeof ex.subId !== 'string') || (action.action !== 'move' && action.action !== 'assign'))) {
    return NextResponse.json({ error: 'expect must be { date, subId } on move or assign' }, { status: 400 })
  }
  const res = await applyVisitAction(ctx.admin, ctx.orgId, params.id, action, { userId: ctx.userId, subId: null }, ex ? { expectFrom: ex.date as string, expectSubId: (ex.subId as string | null) ?? null } : {})
  if (!res.ok) return NextResponse.json({ error: res.error, ...(res.error === PICK_CREW_FOR_DONE ? { code: 'pick_crew' } : ex && res.status === 409 ? { code: 'changed_since' } : {}) }, { status: res.status })
  return NextResponse.json({ ok: true })
}
