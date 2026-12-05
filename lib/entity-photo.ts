/**
 * ONE photo store for "an item with one optional picture" (server only): a price-book item and a plan template / package.
 * The routes (`/api/admin/pricing/items/[id]/image`, `/api/admin/service-plan-templates/[id]/image`) only decide WHO may
 * (their own role check) and call `savePhoto` / `removePhoto`; the browser side is `components/ui/photo-field.tsx`.
 *
 * Storage: the public `pricebook-item-images` bucket (migration 202609040001), path `<org id>/<file prefix><row id>.<ext>`,
 * written with the service client (the route is the gate). The stored value is that object's PUBLIC URL (+ `?v=` so a
 * replaced picture is not served from the 7-day cache). Public means anyone holding the URL can load it; ids are random
 * UUIDs, nothing lists the bucket, and customer pages (`/q`, the portal) hand out only the URLs of rows on that
 * customer's own quote / plans (`loadPhotoUrls` with ids taken from the customer's own records).
 *
 * Reads for display never throw: a photo is decoration, so a read that fails shows no photo (never breaks the quote or the portal).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export const PHOTO_BUCKET = 'pricebook-item-images'
export const PHOTO_ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const EXTS = ['jpg', 'png', 'webp', 'gif']
const ID_CHUNK = 200

export const PHOTOS_NOT_READY = 'Photos turn on once the database update for them is applied.'

export type PhotoTarget = {
  table: 'pricebook_items' | 'service_plan_templates'
  /** Added before the row id in the object name, so two kinds of row can never share an object. */
  filePrefix: string
  notFound: string
  /** The table has an `updated_at` the caller may need back (templates: it is the editor's save version). */
  returnsUpdatedAt: boolean
}
export const PRICEBOOK_ITEM_PHOTO: PhotoTarget = { table: 'pricebook_items', filePrefix: '', notFound: 'Price item not found', returnsUpdatedAt: false }
export const PLAN_TEMPLATE_PHOTO: PhotoTarget = { table: 'service_plan_templates', filePrefix: 'plan-', notFound: 'Plan not found', returnsUpdatedAt: true }

export type PhotoResult = { ok: true; image_url: string | null; updated_at?: string } | { ok: false; status: number; error: string }

async function findRow(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string): Promise<{ row: { id: string; image_url: string | null } | null; error: PhotoResult | null }> {
  const { data, error } = await orgDb(admin, orgId).from(target.table).select('id, image_url').eq('id', id).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'image_url')) return { row: null, error: { ok: false, status: 503, error: PHOTOS_NOT_READY } }
    return { row: null, error: { ok: false, status: 404, error: target.notFound } } // includes "not a uuid"
  }
  if (!data) return { row: null, error: { ok: false, status: 404, error: target.notFound } }
  return { row: data as { id: string; image_url: string | null }, error: null }
}

/** Put (or replace) the one photo of a row. The row is looked up in THIS company first; the object name comes from the found row, never the URL. */
export async function savePhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string, file: unknown): Promise<PhotoResult> {
  const found = await findRow(admin, orgId, target, id)
  if (!found.row) return found.error as PhotoResult
  if (!(file instanceof File)) return { ok: false, status: 400, error: 'file field required' }
  if (!PHOTO_ALLOWED_TYPES.has(file.type)) return { ok: false, status: 400, error: 'Only JPEG, PNG, WebP, and GIF are allowed' }
  if (file.size > PHOTO_MAX_BYTES) return { ok: false, status: 400, error: 'File must be under 5 MB' }
  const mimeSubtype = file.type.split('/')[1]
  if (!mimeSubtype) return { ok: false, status: 400, error: 'Invalid MIME type' }
  const ext = mimeSubtype.replace('jpeg', 'jpg')
  const base = `${orgId}/${target.filePrefix}${found.row.id}`
  const buffer = Buffer.from(await file.arrayBuffer())

  // A previous upload under another extension is removed so switching file types (jpg -> png) leaves no orphan.
  await admin.storage.from(PHOTO_BUCKET).remove(EXTS.filter((e) => e !== ext).map((e) => `${base}.${e}`))
  const { error: uploadError } = await admin.storage.from(PHOTO_BUCKET).upload(`${base}.${ext}`, buffer, { contentType: file.type, upsert: true, cacheControl: '604800' })
  if (uploadError) return { ok: false, status: 500, error: uploadError.message }
  const {
    data: { publicUrl },
  } = admin.storage.from(PHOTO_BUCKET).getPublicUrl(`${base}.${ext}`)
  const stored = `${publicUrl}?v=${Date.now()}`
  const { data: updated, error: updateError } = await orgDb(admin, orgId).from(target.table).update({ image_url: stored }).eq('id', found.row.id).select(target.returnsUpdatedAt ? 'id, updated_at' : 'id')
  if (updateError) return { ok: false, status: isMissingColumn(updateError, 'image_url') ? 503 : 500, error: isMissingColumn(updateError, 'image_url') ? PHOTOS_NOT_READY : updateError.message }
  const row = ((updated ?? []) as Array<{ updated_at?: string }>)[0]
  return { ok: true, image_url: stored, ...(target.returnsUpdatedAt && row?.updated_at ? { updated_at: row.updated_at } : {}) }
}

/** Take the photo off a row (and delete the stored object). */
export async function removePhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string): Promise<PhotoResult> {
  const found = await findRow(admin, orgId, target, id)
  if (!found.row) return found.error as PhotoResult
  if (found.row.image_url) await admin.storage.from(PHOTO_BUCKET).remove(EXTS.map((e) => `${orgId}/${target.filePrefix}${found.row!.id}.${e}`))
  const { data: updated, error } = await orgDb(admin, orgId).from(target.table).update({ image_url: null }).eq('id', found.row.id).select(target.returnsUpdatedAt ? 'id, updated_at' : 'id')
  if (error) return { ok: false, status: 500, error: error.message }
  const row = ((updated ?? []) as Array<{ updated_at?: string }>)[0]
  return { ok: true, image_url: null, ...(target.returnsUpdatedAt && row?.updated_at ? { updated_at: row.updated_at } : {}) }
}

/** A stored photo value that is safe to put in an <img> on a customer page: an https URL, nothing else. */
export function safePhotoUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s.length > 0 && s.length <= 1000 && /^https:\/\/[^\s"'<>]+$/i.test(s) ? s : null
}

/**
 * The photos of these rows (this company's only), id -> URL. A row without a photo, a database without the column and
 * any read error all give "no photo": a picture is decoration and must never stop a page from loading.
 */
export async function loadPhotoUrls(admin: SupabaseClient, orgId: string, table: PhotoTarget['table'], ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const unique = Array.from(new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0)))
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from(table).select('id, image_url').in('id', unique.slice(i, i + ID_CHUNK))
    if (error) {
      if (!isMissingColumn(error, 'image_url')) console.error(`[photos] ${table} read failed`, error.message)
      return out
    }
    for (const r of (data ?? []) as Array<{ id: string; image_url: unknown }>) {
      const url = safePhotoUrl(r.image_url)
      if (url) out.set(r.id, url)
    }
  }
  return out
}
