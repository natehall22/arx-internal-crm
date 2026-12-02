import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadJobOwnerCandidates } from '@/lib/job-owner'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { WORK_BOARD_TARGET_DEFAULTS } from '@/lib/ops-groups'
import { loadWorkBoardSettings, saveWorkBoardSettings, type WorkBoardSave } from '@/lib/work-board-settings'

export const dynamic = 'force-dynamic'

async function owner() {
  try {
    const { profile } = await requireAuthApi()
    return isSuperAdmin(profile as never) ? { orgId: profile.org_id as string } : (NextResponse.json({ error: 'Forbidden' }, { status: 403 }) as Response)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) as Response
  }
}

/** GET — the Work board settings, the defaults and who can be the default owner (owners). */
export async function GET() {
  const ctx = await owner()
  if (ctx instanceof Response) return ctx
  const admin = createServiceClient()
  const [settings, candidates] = await Promise.all([loadWorkBoardSettings(admin, ctx.orgId), loadJobOwnerCandidates(admin, ctx.orgId).catch(() => [])])
  return NextResponse.json({ ...settings, defaults: WORK_BOARD_TARGET_DEFAULTS, candidates })
}

/** PATCH { targets?: { to_schedule, in_progress, to_collect }, defaultOwnerId?: string | null } — owners. */
export async function PATCH(request: Request) {
  const ctx = await owner()
  if (ctx instanceof Response) return ctx
  const body = (await request.json().catch(() => null)) as WorkBoardSave | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  if (body.defaultOwnerId !== undefined && body.defaultOwnerId !== null && typeof body.defaultOwnerId !== 'string') return NextResponse.json({ error: 'Bad owner' }, { status: 400 })
  const message = await saveWorkBoardSettings(createServiceClient(), ctx.orgId, { targets: body.targets, defaultOwnerId: body.defaultOwnerId })
  if (message) return NextResponse.json({ error: message }, { status: message === 'Could not save' ? 500 : 400 })
  const admin = createServiceClient()
  return NextResponse.json({ ok: true, ...(await loadWorkBoardSettings(admin, ctx.orgId)) })
}
