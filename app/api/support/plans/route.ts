import { NextResponse } from 'next/server'

import { setAiTraining } from '@/lib/ai/training'
import { createServiceClient } from '@/lib/supabase/service'
import { applyPlanPreset, listPlanCompanies, setPlanEntitlement } from '@/lib/support/plans'
import { requirePlatformStaffApi } from '@/lib/support/staff'

export const dynamic = 'force-dynamic'

/** GET — every company with its plan. Platform staff only (anyone else: 404). No support grant needed. */
export async function GET(request: Request) {
  const staff = await requirePlatformStaffApi(request)
  if ('error' in staff) return staff.error
  try {
    return NextResponse.json({ companies: await listPlanCompanies(createServiceClient()) })
  } catch (e) {
    console.error('[plans] list failed', e)
    return NextResponse.json({ error: 'Could not load plans' }, { status: 500 })
  }
}

/**
 * PATCH { orgId, feature, entitled } — one module for one company. Platform staff only; logged in the same transaction.
 * PATCH { orgId, plan: 'essentials' | 'growth', doorToDoor, preview: { add, remove, keptOff } } — a whole plan at once (lib/plan-presets.ts), as previewed.
 * PATCH { orgId, aiTraining } — may the platform use this company's AI activity to improve The Gopher (lib/ai/training.ts).
 */
export async function PATCH(request: Request) {
  const staff = await requirePlatformStaffApi(request)
  if ('error' in staff) return staff.error
  const body = (await request.json().catch(() => null)) as { orgId?: unknown; feature?: unknown; entitled?: unknown; aiTraining?: unknown; plan?: unknown; doorToDoor?: unknown; preview?: unknown } | null
  if (!body || typeof body.orgId !== 'string' || !body.orgId) return NextResponse.json({ error: 'orgId is required' }, { status: 400 })
  if ('aiTraining' in body) {
    const t = await setAiTraining(createServiceClient(), { orgId: body.orgId, staffUserId: staff.ctx.authUser.id, allowed: body.aiTraining })
    if (!t.ok) return NextResponse.json({ error: t.error }, { status: t.status })
    return NextResponse.json({ ok: true, aiTraining: t.allowed })
  }
  if ('plan' in body) {
    const p = await applyPlanPreset(createServiceClient(), { orgId: body.orgId, staffUserId: staff.ctx.authUser.id, plan: body.plan, doorToDoor: body.doorToDoor, preview: body.preview })
    if (!p.ok) return NextResponse.json({ error: p.error, entitlements: p.entitlements, switches: p.switches }, { status: p.status })
    return NextResponse.json({ ok: true, entitlements: p.entitlements, switches: p.switches })
  }
  const result = await setPlanEntitlement(createServiceClient(), { orgId: body.orgId, staffUserId: staff.ctx.authUser.id, feature: body.feature, entitled: body.entitled })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, entitlements: result.entitlements })
}
