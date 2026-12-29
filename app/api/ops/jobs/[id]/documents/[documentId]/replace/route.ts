import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { FILES_BUCKET, buildJobDocumentStoragePath } from '@/lib/files/storage'
import { saveNewVersion } from '@/lib/files/replace-version'
import { createReplacementDocumentVersion, loadReplaceSource } from '@/lib/files/documents'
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

    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const versionNoteRaw = formData.get('version_note')

    if (!file) {
      return NextResponse.json({ error: 'File is required' }, { status: 400 })
    }

    const newDocumentId = crypto.randomUUID()
    const storagePath = buildJobDocumentStoragePath({
      orgId: profile.org_id,
      jobId,
      documentId: newDocumentId,
      filename: file.name,
      folder: resolveDocumentFolder(existingDocument.linked_record_type),
    })

    const fileBuffer = Buffer.from(await file.arrayBuffer())
    const { error: uploadError } = await supabase.storage
      .from(FILES_BUCKET)
      .upload(storagePath, fileBuffer, {
        contentType: file.type || 'application/octet-stream',
        upsert: false,
      })

    if (uploadError) {
      return NextResponse.json({ error: uploadError.message }, { status: 500 })
    }

    const versionPayloads = createReplacementDocumentVersion({
      previous: existingDocument,
      storagePath,
      filename: file.name,
      fileSize: file.size,
      mimeType: file.type || null,
      uploadedBy: profile.id,
      versionNote: versionNoteRaw ? String(versionNoteRaw) : null,
    })

    const saved = await saveNewVersion(supabase, { orgId: profile.org_id, previousId: existingDocumentId, newId: newDocumentId, storagePath, insert: versionPayloads.newDocumentInsert, repeatable: false })
    if (!saved.ok) {
      // Another version came first: this id was made here and never written, so nothing can point to the file.
      if (saved.lost) await supabase.storage.from(FILES_BUCKET).remove([storagePath])
      return NextResponse.json({ error: saved.error }, { status: saved.status })
    }
    return NextResponse.json({ document: saved.document })
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to replace document version' },
      { status: 500 }
    )
  }
}
