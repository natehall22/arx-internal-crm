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
 * PRIVATE kind (`target.private`: Sisu people and prizes, 2026-12-31): same order, but the bucket `sisu-photos` has no storage policy (server only),
 * the row holds the object's PATH (never a URL), and people get an app address (`photoHref`) whose route checks sign-in and company
 * (`readPrivatePhoto`). A path counts only under this company's and this row's own name, so a path written onto a row by hand never opens or
 * deletes anybody else's file. The server ALWAYS draws the picture again (`cleanPicture`): small, upright, JPEG, no metadata (no GPS).
 * A prize photo saved before this (public `image_url`) still shows, and goes away with its public file at the next change.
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
  table: 'pricebook_items' | 'service_plan_templates' | 'sisu_store_items' | 'users'
  /** Added before the row id in the object name, so two kinds of row can never share an object. */
  filePrefix: string
  notFound: string
  /** The table has an `updated_at` the caller may need back (templates: it is the editor's save version). */
  returnsUpdatedAt: boolean
  private?: PrivatePhoto
}
type PrivatePhoto = {
  /** Holds the object path in PRIVATE_PHOTO_BUCKET. */
  column: 'sisu_photo_path' | 'photo_path'
  /** Longest side in px; `square` = cut to a square. */
  edge: number
  square: boolean
  /** The table also has the older public `image_url`. */
  oldPublicUrl: boolean
  href: (id: string) => string
}
export const PRICEBOOK_ITEM_PHOTO: PhotoTarget = { table: 'pricebook_items', filePrefix: '', notFound: 'Price item not found', returnsUpdatedAt: false }
export const PLAN_TEMPLATE_PHOTO: PhotoTarget = { table: 'service_plan_templates', filePrefix: 'plan-', notFound: 'Plan not found', returnsUpdatedAt: true }

export const PRIVATE_PHOTO_BUCKET = 'sisu-photos'
export const STORE_ITEM_PHOTO: PhotoTarget & { private: PrivatePhoto } = {
  table: 'sisu_store_items', filePrefix: 'prizes/', notFound: 'Prize not found', returnsUpdatedAt: false,
  private: { column: 'photo_path', edge: 960, square: false, oldPublicUrl: true, href: (id) => `/api/sisu/store/items/${id}/image` },
}
export const PERSON_PHOTO: PhotoTarget & { private: PrivatePhoto } = {
  table: 'users', filePrefix: 'people/', notFound: 'Person not found', returnsUpdatedAt: false,
  private: { column: 'sisu_photo_path', edge: 512, square: true, oldPublicUrl: false, href: (id) => `/api/sisu/people/${id}/photo` },
}
/** The old public name of a prize photo (`prize-<id>-<stamp>`), only to delete the file. */
const OLD_PRIZE_PHOTO: PhotoTarget = { ...STORE_ITEM_PHOTO, filePrefix: 'prize-', private: undefined }

export type PhotoOptions = { /** The save version (`updated_at`) the caller holds; a row that has moved on since answers 409. Templates only. */ expectedUpdatedAt?: string | null }
export type PhotoResult = { ok: true; image_url: string | null; updated_at?: string; /** Private photos: there was nothing to remove. */ nothing?: true } | { ok: false; status: number; error: string }

/** A template photo change always names the save version the caller holds, so no caller can move an editor's version without having seen it. */
const NEEDS_VERSION: PhotoResult = { ok: false, status: 400, error: 'This page is out of date. Reload the page and try again.' }
const CHANGED = 'Someone just changed this — refresh and try again'

/** `photo` = what the row's own photo column holds (a public URL, or a private object path). `image_url` = also there for a private prize (its older photo). */
type Found = { id: string; photo: string | null; image_url: string | null; updated_at?: string }
const columnOf = (target: PhotoTarget) => target.private?.column ?? 'image_url'
const missingPhotoColumn = (error: { code?: string; message?: string } | null, target: PhotoTarget) => isMissingColumn(error, columnOf(target)) || isMissingColumn(error, 'image_url')

async function findRow(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string): Promise<{ row: Found; error: null } | { row: null; error: PhotoResult }> {
  const cols = ['id', columnOf(target), ...(target.private?.oldPublicUrl ? ['image_url'] : []), ...(target.returnsUpdatedAt ? ['updated_at'] : [])].join(', ')
  const { data, error } = await orgDb(admin, orgId).from(target.table).select(cols).eq('id', id).maybeSingle()
  if (error) {
    if (missingPhotoColumn(error, target)) return { row: null, error: { ok: false, status: 503, error: PHOTOS_NOT_READY } }
    // Only a bad id (not a uuid) is "not found"; any other database error is ours, never a 404.
    if (error.code === '22P02') return { row: null, error: { ok: false, status: 404, error: target.notFound } }
    console.error(`[photos] ${target.table} read failed`, error.message)
    return { row: null, error: { ok: false, status: 500, error: 'Could not read it — try again' } }
  }
  if (!data) return { row: null, error: { ok: false, status: 404, error: target.notFound } }
  const row = data as Record<string, string | null | undefined>
  return { row: { id: String(row.id), photo: row[columnOf(target)] ?? null, image_url: row.image_url ?? null, updated_at: row.updated_at ?? undefined }, error: null }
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
  const column = columnOf(target)
  const old = target.private?.oldPublicUrl === true && row.image_url !== null
  let q = orgDb(admin, orgId).from(target.table).update({ [column]: next, ...(old ? { image_url: null } : {}) }).eq('id', row.id)
  q = row.photo === null ? q.is(column, null) : q.eq(column, row.photo)
  if (old) q = q.eq('image_url', row.image_url)
  if (target.returnsUpdatedAt && opts.expectedUpdatedAt) q = q.eq('updated_at', opts.expectedUpdatedAt)
  const { data, error } = await q.select(target.returnsUpdatedAt ? 'id, updated_at' : 'id')
  if (error) {
    const missing = missingPhotoColumn(error, target)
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
  if (target.private) return savePrivate(admin, orgId, { ...target, private: target.private }, row, file)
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

async function savePrivate(admin: SupabaseClient, orgId: string, target: PhotoTarget & { private: PrivatePhoto }, row: Found, file: File): Promise<PhotoResult> {
  if (file.size > PHOTO_MAX_BYTES) return { ok: false, status: 400, error: 'File must be under 5 MB' }
  const clean = await cleanPicture(Buffer.from(await file.arrayBuffer()), target.private)
  if ('error' in clean) return { ok: false, status: 400, error: clean.error }
  const path = `${orgId}/${target.filePrefix}${row.id}-${Date.now()}${Math.random().toString(36).slice(2, 8)}.jpg`
  const bucket = admin.storage.from(PRIVATE_PHOTO_BUCKET)
  const { error: uploadError } = await bucket.upload(path, clean.jpeg, { contentType: 'image/jpeg', upsert: false })
  if (uploadError) {
    console.error('[photos] private upload failed', uploadError.message)
    return { ok: false, status: 500, error: 'Could not save the photo — try again' }
  }
  const sw = await switchPhoto(admin, orgId, target, row, path, {})
  if (!sw.changed) {
    // A write that answered with an error may still have landed (the answer was lost): only a row that is read and does not name our file lets it go.
    const now = sw.error ? await findRow(admin, orgId, target, row.id) : null
    if (now?.row?.photo !== path) {
      if (!now || now.row) await deleteFile(admin, PRIVATE_PHOTO_BUCKET, path)
      else console.error(`[photos] file kept, the row could not be read to see if it names it: ${PRIVATE_PHOTO_BUCKET}/${path}`)
      return sw.error ?? { ok: false, status: 409, error: CHANGED }
    }
  }
  await deleteOldFiles(admin, orgId, target, row)
  return { ok: true, image_url: photoHref(target, orgId, row.id, path) }
}

/** The files a row named before a change: its private one and, for a prize, its older public one. */
async function deleteOldFiles(admin: SupabaseClient, orgId: string, target: PhotoTarget, row: Found) {
  const path = ownPrivatePath(orgId, target, row.id, row.photo)
  if (path) await deleteFile(admin, PRIVATE_PHOTO_BUCKET, path)
  const old = target.private?.oldPublicUrl ? ownObjectPath(orgId, OLD_PRIZE_PHOTO, row.id, row.image_url) : null
  if (old) await deleteFile(admin, PHOTO_BUCKET, old)
}

/** The row already lets go of the file, so a failed delete never fails the change; it is logged with its path to clean up. */
async function deleteFile(admin: SupabaseClient, bucket: string, path: string) {
  const { error } = await admin.storage.from(bucket).remove([path])
  if (error) console.error(`[photos] file not deleted: ${bucket}/${path}`, error.message)
}

/** JPEG is shrunk while it is read, so a 48 MP iPhone picture fits; the others are unpacked whole. */
const MAX_PIXELS_JPEG = 50_000_000
const MAX_PIXELS_OTHER = 25_000_000
const RASTER = new Set(['jpeg', 'png', 'webp', 'gif'])
const HEIC_BRANDS = /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|heif)$/
const NOT_A_PICTURE = 'That file is not a picture we can use. Pick a JPEG, PNG, WebP or GIF.'
const TOO_LARGE = 'That picture is too large. Pick a smaller one.'
export const HEIC_NOT_READ = 'This iPhone photo is in the HEIC format, which can’t be saved here. Send it as a JPEG.'

/**
 * Any upload → a new small upright JPEG with no metadata. Judged by the file's own first bytes, never by the type it claims; a picture
 * with too many pixels is refused from its header, before it is unpacked. One picture at a time per server instance: a few big ones
 * together would use up its memory.
 */
export function cleanPicture(bytes: Buffer, to: { edge: number; square: boolean }): Promise<{ jpeg: Buffer } | { error: string }> {
  const mine = lastPicture.then(() => drawPicture(bytes, to))
  lastPicture = mine.catch(() => undefined)
  return mine
}
let lastPicture: Promise<unknown> = Promise.resolve()

async function drawPicture(bytes: Buffer, to: { edge: number; square: boolean }): Promise<{ jpeg: Buffer } | { error: string }> {
  const brand = bytes.toString('latin1', 4, 8) === 'ftyp' ? bytes.toString('latin1', 8, 12) : null
  if (brand) return { error: HEIC_BRANDS.test(brand) ? HEIC_NOT_READ : NOT_A_PICTURE }
  const head = bytes.toString('latin1', 0, 12)
  const known = head.startsWith('\xff\xd8\xff') || head.startsWith('\x89PNG\r\n\x1a\n') || head.startsWith('GIF8') || (head.startsWith('RIFF') && head.endsWith('WEBP'))
  if (!known) return { error: NOT_A_PICTURE }
  try {
    const { default: sharp } = await import('sharp')
    // The header alone, with no limit, so a picture that is too big is told apart from a broken one.
    const meta = await sharp(bytes, { limitInputPixels: false }).metadata()
    if (!RASTER.has(meta.format ?? '')) return { error: NOT_A_PICTURE }
    const most = meta.format === 'jpeg' ? MAX_PIXELS_JPEG : MAX_PIXELS_OTHER
    if ((meta.width ?? 0) * (meta.height ?? 0) > most) return { error: TOO_LARGE }
    // `rotate()` turns it upright by its own orientation tag; sharp writes no metadata unless asked to.
    const jpeg = await sharp(bytes, { limitInputPixels: most, failOn: 'error' })
      .rotate()
      .resize({ width: to.edge, height: to.edge, fit: to.square ? 'cover' : 'inside', withoutEnlargement: !to.square })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer()
    return { jpeg }
  } catch (e) {
    return { error: /pixel limit/i.test(e instanceof Error ? e.message : '') ? TOO_LARGE : NOT_A_PICTURE }
  }
}

/** The stored path, only when it is this company's and this row's own (`<org>/<people|prizes>/<id>-<stamp>.jpg`); else null. */
export function ownPrivatePath(orgId: string, target: PhotoTarget, id: string, stored: string | null | undefined): string | null {
  const own = `${orgId}/${target.filePrefix}${id}-`
  return target.private && stored?.startsWith(own) && /^[a-z0-9]+\.jpg$/.test(stored.slice(own.length)) ? stored : null
}

const versionOf = (path: string) => path.slice(path.lastIndexOf('-') + 1, -4)

/** The app address of a private photo (relative; needs sign-in), or null. `v` changes with every new photo, so no old picture is shown from a cache. */
export function photoHref(target: PhotoTarget, orgId: string, id: string, stored: string | null | undefined): string | null {
  const path = ownPrivatePath(orgId, target, id, stored)
  return path && target.private ? `${target.private.href(id)}?v=${versionOf(path)}` : null
}

/** The picture itself, for a row of THIS company. */
export async function readPrivatePhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string): Promise<{ ok: true; body: ArrayBuffer; /** The photo's own `v`. */ version: string } | { ok: false; status: number; error: string }> {
  const none = { ok: false as const, status: 404, error: 'No photo' }
  const found = await findRow(admin, orgId, target, id)
  if (!found.row) return found.error.ok || found.error.status === 503 ? none : found.error
  const path = ownPrivatePath(orgId, target, id, found.row.photo)
  if (!path) return none
  const { data, error } = await admin.storage.from(PRIVATE_PHOTO_BUCKET).download(path)
  if (error || !data) {
    const gone = /not.?found/i.test(error?.message ?? '')
    if (!gone) console.error('[photos] private read failed', error?.message)
    return gone ? none : { ok: false, status: 500, error: 'Could not load the photo — try again' }
  }
  return { ok: true, body: await data.arrayBuffer(), version: versionOf(path) }
}

/** One person's photo for a screen that can change it. null = not set up yet, or not readable (the screen then shows no photo control). */
export async function loadPersonPhoto(admin: SupabaseClient, orgId: string, id: string): Promise<{ url: string | null } | null> {
  const found = await findRow(admin, orgId, PERSON_PHOTO, id)
  return found.row ? { url: photoHref(PERSON_PHOTO, orgId, id, found.row.photo) } : null
}

/** Take the photo off a row: the row is updated first, then the stored object is deleted. */
export async function removePhoto(admin: SupabaseClient, orgId: string, target: PhotoTarget, id: string, opts: PhotoOptions = {}): Promise<PhotoResult> {
  const found = await findRow(admin, orgId, target, id)
  if (!found.row) return found.error
  const row = found.row
  if (target.returnsUpdatedAt && !opts.expectedUpdatedAt) return NEEDS_VERSION
  if (target.returnsUpdatedAt && row.updated_at !== opts.expectedUpdatedAt) return { ok: false, status: 409, error: CHANGED }
  if (target.private && row.photo === null && row.image_url === null) return { ok: true, image_url: null, nothing: true }
  if (row.photo === null && row.image_url === null) return { ok: true, image_url: null, ...(row.updated_at ? { updated_at: row.updated_at } : {}) }
  const sw = await switchPhoto(admin, orgId, target, row, null, opts)
  if (!sw.changed) return sw.error ?? { ok: false, status: 409, error: CHANGED }
  if (target.private) {
    await deleteOldFiles(admin, orgId, target, row)
    return { ok: true, image_url: null }
  }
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
export const loadPhotoUrls = (admin: SupabaseClient, orgId: string, table: 'pricebook_items' | 'service_plan_templates', ids: Array<string | null | undefined>): Promise<Map<string, string>> =>
  readPhotos(admin, orgId, table, 'image_url', ids, (_id, v) => safePhotoUrl(v))

/** Sisu photos of these people (this company's only), id -> app address. Same rule: nothing to show is never an error. */
export const loadPersonPhotos = (admin: SupabaseClient, orgId: string, ids: Array<string | null | undefined>): Promise<Map<string, string>> =>
  readPhotos(admin, orgId, 'users', PERSON_PHOTO.private.column, ids, (id, v) => photoHref(PERSON_PHOTO, orgId, id, typeof v === 'string' ? v : null))

async function readPhotos(admin: SupabaseClient, orgId: string, table: PhotoTarget['table'], column: string, ids: Array<string | null | undefined>, toUrl: (id: string, stored: unknown) => string | null): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const unique = Array.from(new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0)))
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from(table).select(`id, ${column}`).in('id', unique.slice(i, i + ID_CHUNK))
    if (error) {
      if (!isMissingColumn(error, column)) console.error(`[photos] ${table} read failed`, error.message)
      return out
    }
    for (const r of (data ?? []) as Array<{ id: string } & Record<string, unknown>>) {
      const url = toUrl(r.id, r[column])
      if (url) out.set(r.id, url)
    }
  }
  return out
}
