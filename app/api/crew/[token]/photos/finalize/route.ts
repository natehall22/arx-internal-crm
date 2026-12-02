import { NextResponse } from 'next/server'

import { createServiceClient } from '@/lib/supabase/service'
import { CREW_PHOTO_TAGS } from '@/lib/final-photo-tags'
import { CREW_LINK_MAX_PHOTOS, crewCallName, crewLinkPhotoCounts, resolveCrewLink } from '@/lib/crew-link'
import { finalizeJobPhotoUpload } from '@/lib/job-photo-upload'
import { completeTradeFromCrewPhotos } from '@/lib/job-status-events'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { DAILY_LOG_TAG } from '@/lib/project-tools/daily-logs-db'

export const runtime = 'nodejs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/crew/[token]/photos/finalize — body: { photoId, photo_tag, mime_type?, file_size? }
 *
 * Records a crew photo against the token's trade. Tags are limited to the
 * walk-around angles + "other"; the photo always lands on the token's own job.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const link = await resolveCrewLink(admin, params.token)
  if (!link.ok) {
    return NextResponse.json(
      {
        error:
          link.reason === 'expired'
            ? `This photo link has expired — call ${await crewCallName(admin, link.orgId)}.`
            : 'This photo link is no longer active.',
      },
      { status: link.reason === 'expired' ? 410 : 404 }
    )
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const photoId = typeof body?.photoId === 'string' ? body.photoId : ''
  if (!UUID_RE.test(photoId)) {
    return NextResponse.json({ error: 'photoId is required' }, { status: 400 })
  }
  const photoTag = typeof body?.photo_tag === 'string' ? body.photo_tag : ''
  // A daily-log photo (project tools) is a note's picture, not a walk-around angle: it never completes the trade.
  const isDailyLog = photoTag === DAILY_LOG_TAG && (await isOrgFeatureOn(link.ctx.orgId, 'projectTools'))
  if (!isDailyLog && !(CREW_PHOTO_TAGS as readonly string[]).includes(photoTag)) {
    return NextResponse.json({ error: 'Invalid photo type' }, { status: 400 })
  }

  const counts = await crewLinkPhotoCounts(admin, link.ctx)
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  if (total >= CREW_LINK_MAX_PHOTOS) {
    return NextResponse.json(
      { error: `Photo limit reached for this job — call ${await crewCallName(admin, link.ctx.orgId)}.` },
      { status: 429 }
    )
  }

  const result = await finalizeJobPhotoUpload(admin, {
    orgId: link.ctx.orgId,
    jobId: link.ctx.jobId,
    photoId,
    photoTag,
    mimeType: typeof body?.mime_type === 'string' ? body.mime_type : null,
    fileSize: typeof body?.file_size === 'number' ? body.file_size : null,
    uploadedBy: null,
    workOrderId: link.ctx.workOrderId,
    original: body?.original === true,
    originalIsDisplay: body?.original_is_display === true,
  })
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }
  if (isDailyLog) return NextResponse.json({ ok: true, photoId: result.photo.id, tradeDone: false })
  // The 4th walk-around angle IS "this crew is done" — record it here instead of
  // waiting for ops to tap "mark done". Never completes the job itself.
  let tradeDone = false
  try {
    const done = await completeTradeFromCrewPhotos(admin, {
      orgId: link.ctx.orgId,
      jobId: link.ctx.jobId,
      workOrderId: link.ctx.workOrderId,
    })
    tradeDone = done.completed
  } catch (error) {
    console.error('[crew finalize] auto-complete trade failed', link.ctx.workOrderId, error)
  }
  return NextResponse.json({ ok: true, photoId: result.photo.id, tradeDone })
}
