/**
 * Server side of photo previews (lib/files/photo-preview.ts): the upload slot, removal, the count of strays, and ONE
 * batch signing call for a list. Everything here is best effort: a preview never fails a photo, and a missing one just
 * means the list shows the full picture.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { PREVIEW_MAX_BYTES, photoPreviewFolder, photoPreviewPath } from '@/lib/files/photo-preview'
import { signedUploadTokenForPath } from '@/lib/files/signed-upload'
import { FILES_BUCKET } from '@/lib/files/storage'
import { pathInOrg } from '@/lib/files/storage-path-guard'

export type PreviewSlot = { storagePath: string; signedUploadToken: string }

/** The signed upload slot for a photo's preview (same gated register route as the photo). Null = none; the photo still goes up. */
export async function photoPreviewSlot(admin: SupabaseClient, storagePath: string): Promise<PreviewSlot | null> {
  const path = photoPreviewPath(storagePath)
  if (!path) return null
  try {
    const signed = await signedUploadTokenForPath(admin, FILES_BUCKET, path)
    return 'error' in signed ? null : { storagePath: path, signedUploadToken: signed.token }
  } catch {
    return null
  }
}

export async function removePhotoPreview(admin: SupabaseClient, storagePath: string): Promise<void> {
  const path = photoPreviewPath(storagePath)
  if (!path) return
  try {
    await admin.storage.from(FILES_BUCKET).remove([path])
  } catch (error) {
    console.error('[photo-preview] remove failed', error)
  }
}

/**
 * Stray previews, for the public crew links' upload limits: a preview slot must not be a way to store files the limits on
 * `photos/` never count. Stray = no photo behind it, over PREVIEW_MAX_BYTES, or not a JPEG. `photoNames` = the objects in
 * `photoFolder`, listed with the same limit of 1,000. Null = couldn't check (refuse).
 */
export async function countOrphanPreviews(admin: SupabaseClient, photoFolder: string, photoNames: string[]): Promise<number | null> {
  const { data, error } = await admin.storage.from(FILES_BUCKET).list(photoPreviewFolder(photoFolder), { limit: 1000 })
  if (error) return null
  const photos = new Set(photoNames.map((name) => `${name}.jpg`))
  return (data ?? []).filter((o) => {
    const meta = (o.metadata ?? {}) as { size?: number; mimetype?: string }
    return !photos.has(o.name) || (meta.size ?? 0) > PREVIEW_MAX_BYTES || meta.mimetype !== 'image/jpeg'
  }).length
}

/**
 * Signed preview links for a list of photo paths, in ONE storage call (never one per photo). A photo without a preview comes
 * back with an error and no link in the batch answer, so it is simply absent from the map and the caller shows the full
 * picture. Only paths inside `orgId`'s own folder are signed: a row's `storage_path` is not proof of anything.
 */
export async function signPhotoPreviews(admin: SupabaseClient, orgId: string, storagePaths: Array<string | null | undefined>, ttlSeconds = 60 * 60): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const wanted = new Map<string, string>() // preview path -> photo path
  for (const p of storagePaths) {
    if (!pathInOrg(p, orgId)) continue
    const preview = photoPreviewPath(p)
    if (preview) wanted.set(preview, p)
  }
  if (wanted.size === 0) return out
  try {
    const { data, error } = await admin.storage.from(FILES_BUCKET).createSignedUrls(Array.from(wanted.keys()), ttlSeconds)
    if (error || !data) return out
    for (const item of data) {
      const photo = item.path ? wanted.get(item.path) : undefined
      if (photo && !item.error && item.signedUrl) out.set(photo, item.signedUrl)
    }
  } catch (error) {
    console.error('[photo-preview] signing failed', error)
  }
  return out
}
