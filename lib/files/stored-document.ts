import type { SupabaseClient } from '@supabase/supabase-js'

import { FILES_OBJECT_BUCKET, isSafeFilesPath } from '@/lib/files/files-object'
import { FILES_BUCKET } from '@/lib/files/storage'
import { pathInOrg } from '@/lib/files/storage-path-guard'

/** Where the signing engine keeps what it files on a customer, all under `org/<org>/` in the `files` bucket. */
const SIGNED_FOLDERS = ['signing/requests/', 'signing/contract/', 'signing/change-order/', 'contracts/', 'change-orders/', 'quotes/'] as const

/**
 * Pure: which bucket holds a stored document or photo of THIS company. Uploads live in `project-files` (`<org>/…`); signed copies and
 * certificates (lib/signing/complete.ts `fileSignedCopies`) live in `files`, only under the folders above of the caller's own
 * company. Any other path (another company's upload or signed copy, an unsigned
 * upload) and any unsafe path is null: never signed. Staff can edit `storage_path` on their own rows, so the row being theirs proves nothing.
 */
export function storedDocumentBucket(orgId: string, path: string): string | null {
  if (!orgId || !isSafeFilesPath(path)) return null
  const upload: boolean = pathInOrg(path, orgId) // typed: the guard would narrow `path` to never below
  if (upload) return FILES_BUCKET
  return SIGNED_FOLDERS.some((f) => path.startsWith(`org/${orgId}/${f}`)) ? FILES_OBJECT_BUCKET : null
}

/**
 * Server: a short-lived link to a `documents` / `photos` object, from the bucket it is really in. The caller has already checked that the
 * person may open that row. Null when it cannot be signed.
 */
export async function signStoredDocument(admin: SupabaseClient, orgId: string, path: string, ttlSeconds: number, options?: { download?: boolean }): Promise<string | null> {
  const bucket = storedDocumentBucket(orgId, path)
  if (!bucket) return null
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, ttlSeconds, options?.download ? { download: true } : undefined)
  return error || !data?.signedUrl ? null : data.signedUrl
}
