import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { applyJobChecklistAction, loadJobChecklist } from '@/lib/job-checklist-db'
import type { ChecklistRow } from '@/lib/job-checklist'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { formatDateTimeInTimezone } from '@/lib/timezone'
import { isUuidLike } from '@/lib/time-tracking'

export const dynamic = 'force-dynamic'

type Ctx = { admin: ReturnType<typeof createServiceClient>; orgId: string; userId: string; name: string; canEdit: boolean }

/** Job board access (field roles never have it), the job loaded in this company, category scope. */
async function gate(jobId: string): Promise<Ctx | Response> {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  if (!isUuidLike(jobId)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  if (await jobHiddenFrom(admin, ctx.profile, jobId)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const access = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile)
  if (!access.canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { data: job } = await admin.from('production_jobs').select('id').eq('id', jobId).eq('org_id', ctx.profile.org_id).maybeSingle()
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const name = (ctx.profile as { full_name?: string | null }).full_name || 'Office'
  return { admin, orgId: ctx.profile.org_id, userId: ctx.profile.id, name, canEdit: access.canEditJobs }
}

/** Who / when in the company's time zone (the screen never formats a raw instant). */
async function shown(admin: Ctx['admin'], orgId: string, items: ChecklistRow[]) {
  const tz = await loadOrgTimeZone(admin, orgId)
  return items.map((c) => ({ ...c, atText: c.at ? formatDateTimeInTimezone(c.at, tz) : null, signedText: c.signoff ? formatDateTimeInTimezone(c.signoff.at, tz) : null }))
}

/** GET — the job's checklist for the job panel. `ready: false` until the database update is in (the tab hides). */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const g = await gate(params.id)
  if (g instanceof Response) return g
  const view = await loadJobChecklist(g.admin, g.orgId, params.id).catch((e) => {
    console.error('[job-checklist] load failed', e)
    return null
  })
  if (!view) return NextResponse.json({ error: 'Could not load the checklist' }, { status: 503 })
  if (!view.ready) return NextResponse.json({ ready: false })
  return NextResponse.json({ ready: true, started: view.started, items: await shown(g.admin, g.orgId, view.items), canEdit: g.canEdit })
}

/** POST { action: 'tick', label, done } | { action: 'add', label, kind } — jobs:edit. Who and when are recorded; History gets a line. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const g = await gate(params.id)
  if (g instanceof Response) return g
  if (!g.canEdit) return NextResponse.json({ error: 'You can’t change this job' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const action = body?.action === 'tick' ? { type: 'tick' as const, label: body.label, done: body.done } : body?.action === 'add' ? { type: 'add' as const, label: body.label, kind: body.kind } : null
  if (!action) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const r = await applyJobChecklistAction(g.admin, { orgId: g.orgId, jobId: params.id, actor: { kind: 'user', userId: g.userId, name: g.name }, action })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, items: await shown(g.admin, g.orgId, r.items) })
}
