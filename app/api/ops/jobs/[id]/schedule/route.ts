import { NextResponse } from 'next/server'

import { confirmAddedDays, waitingAddedDays } from '@/lib/funding/change-orders'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { applyTemplate, editStages, loadStages, type StageAction } from '@/lib/project-tools/stages-db'
import { forbidden, projectToolsAuth } from '@/lib/project-tools/route-auth'

export const runtime = 'nodejs'

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await projectToolsAuth(params.id)
  if (!auth.ok) return auth.response
  const { ctx } = auth
  const r = await loadStages(ctx.admin, ctx.orgId, params.id)
  // A signed change order that adds days: a person confirms the new finish date here. A failed look-up never hides the schedule.
  const addedDays = await waitingAddedDays(ctx.admin, ctx.orgId, ctx.job).catch((e) => { console.error('[schedule] added days', params.id, e); return [] })
  return NextResponse.json({ ...r, canEdit: ctx.canEdit, ...(addedDays.length > 0 ? { addedDays, today: await orgTodayYmd(ctx.admin, ctx.orgId) } : {}) })
}

/** POST { templateId, start, replace? } — build the schedule from a template (first stage on `start`, a workday). */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await projectToolsAuth(params.id)
  if (!auth.ok) return auth.response
  const { ctx } = auth
  if (!ctx.canEdit) return forbidden()
  const body = (await request.json().catch(() => ({}))) as { templateId?: unknown; start?: unknown; replace?: unknown }
  const r = await applyTemplate(ctx.admin, { orgId: ctx.orgId, userId: ctx.userId, jobId: params.id }, body)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, count: r.count })
}

/** PATCH { action: move | duration | done | rename | add | remove | depends | added_days, ... } — change the plan; dependents shift with a move. */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const auth = await projectToolsAuth(params.id)
  if (!auth.ok) return auth.response
  const { ctx } = auth
  if (!ctx.canEdit) return forbidden()
  const body = (await request.json().catch(() => null)) as StageAction | null
  if (!body || typeof body !== 'object' || typeof (body as { action?: unknown }).action !== 'string') return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  if ((body as { action: string }).action === 'added_days') {
    const done = await confirmAddedDays(ctx.admin, { orgId: ctx.orgId, userId: ctx.userId, job: ctx.job }, body as unknown as { changeOrderId?: unknown; days?: unknown })
    return 'error' in done ? NextResponse.json({ error: done.error }, { status: done.status }) : NextResponse.json(done)
  }
  const r = await editStages(ctx.admin, { orgId: ctx.orgId, jobId: params.id }, body)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json(r)
}
