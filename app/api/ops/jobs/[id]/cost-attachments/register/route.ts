import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { FILES_BUCKET, buildCostAttachmentStoragePath, safeUploadFilename } from '@/lib/files/storage'
import { signedUploadTokenForPath } from '@/lib/files/signed-upload'
import { authorizeJobCost } from '@/lib/job-cost-record'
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
    // The same gate as adding the cost line itself.
    const gate = await authorizeJobCost(supabase, profile, params.id)
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status })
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

    if (!rawName.trim() || !jobCostLineId) {
      return NextResponse.json(
        { error: 'filename and job_cost_line_id are required' },
        { status: 400 }
      )
    }

    const { data: costLine } = await supabase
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
