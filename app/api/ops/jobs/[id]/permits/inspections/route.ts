import { NextResponse } from 'next/server'

import { jobHiddenFrom } from '@/lib/category-scope'
import { savePermitInspection } from '@/lib/job-permits-db'
import { bodyOf, jobNotFound, permitDoor, permitFail, requestKey } from '@/lib/job-permits-route'
import { isUuid } from '@/lib/uuid'

export const dynamic = 'force-dynamic'

async function save(request: Request, jobId: string, isNew: boolean) {
  const door = await permitDoor(jobId, 'edit')
  if (!door.ok) return door.response
  if (await jobHiddenFrom(door.admin, door.profile, jobId)) return jobNotFound()
  const body = await bodyOf(request)
  const optional = (v: unknown) => v === undefined || v === null || v === '' || isUuid(v)
  if (!isUuid(body.permitId) || (!isNew && !isUuid(body.inspectionId)) || !optional(body.stage_id) || !optional(body.reinspection_of)) return NextResponse.json({ error: 'Which permit inspection?' }, { status: 400 })
  const saved = await savePermitInspection(door.admin, door.ctx, { permitId: body.permitId, inspectionId: isNew ? null : (body.inspectionId as string), requestKey: requestKey(body.key), body })
  return 'error' in saved ? permitFail(saved) : NextResponse.json({ ok: true, inspectionId: saved.inspectionId })
}

/** POST: add a permit inspection to a permit, or set the re-inspection date of a failed one (`reinspection_of`). */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  return save(request, params.id, true)
}

/** PATCH: change one: its day, result, note, re-inspection fee, schedule stage, or `removed: true`. */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  return save(request, params.id, false)
}
