/**
 * Job photos survive a bad signal. A photo is saved on the phone FIRST (IndexedDB) and then uploaded
 * (register -> storage -> finalize, the same three steps as before); if the network is down the photo waits and is retried when
 * the phone is back online or the page is opened again. Finalize is idempotent, so a retry after a dropped response is safe.
 * The store and the three network steps are injected so the logic is tested without a browser.
 */
export type QueuedPhoto = {
  id: string
  jobId: string
  tag: string | null
  workOrderId: string | null
  filename: string
  mime: string | null
  size: number
  createdAt: number
  attempts: number
  lastError: string | null
  /**
   * The crew day page's photos (lib/crew-photo-queue.ts, their own store): the photo API this one goes to (a visit's
   * `/api/crew/day/<token>/visits/<id>/photos` or a lot trade's `/api/crew/<token>/photos`); `jobId` then holds the stop id.
   */
  base?: string | null
  /** The signed-in person who took it (job photos, and crew photos on a My day page): it uploads only while that person is signed in here. */
  owner?: string | null
  /**
   * Claim evidence (a photo for an insurance job): BOTH files go up. `blob` becomes the shrunk display copy (what screens, the
   * portal and the claim package use); `original` is the untouched file, uploaded to its own slot as evidence. Stored with the photo
   * so a retry after a reload keeps it.
   */
  keepOriginal?: boolean
  /** The untouched original, held once `prepare` made the display copy. Absent on a keepOriginal photo = the stored file IS the original. */
  original?: Blob | null
  originalMime?: string | null
  /** The original's own file name (the display copy may be renamed .jpg while the original stays .heic). */
  originalFilename?: string | null
  /** The original reached its slot (so a retry of the display copy does not send it again). */
  originalUploaded?: boolean
  /** Result of `register`, kept so a retry resumes the same photo instead of making a second one. */
  reg?: { photoId: string; storagePath: string; bucket: string; signedUploadToken: string; original?: { storagePath: string; signedUploadToken: string } | null; preview?: { storagePath: string; signedUploadToken: string } | null } | null
  blob: Blob
}

export interface PhotoQueueStore {
  put(item: QueuedPhoto): Promise<void>
  list(jobId?: string): Promise<QueuedPhoto[]>
  remove(id: string): Promise<void>
  update(id: string, patch: Partial<Pick<QueuedPhoto, 'attempts' | 'lastError' | 'reg' | 'blob' | 'mime' | 'size' | 'filename' | 'original' | 'originalMime' | 'originalFilename' | 'originalUploaded'>>): Promise<void>
}

export type UploadSteps = {
  register(jobId: string, filename: string, opts?: { withOriginal?: boolean; originalFilename?: string | null }): Promise<{ photoId: string; storagePath: string; bucket: string; signedUploadToken: string; original?: { storagePath: string; signedUploadToken: string } | null; preview?: { storagePath: string; signedUploadToken: string } | null }>
  upload(reg: { storagePath: string; bucket: string; signedUploadToken: string }, blob: Blob, mime: string | null): Promise<void>
  /** Claim evidence: the original file into its own slot (same bucket). */
  uploadOriginal?(reg: { bucket: string; original?: { storagePath: string; signedUploadToken: string } | null }, blob: Blob, mime: string | null): Promise<void>
  /** The small list picture, only after the photo is recorded (best effort; lib/photo-preview-upload.ts). False = timed out. */
  uploadPreview?(reg: { bucket: string; preview?: { storagePath: string; signedUploadToken: string } | null }, photo: Blob): Promise<boolean | void>
  finalize(jobId: string, body: { photoId: string; photo_tag: string | null; mime_type: string | null; file_size: number; work_order_id: string | null; original?: boolean; original_is_display?: boolean }): Promise<unknown>
}

/** After this many failed tries a photo stops retrying on its own and shows as failed (the person can retry or remove it). */
export const MAX_ATTEMPTS = 6

/** True for "no network" style failures: keep the photo and try again later without counting an attempt. */
export function isOfflineError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const msg = error instanceof Error ? error.message : String(error)
  // Only the browser's own "could not reach the server" messages. A server message that merely mentions "network" is a real failure.
  return error instanceof TypeError && /failed to fetch|networkerror|load failed|network request failed|offline/i.test(msg)
}

export async function enqueuePhotos(
  store: PhotoQueueStore,
  items: Array<{ jobId: string; file: Blob & { name?: string }; tag: string | null; workOrderId: string | null; filename: string; keepOriginal?: boolean; base?: string | null; owner?: string | null }>,
  now = Date.now()
): Promise<QueuedPhoto[]> {
  const out: QueuedPhoto[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const q: QueuedPhoto = {
      id: `${now}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      jobId: it.jobId, tag: it.tag, workOrderId: it.workOrderId, filename: it.filename,
      mime: it.file.type || null, size: it.file.size, createdAt: now + i, attempts: 0, lastError: null, blob: it.file,
    }
    if (it.keepOriginal) q.keepOriginal = true
    if (it.base) q.base = it.base
    if (it.owner) q.owner = it.owner
    await store.put(q)
    out.push(q)
  }
  return out
}

export type FlushResult = { uploaded: number; failed: number; remaining: number; offline: boolean }

export async function flushPhotoQueue(
  store: PhotoQueueStore,
  baseSteps: UploadSteps,
  opts: {
    jobId?: string
    onUploaded?: (item: QueuedPhoto, photo: unknown) => void
    /**
     * Runs once per photo, one at a time, right before its upload slot is requested (never at save time: the original is
     * already safe on the phone). A returned replacement is stored in the queue so a retry uploads the same bytes.
     */
    prepare?: (item: QueuedPhoto) => Promise<Pick<QueuedPhoto, 'blob' | 'mime' | 'size' | 'filename'> & Partial<Pick<QueuedPhoto, 'original' | 'originalMime' | 'originalFilename'>> | null>
    /** Per-photo network steps (crew photos go to different photo APIs); `steps` is used when absent. */
    stepsFor?: (item: QueuedPhoto) => UploadSteps
    /** Leave this photo where it is for now (a My day photo whose person is not signed in here). */
    skip?: (item: QueuedPhoto) => boolean
  } = {}
): Promise<FlushResult> {
  const items = (await store.list(opts.jobId)).sort((a, b) => a.createdAt - b.createdAt)
  let uploaded = 0
  let failed = 0
  let offline = false
  let previewsSlow = false // one timed-out preview = weak signal: the photos matter, send no more previews this run
  for (const queued of items) {
    let item = queued
    if (opts.skip?.(item)) continue
    if (item.attempts >= MAX_ATTEMPTS) { failed++; continue }
    const steps = opts.stepsFor ? opts.stepsFor(item) : baseSteps
    try {
      if (!item.reg && opts.prepare) {
        const smaller = await opts.prepare(item).catch(() => null) // a shrink problem never blocks the upload
        if (smaller) {
          // Saving the smaller copy is an improvement only: if storage refuses it, upload the smaller copy unsaved.
          await store.update(item.id, smaller).catch(() => undefined)
          item = { ...item, ...smaller }
        }
      }
      // Claim evidence goes up as two files unless the stored file already IS the original (nothing was shrunk).
      const separateOriginal = !!item.keepOriginal && !!item.original && !!steps.uploadOriginal
      const reg = item.reg ?? (await steps.register(item.jobId, item.filename, item.keepOriginal ? { withOriginal: separateOriginal, originalFilename: item.originalFilename ?? null } : undefined))
      if (!item.reg) await store.update(item.id, { reg })
      if (separateOriginal && !reg.original) throw new Error('The server did not open a slot for the original file') // never call the shrunk copy the original
      try {
        if (separateOriginal && reg.original && !item.originalUploaded) {
          await steps.uploadOriginal!(reg, item.original as Blob, item.originalMime ?? null)
          await store.update(item.id, { originalUploaded: true })
          item = { ...item, originalUploaded: true }
        }
        await steps.upload(reg, item.blob, item.mime)
      } catch (error) {
        if (!isOfflineError(error)) { await store.update(item.id, { reg: null, originalUploaded: false }); item = { ...item, originalUploaded: false } } // the upload slots may be spent: start fresh ones next time
        throw error
      }
      const photo = await steps.finalize(item.jobId, { photoId: reg.photoId, photo_tag: item.tag, mime_type: item.mime, file_size: item.size, work_order_id: item.workOrderId, ...(item.keepOriginal ? { original: true, original_is_display: !separateOriginal } : {}) })
      await store.remove(item.id)
      uploaded++
      opts.onUploaded?.(item, photo)
      // Last, with the photo already recorded and off the queue: a page killed here only loses the preview.
      if (!previewsSlow) previewsSlow = (await steps.uploadPreview?.(reg, item.blob)?.catch(() => undefined)) === false
    } catch (error) {
      if (isOfflineError(error)) { offline = true; break } // keep everything, stop; try again when back online
      failed++
      await store.update(item.id, { attempts: item.attempts + 1, lastError: error instanceof Error ? error.message : 'Upload failed' })
    }
  }
  const remaining = (await store.list(opts.jobId)).length
  return { uploaded, failed, remaining, offline }
}

export function memoryPhotoStore(): PhotoQueueStore {
  const rows = new Map<string, QueuedPhoto>()
  return {
    async put(item) { rows.set(item.id, item) },
    async list(jobId) { return Array.from(rows.values()).filter((r) => !jobId || r.jobId === jobId) },
    async remove(id) { rows.delete(id) },
    async update(id, patch) { const r = rows.get(id); if (r) rows.set(id, { ...r, ...patch }) },
  }
}

const DB = 'arx-job-photos'
const STORE = 'queue'

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function tx<T>(name: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb(name).then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode)
        const r = run(t.objectStore(STORE))
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
        t.oncomplete = () => db.close()
      })
  )
}

/**
 * The real store, in the browser. `name`: the job photo database by default; the crew day page keeps its own
 * (lib/crew-photo-queue.ts) so a job page or the domain hand-off, which flush everything in theirs with job steps, never
 * touch a crew photo.
 */
export function indexedDbPhotoStore(name: string = DB): PhotoQueueStore {
  return {
    put: async (item) => { await tx(name, 'readwrite', (s) => s.put(item)) },
    list: async (jobId) => ((await tx(name, 'readonly', (s) => s.getAll())) as QueuedPhoto[]).filter((r) => !jobId || r.jobId === jobId),
    remove: async (id) => { await tx(name, 'readwrite', (s) => s.delete(id)) },
    update: async (id, patch) => {
      const cur = (await tx(name, 'readonly', (s) => s.get(id))) as QueuedPhoto | undefined
      if (cur) await tx(name, 'readwrite', (s) => s.put({ ...cur, ...patch }))
    },
  }
}
