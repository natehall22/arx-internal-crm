import { NextResponse } from 'next/server'

import { jobHiddenFrom } from '@/lib/category-scope'
import { tapJobPermit } from '@/lib/job-permits-db'
import { bodyOf, jobNotFound, permitDoor, permitFail } from '@/lib/job-permits-route'
import { isPermitAction } from '@/lib/job-status-events'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/ops/jobs/[id]/permit — body: { action: 'not_needed' | 'applied' | 'approved', permit_number? }
 *
 * The three buttons on the job page: one tap per real event, for a job with one permit. A job with several answers 409 (the button can't
 * know which one is meant); those are changed one by one through /permits.
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const door = await permitDoor(params.id, 'edit')
  if (!door.ok) return door.response
  if (await jobHiddenFrom(door.admin, door.profile, params.id)) return jobNotFound()
  const body = await bodyOf(request)
  if (!isPermitAction(body.action)) return NextResponse.json({ error: 'action must be not_needed, applied or approved' }, { status: 400 })
  const saved = await tapJobPermit(door.admin, door.ctx, body.action, typeof body.permit_number === 'string' ? body.permit_number : undefined)
  return 'error' in saved ? permitFail(saved) : NextResponse.json({ ok: true, permit: saved.permit })
}
