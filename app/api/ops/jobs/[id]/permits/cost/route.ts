import { NextResponse } from 'next/server'

import { jobHiddenFrom } from '@/lib/category-scope'
import { authorizeJobCost } from '@/lib/job-cost-record'
import { addPermitFeeToJobCosts } from '@/lib/job-permits-db'
import { bodyOf, jobNotFound, permitDoor, permitFail } from '@/lib/job-permits-route'
import { isUuid } from '@/lib/uuid'

export const dynamic = 'force-dynamic'

/** POST { permitId, inspectionId? }: a person asked to put this permit's fee (or that re-inspection's fee) in the job's costs. Once: asking again adds nothing (`added: false`). */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const door = await permitDoor(params.id, 'see')
  if (!door.ok) return door.response
  if (await jobHiddenFrom(door.admin, door.profile, params.id)) return jobNotFound()
  // The same gate as "Add a cost".
  const gate = await authorizeJobCost(door.admin, door.profile, params.id)
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status })
  const { permitId, inspectionId = null } = await bodyOf(request)
  if (!isUuid(permitId) || (inspectionId !== null && !isUuid(inspectionId))) return NextResponse.json({ error: 'Which permit?' }, { status: 400 })
  const done = await addPermitFeeToJobCosts(door.admin, door.ctx, permitId, inspectionId)
  return 'error' in done ? permitFail(done) : NextResponse.json({ ok: true, added: done.added })
}
