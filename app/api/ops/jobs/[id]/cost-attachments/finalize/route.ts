import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { FILES_BUCKET } from '@/lib/files/storage'
import { findStorageObjectByRecordPrefix } from '@/lib/files/direct-upload-utils'
import { checkStoredUpload } from '@/lib/storage-head'
import { COST_FILE_CATEGORY } from '@/lib/files/cost-files'
import { savedUpload, settleFailedSave } from '@/lib/files/finalize-once'
import { buildSoftDeleteDocumentUpdate, newDocumentInsert } from '@/lib/files/documents'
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
      .select('id, customer_id')
      .eq('id', jobId)
      .eq('org_id', profile.org_id)
      .single()

    if (!job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const body = await request.json().catch(() => null)
    const attachmentId =
      typeof body?.attachment_id === 'string'
        ? body.attachment_id
        : typeof body?.attachmentId === 'string'
          ? body.attachmentId
          : ''
    const documentId =
      typeof body?.document_id === 'string'
        ? body.document_id
        : typeof body?.documentId === 'string'
          ? body.documentId
          : ''
    const jobCostLineId =
      typeof body?.job_cost_line_id === 'string'
        ? body.job_cost_line_id
        : typeof body?.jobCostLineId === 'string'
          ? body.jobCostLineId
          : ''

    if (!attachmentId || !documentId || !jobCostLineId) {
      return NextResponse.json(
        { error: 'attachmentId, documentId, and job_cost_line_id are required' },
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

    const mimeType =
      typeof body?.mime_type === 'string'
        ? body.mime_type
        : typeof body?.mimeType === 'string'
          ? body.mimeType
          : null
    const fileSize =
      typeof body?.file_size === 'number'
        ? body.file_size
        : typeof body?.fileSize === 'number'
          ? body.fileSize
          : null

    const folderPath = `${profile.org_id}/jobs/${jobId}/costs`
    const found = await findStorageObjectByRecordPrefix(supabase, FILES_BUCKET, folderPath, attachmentId)
    if (!found) {
      return NextResponse.json(
        { error: 'Upload not found in storage. Try uploading again.' },
        { status: 400 }
      )
    }

    // Each step is safe to repeat (a double tap, a retry, two at once): the file's document, then its link to the cost line.
    const linked = async () => {
      const { data, error } = await supabase.from('cost_attachments').select('*').eq('id', attachmentId).eq('org_id', profile.org_id).maybeSingle()
      if (error) throw new Error(`Could not check the upload: ${error.message}`)
      return data
    }
    let document = await savedUpload(supabase, profile.org_id, 'documents', found.storagePath)
    if (document?.deleted_at) return NextResponse.json({ error: 'That upload did not finish. Try uploading again.' }, { status: 409 })

    if (!document) {
      // What the file really is, from its bytes (never the name or claimed type): active content (SVG, HTML) is refused.
      const content = await checkStoredUpload(supabase, FILES_BUCKET, found.storagePath, 'document', mimeType || found.mimeType)
      if (!content.ok) {
        if (content.reason === 'unreadable') return NextResponse.json({ error: 'Couldn’t check the file. Try again.' }, { status: 503 })
        await supabase.storage.from(FILES_BUCKET).remove([found.storagePath])
        return NextResponse.json({ error: 'That kind of file can’t be uploaded here.' }, { status: 400 })
      }

      const documentPayload = newDocumentInsert({
        orgId: profile.org_id,
        jobId,
        customerId: job.customer_id || null,
        linkedRecordType: null,
        linkedRecordId: null,
        documentRole: null,
        storagePath: found.storagePath,
        filename: found.displayFilename,
        fileSize: found.size ?? fileSize,
        mimeType: content.mime,
        category: COST_FILE_CATEGORY,
        title: null,
        description: null,
        uploadedBy: profile.id,
      })

      const { data: inserted, error: documentError } = await supabase
        .from('documents')
        .insert({
          id: documentId,
          ...documentPayload,
        })
        .select('*')
        .single()

      document = documentError ? (await settleFailedSave(supabase, { orgId: profile.org_id, table: 'documents', storagePath: found.storagePath })).row : inserted
      if (!document) return NextResponse.json({ error: documentError?.message || 'Could not save the file' }, { status: 500 })
    }

    const already = await linked()
    if (already) return NextResponse.json({ attachment: already, document })

    const { data: attachment, error: attachmentError } = await supabase
      .from('cost_attachments')
      .insert({
        id: attachmentId,
        org_id: profile.org_id,
        job_cost_line_id: jobCostLineId,
        document_id: document.id,
        created_by: profile.id,
      })
      .select('*')
      .single()

    if (attachmentError) {
      // The twin linked it first: that is the answer (a failed check throws, and the file stays).
      const twin = await linked()
      if (twin) return NextResponse.json({ attachment: twin, document })
      // Really failed: take the document off the list, then its file.
      const { error: undoError } = await supabase
        .from('documents')
        .update(buildSoftDeleteDocumentUpdate({ deletedBy: profile.id, reason: 'Upload did not finish' }))
        .eq('id', document.id)
        .eq('org_id', profile.org_id)
      if (!undoError) await supabase.storage.from(FILES_BUCKET).remove([found.storagePath])
      return NextResponse.json({ error: attachmentError.message }, { status: 500 })
    }

    return NextResponse.json({ attachment, document })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to finalize cost attachment upload'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
