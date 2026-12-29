'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { multipartFilenameForUpload } from '@/lib/files/storage'
import { uploadPhotoPreview } from '@/lib/photo-preview-upload'
import { shrinkFileForUpload } from '@/lib/photo-shrink'
import { enqueuePhotos, flushPhotoQueue, MAX_ATTEMPTS, indexedDbPhotoStore, memoryPhotoStore, type QueuedPhoto, type UploadSteps } from '@/lib/job-photo-queue'
import { pageViewerId } from '@/lib/canvass-device'
import { uploadToSignedUrl } from '@/lib/supabase/client'

/**
 * Shrinks one queued photo at upload time (the original was saved first). Null = nothing to change.
 * Claim evidence (`keepOriginal`, an insurance job's photo): the shrunk JPEG becomes the DISPLAY copy (every screen, thumbnail, the
 * portal and the claim package use it) and the untouched original rides along as `original` for its own evidence slot. A photo that
 * needs no shrinking returns null: the stored file is then both display copy and original.
 */
export async function shrinkQueuedPhoto(item: { blob: Blob; filename: string; mime: string | null; keepOriginal?: boolean; original?: Blob | null }): Promise<{ blob: Blob; filename: string; mime: string | null; size: number; original?: Blob | null; originalMime?: string | null; originalFilename?: string | null } | null> {
  if (item.keepOriginal && item.original) return null // already prepared (a retry): the blob is the display copy, `original` is kept
  const file = item.blob instanceof File ? item.blob : new File([item.blob], item.filename, { type: item.mime || item.blob.type })
  const out = await shrinkFileForUpload(file)
  if (out === file) return null
  const patch: { blob: Blob; filename: string; mime: string | null; size: number } = { blob: out as Blob, filename: out.name, mime: out.type || null, size: out.size }
  return item.keepOriginal ? { ...patch, original: item.blob, originalMime: item.mime, originalFilename: item.filename } : patch
}

/** Taken by someone else who used this phone: kept for them, never uploaded under this login. Photos saved before the tag (2026-12-26) go as before (the job itself belongs to one company, and the server checks it). */
const notMine = (p: QueuedPhoto) => !!p.owner && p.owner !== pageViewerId()

/** One flush at a time per job across every card on the page, so two cards never upload the same photo twice. */
const flushLocks = new Map<string, Promise<unknown>>()
const UPLOADED_EVENT = 'arx-job-photos-uploaded'
/** What waits on the phone changed: every instance on the page counts again. */
const CHANGED_EVENT = 'arx-job-photos-queue'

async function json(res: Response) {
  return res.json().catch(() => ({}))
}

/** The three network steps for a job photo (register -> storage -> finalize). Shared by the job cards and the domain hand-off. */
export function jobPhotoUploadSteps(): UploadSteps {
  return {
    async register(id, filename, opts) {
      const res = await fetch(`/api/ops/jobs/${id}/photos/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename, ...(opts?.withOriginal ? { original: true, original_filename: opts.originalFilename ?? undefined } : {}) }) })
      const body = await json(res)
      if (!res.ok) throw new Error(body.error || 'Failed to start upload')
      return { photoId: String(body.photoId), storagePath: String(body.storagePath), bucket: String(body.bucket), signedUploadToken: String(body.signedUploadToken), original: body.original ? { storagePath: String(body.original.storagePath), signedUploadToken: String(body.original.signedUploadToken) } : null, preview: body.preview ?? null }
    },
    async upload(reg, blob, mime) {
      const { error } = await uploadToSignedUrl(reg.bucket, reg.storagePath, reg.signedUploadToken, blob, { contentType: mime || 'application/octet-stream' })
      if (error) throw new Error(error.message)
    },
    async uploadPreview(reg, photo) {
      return uploadPhotoPreview(reg.bucket, reg.preview, photo)
    },
    async uploadOriginal(reg, blob, mime) {
      if (!reg.original) throw new Error('No slot for the original file')
      const { error } = await uploadToSignedUrl(reg.bucket, reg.original.storagePath, reg.original.signedUploadToken, blob, { contentType: mime || 'application/octet-stream' })
      if (error) throw new Error(error.message)
    },
    async finalize(id, body) {
      const res = await fetch(`/api/ops/jobs/${id}/photos/finalize`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const out = await json(res)
      if (!res.ok) throw new Error(out.error || 'Failed to save photo')
      return out
    },
  }
}

/**
 * Photos for one job that survive a bad signal (lib/job-photo-queue.ts). `add` saves them on the phone first, then uploads;
 * anything that could not go waits and is retried when the phone is back online, the tab is shown again, or every 30 seconds.
 * `onUploaded` fires after at least one photo reached the server so the caller can refresh its list.
 * `keepOriginal` (claim evidence, an insurance job's photos): each photo goes up twice, the shrunk display copy AND the untouched original.
 */
export function useJobPhotoQueue(jobId: string, onUploaded: () => void, enabled = true, keepOriginal = false) {
  const store = useMemo(() => (typeof indexedDB === 'undefined' ? memoryPhotoStore() : indexedDbPhotoStore()), [])
  const steps = useMemo<UploadSteps>(() => jobPhotoUploadSteps(), [])

  const [pending, setPending] = useState(0)
  /** Photos on this phone that belong to another login. */
  const [held, setHeld] = useState(0)
  const [failed, setFailed] = useState<{ count: number; lastError: string | null }>({ count: 0, lastError: null })
  const [flushing, setFlushing] = useState(false)
  const uploadedCb = useRef(onUploaded)
  uploadedCb.current = onUploaded

  const refresh = useCallback(async () => {
    const all = await store.list(jobId)
    const list = all.filter((p) => !notMine(p))
    setHeld(all.length - list.length)
    setPending(list.length)
    const bad = list.filter((p) => p.attempts >= MAX_ATTEMPTS)
    setFailed({ count: bad.length, lastError: bad[0]?.lastError ?? null })
  }, [store, jobId])

  const changed = useCallback(async () => {
    await refresh()
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: jobId }))
  }, [refresh, jobId])
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent).detail === jobId) void refresh() }
    window.addEventListener(CHANGED_EVENT, on)
    return () => window.removeEventListener(CHANGED_EVENT, on)
  }, [jobId, refresh])

  const flush = useCallback(async () => {
    const prev = flushLocks.get(jobId) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(async () => {
      setFlushing(true)
      try {
        const r = await flushPhotoQueue(store, steps, { jobId, prepare: shrinkQueuedPhoto, skip: notMine })
        await changed()
        if (r.uploaded > 0) window.dispatchEvent(new CustomEvent(UPLOADED_EVENT, { detail: jobId }))
        return r
      } finally {
        setFlushing(false)
      }
    })
    flushLocks.set(jobId, run)
    return run
  }, [store, steps, jobId, changed])

  // Any card's upload refreshes every card's list (one flushed photo may belong to a different card).
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent).detail === jobId) uploadedCb.current() }
    window.addEventListener(UPLOADED_EVENT, on)
    return () => window.removeEventListener(UPLOADED_EVENT, on)
  }, [jobId])

  const add = useCallback(
    async (files: File[], meta: { tag: string | null; workOrderId: string | null }) => {
      const usable = files.filter((f) => f.size > 0)
      if (usable.length === 0) return null
      try {
        await enqueuePhotos(store, usable.map((file, i) => ({ jobId, file, tag: meta.tag, workOrderId: meta.workOrderId, filename: multipartFilenameForUpload(file, `photo_${i + 1}`), keepOriginal, owner: pageViewerId() })))
      } catch {
        throw new Error('Could not save the photos on this phone (storage is full or blocked). Free some space and try again.')
      }
      await changed()
      return flush()
    },
    [store, jobId, flush, changed, keepOriginal]
  )

  /** Failed photos: try them again, or throw them away. */
  const retryFailed = useCallback(async () => {
    for (const p of (await store.list(jobId)).filter((x) => x.attempts >= MAX_ATTEMPTS && !notMine(x))) await store.update(p.id, { attempts: 0, lastError: null, reg: null })
    return flush()
  }, [store, jobId, flush])
  const removeFailed = useCallback(async () => {
    for (const p of (await store.list(jobId)).filter((x) => x.attempts >= MAX_ATTEMPTS && !notMine(x))) await store.remove(p.id)
    await changed()
  }, [store, jobId, changed])

  useEffect(() => {
    if (!enabled) return
    void refresh().then(() => flush())
    const onOnline = () => void flush()
    const onVisible = () => { if (document.visibilityState === 'visible') void flush() }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void flush() }, 30_000)
    return () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [enabled, refresh, flush])

  return { pending, held, failed, flushing, add, flush, retryFailed, removeFailed }
}
