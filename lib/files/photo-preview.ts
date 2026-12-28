/**
 * Small photo previews (2026-12-28): lists and grids load a ~480 px JPEG; the full picture loads on tap. No column: the
 * preview's place in the private `project-files` bucket is worked out from the photo's own `storage_path` by THIS helper
 * (browser-safe, pure; the server is the only one that calls it, a client never sends a preview path).
 *
 *   <org>/jobs/<job>/photos/<id>_a.jpg     ->  <org>/jobs/<job>/photo-previews/<id>_a.jpg.jpg
 *   <org>/visits/<visit>/photos/<id>_a.jpg ->  <org>/visits/<visit>/photo-previews/<id>_a.jpg.jpg
 *
 * A SIBLING folder on purpose, never a suffix beside the photo: finalize finds a photo by its `<id>_` prefix, and the crew
 * upload limits count the files in `photos/`. A preview there would be taken for a photo.
 */

/** Long edge of a preview in px, and the most the server keeps (the browser aims under PREVIEW_TARGET_BYTES). */
export const PREVIEW_EDGE = 480
export const PREVIEW_TARGET_BYTES = 60_000
export const PREVIEW_MAX_BYTES = 200_000

const PHOTO_PATH = /^([^/]+\/(?:jobs|visits)\/[^/]+)\/photos\/([^/]+)$/

const PREVIEW_FOLDER = 'photo-previews'

/** The previews folder beside a `.../photos` folder. */
export const photoPreviewFolder = (photoFolder: string) => photoFolder.replace(/photos$/, PREVIEW_FOLDER)

/** The preview's path for a stored photo, or null when the path is not a job / visit photo's (then there is no preview). */
export function photoPreviewPath(storagePath: string | null | undefined): string | null {
  if (typeof storagePath !== 'string' || storagePath.split('/').some((part) => part === '..' || part === '.')) return null
  const m = PHOTO_PATH.exec(storagePath)
  return m ? `${m[1]}/${PREVIEW_FOLDER}/${m[2]}.jpg` : null
}
