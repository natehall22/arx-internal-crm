import { NextResponse } from 'next/server'

import { CREW_PHOTO_TAGS } from '@/lib/final-photo-tags'
import { registerVisitPhotoUpload } from '@/lib/job-photo-upload'
import { crewVisitUploadRefusal, loadCrewVisit } from '@/lib/service-plans-db'
import { activeCrewDay } from '@/lib/service-plans-access'
import { createServiceClient } from '@/lib/supabase/service'
import { CREW_WORK_FINISHED_MESSAGE, crewAccessClosedNow } from '@/lib/crew-link'

export const runtime = 'nodejs'

/** POST — body { filename, photo_tag? }: a signed upload into this visit's own photo folder. Public; the crew link authorizes. */
export async function POST(request: Request, { params }: { params: { token: string; id: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json({ error: 'This link is no longer active — ask the office for a new one.' }, { status: 404 })
  const visit = await loadCrewVisit(admin, crew, params.id)
  if (!visit) return NextResponse.json({ error: 'Visit not found' }, { status: 404 })
  // A finished visit is closed to the crew (lib/crew-link.ts crewAccessClosed; the money steps, collect and pay link, stay open).
  if (await crewAccessClosedNow(admin, crew.orgId, { status: visit.status, completedAt: visit.completedAt })) return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE, permanent: true }, { status: 410 })
  const body = (await request.json().catch(() => null)) as { filename?: unknown; photo_tag?: unknown } | null
  const requiredAngle = typeof body?.photo_tag === 'string' && (CREW_PHOTO_TAGS as readonly string[]).includes(body.photo_tag) && body.photo_tag !== 'other_final'
  const refusal = await crewVisitUploadRefusal(admin, crew.orgId, visit.id, requiredAngle)
  if (refusal) return NextResponse.json({ error: refusal }, { status: 429 })
  const result = await registerVisitPhotoUpload(admin, { orgId: crew.orgId, visitId: visit.id, filename: typeof body?.filename === 'string' ? body.filename : '' })
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}
