import { NextResponse } from 'next/server'

import { crewLinkGone } from '@/lib/crew-link-gone'
import { attachProblemPhoto, crewHasPiece } from '@/lib/equipment-logs-db'
import { activeCrewDay } from '@/lib/service-plans-access'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'

/**
 * POST { photoId: <problem id> } — the photo queue's last step: the picture is recorded on the report only now that it is really
 * stored (an image, not too big). The report not here yet (the phone sends it separately) = 503, so the queue tries again later.
 */
export async function POST(request: Request, { params }: { params: { token: string; equipmentId: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  if (!(await crewHasPiece(admin, { orgId: crew.orgId, subId: crew.subId, crewName: crew.crewName }, params.equipmentId))) return NextResponse.json({ error: 'That isn’t assigned to your crew any more.' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { photoId?: unknown } | null
  const res = await attachProblemPhoto(admin, crew.orgId, params.equipmentId, typeof body?.photoId === 'string' ? body.photoId : '')
  if (res === 'ok') return NextResponse.json({ photo: { id: body?.photoId ?? null } })
  if (res === 'no_row') return NextResponse.json({ error: 'Waiting for the report to arrive. It will try again.' }, { status: 503 })
  if (res === 'missing') return NextResponse.json({ error: 'The photo didn’t arrive. Try again.' }, { status: 503 })
  return NextResponse.json({ error: 'That photo can’t be used (an image up to 15 MB).' }, { status: 400 })
}
