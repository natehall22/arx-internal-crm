'use client'

/**
 * A supplier bill's file from the browser, in two steps so the bill is never saved without it by surprise: `sendCostFile` puts the bytes in
 * storage BEFORE the bill is saved (a failure there saves nothing), `attachCostFile` ties the stored file to the bill's cost after. The second
 * is safe to repeat. Routes: /api/ops/jobs/[id]/cost-attachments/register and /finalize.
 */
import { multipartFilenameForUpload } from '@/lib/files/storage'
import { fetchOpsJson } from '@/lib/job-document-upload'
import { shrinkFileForUpload } from '@/lib/photo-shrink'
import { uploadToSignedUrl } from '@/lib/supabase/client'

export type SentCostFile = { jobId: string; attachmentId: string; documentId: string; mimeType: string | null; size: number }

const post = (jobId: string, step: 'register' | 'finalize', body: unknown) =>
  fetchOpsJson(`/api/ops/jobs/${jobId}/cost-attachments/${step}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export async function sendCostFile(jobId: string, picked: File): Promise<SentCostFile> {
  const file = await shrinkFileForUpload(picked)
  const slot = await post(jobId, 'register', { filename: multipartFilenameForUpload(file, 'bill') })
  const { error } = await uploadToSignedUrl(String(slot.bucket), String(slot.storagePath), String(slot.signedUploadToken), file, { contentType: file.type || 'application/octet-stream' })
  if (error) throw new Error(error.message)
  return { jobId, attachmentId: String(slot.attachmentId), documentId: String(slot.documentId), mimeType: file.type || null, size: file.size }
}

export async function attachCostFile(sent: SentCostFile, costLineId: string): Promise<void> {
  await post(sent.jobId, 'finalize', { attachment_id: sent.attachmentId, document_id: sent.documentId, job_cost_line_id: costLineId, mime_type: sent.mimeType, file_size: sent.size })
}
