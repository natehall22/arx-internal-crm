import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { signPhotoPreviews } from '@/lib/files/photo-preview-db'
import { loadJobPhotosRequired } from '@/lib/job-photos-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { crewPhotosShared } from '@/lib/portal/sharing'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { seesCompanyJobBoard } from '@/lib/threads/visibility'

export const runtime = 'nodejs'

// Uploads go through ./register + ./finalize (direct to storage, no body-size limit).

export async function GET(
  _request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const supabase = createServiceClient()
    const jobId = params.id

    const { data: job } = await supabase
      .from('production_jobs')
      .select('id')
      .eq('id', jobId)
      .eq('org_id', profile.org_id)
      .single()

    if (!job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const { data: photos, error } = await supabase
      .from('photos')
      .select('id, photo_tag, filename, created_at, uploaded_by, work_order_id, storage_path')
      .eq('org_id', profile.org_id)
      .eq('job_id', jobId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(200)

    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code || null },
        { status: 500 }
      )
    }

    const photoRows = photos || []
    const uploaderIds = Array.from(
      new Set(photoRows.map((photo) => photo.uploaded_by).filter(Boolean))
    ) as string[]

    let uploaderNameById: Record<string, string> = {}
    if (uploaderIds.length > 0) {
      const { data: uploaders } = await supabase
        .from('users')
        .select('id, full_name')
        .in('id', uploaderIds)
        .eq('org_id', profile.org_id)

      uploaderNameById = Object.fromEntries(
        (uploaders || []).map((user) => [user.id, user.full_name || 'Unknown'])
      )
    }

    // Grids show the small preview; one signing call for the whole list. No preview = null = the grid loads the full photo.
    const previews = await signPhotoPreviews(supabase, profile.org_id, photoRows.map((photo) => photo.storage_path))
    const photosWithUploaderNames = photoRows.map(({ storage_path, ...photo }) => ({
      ...photo,
      preview_url: (storage_path && previews.get(storage_path)) || null,
      uploaded_by_name: photo.uploaded_by ? uploaderNameById[photo.uploaded_by] || null : null,
    }))

    // "Show to customer" is offered only when the company uses the portal, and only to people who may open the job's Files.
    const portalOn = await isOrgFeatureOn(profile.org_id, 'customerPortal')
    const viewer = portalOn ? await resolveThreadViewer(supabase, profile) : null
    const canShare = !!viewer && seesCompanyJobBoard(viewer)
    let sharedIds: string[] = []
    if (canShare) {
      // `shared_with_customer` exists once migration 202611150010 is applied; before it nothing is shared.
      const { data: shared, error: sharedError } = await supabase.from('photos').select('id').eq('org_id', profile.org_id).eq('job_id', jobId).eq('shared_with_customer', true).is('deleted_at', null)
      if (!sharedError) sharedIds = ((shared || []) as Array<{ id: string }>).map((r) => r.id)
    }
    // Claim evidence: which photos have a separate original (`original_path` exists once migration 202612020030 is applied; before it none do).
    const { data: withOriginal, error: originalError } = await supabase.from('photos').select('id, storage_path, original_path').eq('org_id', profile.org_id).eq('job_id', jobId).not('original_path', 'is', null).is('deleted_at', null)
    const originalIds = new Set(originalError ? [] : ((withOriginal || []) as Array<{ id: string; storage_path: string | null; original_path: string | null }>).filter((r) => r.original_path && r.original_path !== r.storage_path).map((r) => r.id))
    const portal = { on: portalOn, canShare, crewPhotos: canShare ? await crewPhotosShared(supabase, profile.org_id, jobId) : false }
    return NextResponse.json({ photos: photosWithUploaderNames.map((p) => ({ ...p, shared_with_customer: sharedIds.includes(p.id), has_original: originalIds.has(p.id) })), portal, photosRequired: await loadJobPhotosRequired(supabase, profile.org_id) })
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to load photos' },
      { status: 500 }
    )
  }
}
