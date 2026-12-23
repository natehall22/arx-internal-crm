/**
 * ONE photo store for "an item with one optional picture" (server only): a price-book item and a plan template / package.
 * The routes (`/api/admin/pricing/items/[id]/image`, `/api/admin/service-plan-templates/[id]/image`) only decide WHO may
 * (their own role check) and call `savePhoto` / `removePhoto`; the browser side is `components/ui/photo-field.tsx`.
 *
 * Storage: the public `pricebook-item-images` bucket (migration 202609040001), written with the service client (the route is
 * the gate). EVERY upload gets its own object name `<org id>/<file prefix><row id>-<time><random>.<ext>` (so a replaced picture is
 * a new URL: no stale 7-day cache, and a failed or lost write can never damage the picture the row still points at).
 * Order matters: upload the new object, switch the row with a CONDITIONAL update (still the old photo, and the editor's save version
 * when given; else 409 and our own new object is deleted), and only then delete the old object (only if it lives under this row's
 * own `<org>/<prefix><id>` name). Remove = update the row first, then delete the file. Rows saved before this keep working:
 * their old `<org>/<prefix><id>.<ext>` URL is still a valid stored value.
 * The bucket is PUBLIC, and its SELECT policy has no role list, so the bucket can also be LISTED by anyone with the project's
 * public key (pre-launch item, docs/rules/service-plans-and-visits.md). Customer pages (`/q`, the portal) only hand out the URLs of
 * rows on that customer's own quote / plans (`loadPhotoUrls` with ids taken from the customer's own records).
 *
 * Reads for display never throw: a photo is decoration, so a read that fails shows no photo (never breaks the quote or the portal).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export const PHOTO_BUCKET = 'pricebook-item-images'
export const PHOTO_ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const ID_CHUNK = 200

import { PHOTOS_NOT_READY } from '@/lib/photos-copy'
export { PHOTOS_NOT_READY }

export type PhotoTarget = {
  table: 'pricebook_items' | 'service_plan_templates' | 'sisu_store_items'
  /** Added before the row id in the object name, so two kinds of row can never share an object. */
  filePrefix: string
  notFound: string
  /** The table has an `updated_at` the caller may need back (templates: it is the editor's save version). */
  returnsUpdatedAt: boolean
}
export const PRICEBOOK_ITEM_PHOTO: PhotoTarget = { table: 'pricebook_items', filePrefix: '', notFound: 'Price item not found', returnsUpdatedAt: false }
export const PLAN_TEMPLATE_PHOTO: PhotoTarget = { table: 'service_plan_templates', filePrefix: 'plan-', notFound: 'Plan not found', returnsUpdatedAt: true }

export const STORE_ITEM_PHOTO: PhotoTarget = { table: 'sisu_store_items', filePrefix: 'prize-', notFound: 'Prize not found', returnsUpdatedAt: false }

export type PhotoOptions = { /** The save version (`updated_at`) the caller holds; a row that has moved on since answers 409. Templates only. */ expectedUpdatedAt?: string | null }
export type PhotoResult = { ok: true; image_url: string | null; updated_at?: string } | { ok: false; status: number; error: string }

/** A template photo change always names the save version the caller holds, so no caller can move an editor's version without having seen it. */
const NEEDS_VERSION: PhotoResult = { ok: false, status: 400, error: 'This page is out of date. Reload the page and try again.' }
const CHANGED = 'Someone just changed this — refresh and try again'

type Found = { id: string; image_url: string | null; updated_at?: string }

async function findRow(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string): Promise<{ row: Found; error: null } | { row: null; error: PhotoResult }> {
  const { data, error } = await orgDb(admin, orgId).from(target.table).select(target.returnsUpdatedAt ? 'id, image_url, updated_at' : 'id, image_url').eq('id', id).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'image_url')) return { row: null, error: { ok: false, status: 503, error: PHOTOS_NOT_READY } }
    // Only a bad id (not a uuid) is "not found"; any other database error is ours, never a 404.
    if (error.code === '22P02') return { row: null, error: { ok: false, status: 404, error: target.notFound } }
    console.error(`[photos] ${target.table} read failed`, error.message)
    return { row: null, error: { ok: false, status: 500, error: 'Could not read it — try again' } }
  }
  if (!data) return { row: null, error: { ok: false, status: 404, error: target.notFound } }
  return { row: data as Found, error: null }
}

/** The object path inside the bucket of a stored URL, only when it is under THIS row's own name (`<org>/<prefix><id>`); else null (never delete anything else). */
export function ownObjectPath(orgId: string, target: PhotoTarget, id: string, stored: string | null | undefined): string | null {
  if (!stored) return null
  const m = /\/storage\/v1\/object\/public\/pricebook-item-images\/([^?#]+)/.exec(stored)
  if (!m) return null
  let path: string
  try {
    path = decodeURIComponent(m[1])
  } catch {
    return null
  }
  const own = `${orgId}/${target.filePrefix}${id}`
  if (!path.startsWith(own) || path.includes('..')) return null
  // `<own>.<ext>` (old name) or `<own>-<stamp>.<ext>` (new name): nothing else, so a prefix that merely starts the same never matches.
  return /^[.-]/.test(path.slice(own.length)) ? path : null
}

/** Update a row only while it still holds the photo we read (and the save version the caller holds). Returns the new `updated_at`, or null when nothing changed. */
async function switchPhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, row: Found, next: string | null, opts: PhotoOptions): Promise<{ changed: boolean; updated_at?: string; error?: PhotoResult }> {
  let q = orgDb(admin, orgId).from(target.table).update({ image_url: next }).eq('id', row.id)
  q = row.image_url === null ? q.is('image_url', null) : q.eq('image_url', row.image_url)
  if (target.returnsUpdatedAt && opts.expectedUpdatedAt) q = q.eq('updated_at', opts.expectedUpdatedAt)
  const { data, error } = await q.select(target.returnsUpdatedAt ? 'id, updated_at' : 'id')
  if (error) {
    const missing = isMissingColumn(error, 'image_url')
    return { changed: false, error: { ok: false, status: missing ? 503 : 500, error: missing ? PHOTOS_NOT_READY : 'Could not save the photo — try again' } }
  }
  const got = ((data ?? []) as Array<{ updated_at?: string }>)[0]
  return got ? { changed: true, updated_at: got.updated_at } : { changed: false }
}

/** Put (or replace) the one photo of a row. The row is looked up in THIS company first; the object name comes from the found row, never the URL. */
export async function savePhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string, file: unknown, opts: PhotoOptions = {}): Promise<PhotoResult> {
  const found = await findRow(admin, orgId, target, id)
  if (!found.row) return found.error
  const row = found.row
  if (!(file instanceof File)) return { ok: false, status: 400, error: 'file field required' }
  if (!PHOTO_ALLOWED_TYPES.has(file.type)) return { ok: false, status: 400, error: 'Only JPEG, PNG, WebP, and GIF are allowed' }
  if (file.size > PHOTO_MAX_BYTES) return { ok: false, status: 400, error: 'File must be under 5 MB' }
  const mimeSubtype = file.type.split('/')[1]
  if (!mimeSubtype) return { ok: false, status: 400, error: 'Invalid MIME type' }
  if (target.returnsUpdatedAt && !opts.expectedUpdatedAt) return NEEDS_VERSION
  if (target.returnsUpdatedAt && row.updated_at !== opts.expectedUpdatedAt) return { ok: false, status: 409, error: CHANGED }
  const ext = mimeSubtype.replace('jpeg', 'jpg')
  const path = `${orgId}/${target.filePrefix}${row.id}-${Date.now()}${Math.random().toString(36).slice(2, 6)}.${ext}`
  const buffer = Buffer.from(await file.arrayBuffer())

  const { error: uploadError } = await admin.storage.from(PHOTO_BUCKET).upload(path, buffer, { contentType: file.type, upsert: false, cacheControl: '31536000' })
  if (uploadError) return { ok: false, status: 500, error: uploadError.message }
  const {
    data: { publicUrl },
  } = admin.storage.from(PHOTO_BUCKET).getPublicUrl(path)
  const sw = await switchPhoto(admin, orgId, target, row, publicUrl, opts)
  if (!sw.changed) {
    // Lost the race (someone changed the photo or the template since we read it) or the write failed: our own new object goes, theirs stays.
    await admin.storage.from(PHOTO_BUCKET).remove([path])
    return sw.error ?? { ok: false, status: 409, error: CHANGED }
  }
  // Only now, with the row pointing at the new object, is the old one removed.
  const old = ownObjectPath(orgId, target, row.id, row.image_url)
  if (old && old !== path) await admin.storage.from(PHOTO_BUCKET).remove([old])
  return { ok: true, image_url: publicUrl, ...(sw.updated_at ? { updated_at: sw.updated_at } : {}) }
}

/** Take the photo off a row: the row is updated first, then the stored object is deleted. */
export async function removePhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string, opts: PhotoOptions = {}): Promise<PhotoResult> {
  const found = await findRow(admin, orgId, target, id)
  if (!found.row) return found.error
  const row = found.row
  if (target.returnsUpdatedAt && !opts.expectedUpdatedAt) return NEEDS_VERSION
  if (target.returnsUpdatedAt && row.updated_at !== opts.expectedUpdatedAt) return { ok: false, status: 409, error: CHANGED }
  if (row.image_url === null) return { ok: true, image_url: null, ...(row.updated_at ? { updated_at: row.updated_at } : {}) }
  const sw = await switchPhoto(admin, orgId, target, row, null, opts)
  if (!sw.changed) return sw.error ?? { ok: false, status: 409, error: CHANGED }
  const old = ownObjectPath(orgId, target, row.id, row.image_url)
  if (old) await admin.storage.from(PHOTO_BUCKET).remove([old])
  return { ok: true, image_url: null, ...(sw.updated_at ? { updated_at: sw.updated_at } : {}) }
}

/** Is the photo column on plan templates there yet (migration 202612050030)? Only for hiding the control; false only on a definite "no such column". */
export async function planPhotosReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('service_plan_templates').select('image_url').limit(1)
  return !isMissingColumn(error, 'image_url')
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
