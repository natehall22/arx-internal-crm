import { NextResponse } from 'next/server'

import { jobHiddenFrom } from '@/lib/category-scope'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import type { JobPermitsPayload } from '@/lib/job-permits'
import { loadJobPermits, saveJobPermit } from '@/lib/job-permits-db'
import { bodyOf, jobNotFound, permitDoor, permitFail, requestKey } from '@/lib/job-permits-route'
import { loadPermitStages } from '@/lib/job-permits-today'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isUuid } from '@/lib/uuid'

export const dynamic = 'force-dynamic'

/** GET: the job's permits with their permit inspections (JobPermitsPayload). `ready: false` = the old one-permit card. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const door = await permitDoor(params.id, 'see')
  if (!door.ok) return door.response
  if (await jobHiddenFrom(door.admin, door.profile, params.id)) return jobNotFound()
  const { admin, ctx, profile } = door
  try {
    const [permits, todayYmd, billing, costsOn, toolsOn] = await Promise.all([
      loadJobPermits(admin, ctx),
      orgTodayYmd(admin, ctx.orgId),
      callerCanAccessJobBilling(admin, profile),
      isOrgFeatureOn(ctx.orgId, 'jobCosts'),
      isOrgFeatureOn(ctx.orgId, 'projectTools'),
    ])
    if (permits === null) return NextResponse.json({ ready: false } satisfies JobPermitsPayload)
    const stages = toolsOn ? (await loadPermitStages(admin, ctx.orgId, [ctx.jobId])).get(ctx.jobId) ?? [] : []
    return NextResponse.json({ ready: true, permits, canEdit: door.canEdit, canSeeMoney: ctx.canSeeMoney, canAddCost: ctx.canSeeMoney && billing && costsOn, todayYmd, stages } satisfies JobPermitsPayload)
  } catch (error) {
    console.error('[job permits GET]', params.id, error)
    return NextResponse.json({ error: 'Could not load the permits. Try again.' }, { status: 500 })
  }
}

/** POST: add a permit. Body: the fields of a permit + `key` (one per opened form, so a second tap adds nothing). */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const door = await permitDoor(params.id, 'edit')
  if (!door.ok) return door.response
  if (await jobHiddenFrom(door.admin, door.profile, params.id)) return jobNotFound()
  const body = await bodyOf(request)
  const saved = await saveJobPermit(door.admin, door.ctx, { permitId: null, requestKey: requestKey(body.key), body })
  return 'error' in saved ? permitFail(saved) : NextResponse.json({ ok: true, permitId: saved.permitId })
}

/** PATCH: change one permit. Body: `permitId` (null = the job's one old permit) + only the fields that change; `removed`; `add_document` / `remove_document`. */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const door = await permitDoor(params.id, 'edit')
  if (!door.ok) return door.response
  if (await jobHiddenFrom(door.admin, door.profile, params.id)) return jobNotFound()
  const body = await bodyOf(request)
  if (body.permitId !== null && !isUuid(body.permitId)) return NextResponse.json({ error: 'Which permit?' }, { status: 400 })
  if ((body.add_document !== undefined && !isUuid(body.add_document)) || (body.remove_document !== undefined && !isUuid(body.remove_document))) return NextResponse.json({ error: 'Which file?' }, { status: 400 })
  const saved = await saveJobPermit(door.admin, door.ctx, { permitId: body.permitId, old: body.permitId === null, body })
  return 'error' in saved ? permitFail(saved) : NextResponse.json({ ok: true, permitId: saved.permitId })
}
