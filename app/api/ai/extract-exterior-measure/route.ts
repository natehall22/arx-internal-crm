import { pathInOrg } from '@/lib/files/storage-path-guard'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { runAi } from '@/lib/ai/door'
import { exteriorScanTask } from '@/lib/ai/tasks'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { isCostFile } from '@/lib/files/cost-files'
import { FILES_BUCKET } from '@/lib/files/storage'
import { stitchElevationPhotos, type ImageBuffer } from '@/lib/stitch-elevation-photos'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/** Above the scan task timeout (90 s) plus photo download/stitching. */
export const maxDuration = 150

// The prompt and the model live in the AI door's task registry (lib/ai/tasks.ts, `exteriorScanTask`); the door checks
// the company switch, the job-board permission and the spend limits before any photo is downloaded.

export async function POST(request: NextRequest) {
  try {
    const { authUser, profile } = await requireAuthApi()
    const roofMeasureOff = await orgFeatureOffResponse(profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff
    const supabase = createServiceClient()

    const body = await request.json().catch(() => null)
    const { reportId, elevationId }: { reportId?: string; elevationId?: string } = body || {}
    // Typed by staff, sent by the browser: only a real label and a real positive length reach the prompt.
    const scaleReferenceLabel = typeof body?.scaleReferenceLabel === 'string' && body.scaleReferenceLabel.trim() ? body.scaleReferenceLabel.trim().slice(0, 200) : undefined
    const ftNum = Number(body?.scaleReferenceFt)
    const scaleReferenceFt = typeof body?.scaleReferenceFt === 'number' && Number.isFinite(ftNum) && ftNum > 0 && ftNum < 1000 ? ftNum : undefined

    if (!reportId || !elevationId) {
      return NextResponse.json({ error: 'reportId and elevationId are required' }, { status: 400 })
    }

    let photoCount = 0
    const run = await runAi(exteriorScanTask, { userId: authUser.id, profile }, async () => {
      // Verify the report belongs to this org
      const { data: report } = await supabase
        .from('job_measure_reports')
        .select('id, org_id')
        .eq('id', reportId)
        .eq('org_id', profile.org_id)
        .single()
      if (!report) return { notFound: true }

      // Fetch up to 6 photos — stitching handles the token budget via downscaling
      const { data: photos } = await supabase
        .from('job_measure_photos')
        .select('id, storage_path, mime_type, filename')
        .eq('org_id', profile.org_id)
        .eq('report_id', reportId)
        .eq('elevation_id', elevationId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(6)

      if (!photos || photos.length === 0) {
        return { reject: { status: 400, message: 'No photos found for this elevation. Upload photos first, then scan.' } }
      }

      // Download all photos in parallel
      const imageBuffers = await Promise.all(
        photos.map(async (photo): Promise<ImageBuffer | null> => {
          if (isCostFile(photo) || !pathInOrg(photo.storage_path, profile.org_id)) return null
          const { data, error } = await supabase.storage.from(FILES_BUCKET).download(photo.storage_path)
          if (error || !data) return null
          const buffer = Buffer.from(await data.arrayBuffer())
          const mimeType =
            photo.mime_type ||
            (photo.filename?.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg')
          return { buffer, mimeType }
        })
      )

      const validBuffers = imageBuffers.filter(Boolean) as ImageBuffer[]
      if (validBuffers.length === 0) {
        return { reject: { status: 500, message: 'Could not load photos from storage' } }
      }
      photoCount = validBuffers.length

      // Stitch into a single panorama — gives AI continuous context across the full elevation
      const imageJpegBase64 = await stitchElevationPhotos(validBuffers)
      return {
        input: { scaleReferenceLabel, scaleReferenceFt, imageJpegBase64 },
        recordIds: [String(reportId), ...photos.map((p) => String(p.id))],
      }
    })

    if (!run.ok) {
      if (run.code === 'not_found') return NextResponse.json({ error: 'Report not found' }, { status: 404 })
      if (run.code === 'bad_output') return NextResponse.json({ error: 'AI returned an unreadable response. Try again.' }, { status: 500 })
      return NextResponse.json({ error: run.message }, { status: run.status })
    }
    const estimates = run.output

    return NextResponse.json({
      estimates,
      aiRunId: run.aiRunId,
      photoCount,
      stitched: photoCount > 1,
      scaleApplied: Boolean(scaleReferenceLabel && scaleReferenceFt),
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'AI scan failed'
    console.error('AI exterior scan error:', error)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
