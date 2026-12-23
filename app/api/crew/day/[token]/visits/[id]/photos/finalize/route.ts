import { NextResponse } from 'next/server'

import { CREW_PHOTO_TAGS } from '@/lib/final-photo-tags'
import { finalizeVisitPhotoUpload } from '@/lib/job-photo-upload'
import { CREW_VISIT_REQUIRED_PHOTO_CAP, countCrewVisitPhotos } from '@/lib/after-photos-db'
import { CREW_VISIT_PHOTO_LIMIT, loadCrewVisit } from '@/lib/service-plans-db'
import { activeCrewDay } from '@/lib/service-plans-access'
import { createServiceClient } from '@/lib/supabase/service'
import { CREW_WORK_FINISHED_MESSAGE, crewAccessClosedNow } from '@/lib/crew-link'

export const runtime = 'nodejs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST — body { photoId, photo_tag?, mime_type?, file_size? }: records an uploaded photo on this visit. Public; the crew link authorizes.
 * `photo_tag` is one of the four after-photo angles (or "other") for the required-after-photos checklist; anything else is the plain `visit` tag.
 */
export async function POST(request: Request, { params }: { params: { token: string; id: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json({ error: 'This link is no longer active — ask the office for a new one.' }, { status: 404 })
  const visit = await loadCrewVisit(admin, crew, params.id)
  if (!visit) return NextResponse.json({ error: 'Visit not found' }, { status: 404 })
  // A finished visit is closed to the crew (lib/crew-link.ts crewAccessClosed; the money steps, collect and pay link, stay open).
  if (await crewAccessClosedNow(admin, crew.orgId, { status: visit.status, completedAt: visit.completedAt })) return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE, permanent: true }, { status: 410 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const photoId = typeof body?.photoId === 'string' ? body.photoId : ''
  if (!UUID_RE.test(photoId)) return NextResponse.json({ error: 'photoId is required' }, { status: 400 })
  const photoTag = typeof body?.photo_tag === 'string' && (CREW_PHOTO_TAGS as readonly string[]).includes(body.photo_tag) ? body.photo_tag : 'visit'
  // Extras stop at the limit; the four required angles never count against it (a runaway retake count stops them).
  const counted = await countCrewVisitPhotos(admin, crew.orgId, visit.id).catch(() => null)
  if (!counted) return NextResponse.json({ error: 'Couldn’t save the photo — try again.' }, { status: 503 })
  const requiredAngle = photoTag !== 'visit' && photoTag !== 'other_final'
  if (requiredAngle ? counted.required >= CREW_VISIT_REQUIRED_PHOTO_CAP : counted.extras >= CREW_VISIT_PHOTO_LIMIT) return NextResponse.json({ error: `That’s the most photos for one visit (${CREW_VISIT_PHOTO_LIMIT}).` }, { status: 429 })
  const result = await finalizeVisitPhotoUpload(admin, {
    orgId: crew.orgId,
    visitId: visit.id,
    photoId,
    photoTag,
    mimeType: typeof body?.mime_type === 'string' ? body.mime_type : null,
    fileSize: typeof body?.file_size === 'number' ? body.file_size : null,
    uploadedBy: null,
  })
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, photoId: result.photo.id })
}
