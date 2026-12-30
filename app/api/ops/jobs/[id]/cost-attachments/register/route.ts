import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { FILES_BUCKET, buildCostAttachmentStoragePath, safeUploadFilename } from '@/lib/files/storage'
import { signedUploadTokenForPath } from '@/lib/files/signed-upload'
import { costFileRefusal } from '@/lib/cost-file-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

export const runtime = 'nodejs'

export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'jobCosts')
    if (planOff) return planOff
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const supabase = createServiceClient()
    // Who may attach a cost file: lib/cost-file-access.ts.
    const refused = await costFileRefusal(supabase, profile)
    if (refused) return NextResponse.json({ error: refused.error }, { status: refused.status })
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

    const body = await request.json().catch(() => null)
    const rawName = typeof body?.filename === 'string' ? body.filename : ''
    const jobCostLineId =
      typeof body?.job_cost_line_id === 'string'
        ? body.job_cost_line_id
        : typeof body?.jobCostLineId === 'string'
          ? body.jobCostLineId
          : ''

    if (!rawName.trim()) {
      return NextResponse.json({ error: 'filename is required' }, { status: 400 })
    }

    // No cost line yet = a supplier bill that is saved after its file is up; finalize still needs the line, so nothing is listed without one.
    const { data: costLine } = !jobCostLineId ? { data: true } : await supabase
      .from('job_cost_lines')
      .select('id, job_id')
      .eq('id', jobCostLineId)
      .eq('org_id', profile.org_id)
      .eq('job_id', jobId)
      .single()

    if (!costLine) {
      return NextResponse.json({ error: 'Cost line not found' }, { status: 404 })
    }

    const attachmentId = crypto.randomUUID()
    const documentId = crypto.randomUUID()
    const safeName = safeUploadFilename(rawName, 'attachment')
    const storagePath = buildCostAttachmentStoragePath({
      orgId: profile.org_id,
      jobId,
      attachmentId,
      filename: safeName,
    })

    const signed = await signedUploadTokenForPath(supabase, FILES_BUCKET, storagePath)
    if ('error' in signed) {
      return NextResponse.json({ error: signed.error }, { status: 500 })
    }

    return NextResponse.json({
      attachmentId,
      documentId,
      storagePath,
      bucket: FILES_BUCKET,
      jobCostLineId,
      signedUploadToken: signed.token,
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to register cost attachment upload'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
