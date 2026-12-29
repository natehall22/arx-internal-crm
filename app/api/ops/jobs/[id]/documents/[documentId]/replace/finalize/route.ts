import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { FILES_BUCKET } from '@/lib/files/storage'
import { findStorageObjectByRecordPrefix } from '@/lib/files/direct-upload-utils'
import { checkStoredUpload } from '@/lib/storage-head'
import { createReplacementDocumentVersion, loadReplaceSource } from '@/lib/files/documents'
import { revisionVersionNote } from '@/lib/files/drawings'
import { isCostFile } from '@/lib/files/cost-files'
import { mayAttachCostFiles, maySeeCostFiles } from '@/lib/cost-file-access'

export const runtime = 'nodejs'

function resolveDocumentFolder(linkedRecordType: string | null) {
  if (linkedRecordType === 'contract') return 'contracts'
  if (linkedRecordType === 'change_order') return 'change_orders'
  return 'documents'
}

export async function POST(
  request: Request,
  { params }: { params: { id: string; documentId: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const supabase = createServiceClient()
    const jobId = params.id
    const existingDocumentId = params.documentId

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
    const newDocumentId =
      typeof body?.new_document_id === 'string'
        ? body.new_document_id
        : typeof body?.newDocumentId === 'string'
          ? body.newDocumentId
          : ''
    if (!newDocumentId) {
      return NextResponse.json({ error: 'newDocumentId is required' }, { status: 400 })
    }

    // Drawings: a revision date + short note, stored by the one writer (lib/files/drawings.ts revisionVersionNote).
    const versionNote =
      body?.revision_date != null || body?.revision_note != null
        ? revisionVersionNote({ date: body?.revision_date, note: body?.revision_note })
        : body?.version_note != null
          ? String(body.version_note)
          : null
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

    // Only the current (active) version can be replaced; its share tick is read so the new version keeps it.
    const existingDocument = await loadReplaceSource(supabase, { orgId: profile.org_id, jobId, documentId: existingDocumentId })

    if (!existingDocument) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 })
    }

    // A supplier cost file: not there for people who may not see costs; a new version needs the permission to add one.
    if (isCostFile(existingDocument)) {
      if (!(await maySeeCostFiles(supabase, profile))) return NextResponse.json({ error: 'Document not found' }, { status: 404 })
      if (!(await mayAttachCostFiles(supabase, profile))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (
      existingDocument.is_protected &&
      !['admin', 'owner', 'operations', 'regional_manager'].includes(profile.role)
    ) {
      return NextResponse.json(
        { error: 'Protected document replacement is restricted' },
        { status: 403 }
      )
    }

    const folder = resolveDocumentFolder(existingDocument.linked_record_type)
    const folderPath = `${profile.org_id}/jobs/${jobId}/${folder}`
    const found = await findStorageObjectByRecordPrefix(supabase, FILES_BUCKET, folderPath, newDocumentId)
    if (!found) {
      return NextResponse.json(
        { error: 'Upload not found in storage. Try uploading again.' },
        { status: 400 }
      )
    }

    // What the file really is, from its bytes (never the name or claimed type): active content (SVG, HTML) is refused.
    const content = await checkStoredUpload(supabase, FILES_BUCKET, found.storagePath, 'document', mimeType || found.mimeType)
    if (!content.ok) {
      if (content.reason === 'unreadable') return NextResponse.json({ error: 'Couldn’t check the file. Try again.' }, { status: 503 })
      await supabase.storage.from(FILES_BUCKET).remove([found.storagePath])
      return NextResponse.json({ error: 'That kind of file can’t be uploaded here.' }, { status: 400 })
    }

    const versionPayloads = createReplacementDocumentVersion({
      previous: existingDocument,
      storagePath: found.storagePath,
      filename: found.displayFilename,
      fileSize: found.size ?? fileSize,
      mimeType: content.mime,
      uploadedBy: profile.id,
      versionNote,
    })

    // Conditional: a second tab (or a double tap) that replaces the same version finds it already superseded and stops,
    // instead of leaving two current versions.
    const { data: superseded, error: supersedeError } = await supabase
      .from('documents')
      .update(versionPayloads.previousDocumentUpdate)
      .eq('id', existingDocumentId)
      .eq('org_id', profile.org_id)
      .eq('status', 'active')
      .select('id')

    if (supersedeError) {
      return NextResponse.json({ error: supersedeError.message }, { status: 500 })
    }
    if (!superseded || superseded.length === 0) {
      await supabase.storage.from(FILES_BUCKET).remove([found.storagePath])
      return NextResponse.json({ error: 'A newer version was just uploaded. Refresh to see it.' }, { status: 409 })
    }

    const { data: newDocument, error: newDocumentError } = await supabase
      .from('documents')
      .insert({
        id: newDocumentId,
        ...versionPayloads.newDocumentInsert,
      })
      .select('*')
      .single()

    if (newDocumentError) {
      await supabase
        .from('documents')
        .update({ status: 'active' })
        .eq('id', existingDocumentId)
        .eq('org_id', profile.org_id)
        .eq('status', 'superseded')

      await supabase.storage.from(FILES_BUCKET).remove([found.storagePath])

      return NextResponse.json({ error: newDocumentError.message }, { status: 500 })
    }

    return NextResponse.json({ document: newDocument })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to finalize document replacement'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
