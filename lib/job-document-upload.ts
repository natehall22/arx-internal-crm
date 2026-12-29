'use client'

/**
 * THE browser upload of one job document: register (signed upload URL) → straight to storage → finalize (the `documents` row). Used by the
 * job's Files card and by a permit's files. The file is sent as given: the caller has shrunk a picture that may be shrunk
 * (lib/photo-shrink.ts). A customer's own documents: lib/customer-document-upload.ts.
 */
import { multipartFilenameForUpload } from '@/lib/files/storage'
import { uploadToSignedUrl } from '@/lib/supabase/client'

/**
 * Upload routes return JSON; reverse proxies (e.g. Vercel) may respond with plain text on limits
 * (e.g. "413 Request Entity Too Large") before the handler runs — `response.json()` then throws
 * "Unexpected token 'R'..." which is confusing.
 */
async function parseUploadResponseJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    const t = text.replace(/\s+/g, ' ').trim()
    const tooLarge =
      response.status === 413 ||
      /request entity too large|payload too large|body exceeded|max body/i.test(t)
    if (tooLarge) {
      throw new Error(
        'This file exceeds the server upload size limit (often about 4.5 MB on typical hosted deployments). Compress the image or use a smaller file.'
      )
    }
    throw new Error(t.slice(0, 200) || `Upload failed (HTTP ${response.status})`)
  }
}

export async function fetchOpsJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, credentials: 'include' })
  const data = await parseUploadResponseJson(response)
  if (!response.ok) {
    throw new Error(String(data.error || 'Request failed'))
  }
  return data
}

/** Uploads one file and answers the new document's id. Throws with a sentence a person can read. */
export async function uploadJobDocument(
  jobId: string,
  file: File,
  opts: { category: string; title: string; description?: string | null; documentRole?: string | null; fallbackName?: string; revisionDate?: string | null; revisionNote?: string | null }
): Promise<string> {
  const post = (step: 'register' | 'finalize', body: unknown) =>
    fetchOpsJson(`/api/ops/jobs/${jobId}/documents/${step}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const reg = await post('register', { filename: multipartFilenameForUpload(file, opts.fallbackName ?? 'document'), ...(opts.documentRole ? { document_role: opts.documentRole } : {}) })
  const documentId = String(reg.documentId)
  const { error } = await uploadToSignedUrl(String(reg.bucket), String(reg.storagePath), String(reg.signedUploadToken), file, { contentType: file.type || 'application/octet-stream' })
  if (error) throw new Error(error.message)
  await post('finalize', {
    documentId,
    category: opts.category,
    title: opts.title,
    description: opts.description ?? null,
    document_role: opts.documentRole ?? null,
    linked_record_type: null,
    linked_record_id: null,
    mime_type: file.type || null,
    file_size: file.size,
    ...('revisionDate' in opts ? { revision_date: opts.revisionDate ?? null, revision_note: opts.revisionNote ?? null } : {}),
  })
  return documentId
}
