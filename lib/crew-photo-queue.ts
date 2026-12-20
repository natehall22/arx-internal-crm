'use client'

/**
 * The crew day page's photos survive no signal (2026-12-20, "What if there's no cell service?"). Every crew photo — a visit's
 * photos, the four required after photos, a Can't finish / Problem photo — is saved on the phone FIRST and uploaded later
 * through the job photo queue's own engine (lib/job-photo-queue.ts: `enqueuePhotos` / `flushPhotoQueue`, register →
 * storage → finalize, a retry resumes the same photo). Its own IndexedDB database (`arx-crew-photos`): the job pages and
 * the domain hand-off flush everything in theirs with JOB steps and must never pick up a crew photo.
 *
 * `jobId` on a queued crew photo is the STOP id (visit / lot work order) and `base` the photo API it goes to, so each photo
 * uploads through `visitPhotoUploadSteps(base, tag)` — the same three steps the page used when it uploaded at once.
 * A queued photo counts as taken: the required after photo checklist and Done read `queuedTags`.
 */
import { useCallback, useEffect, useState } from 'react'

import { enqueuePhotos, flushPhotoQueue, indexedDbPhotoStore, MAX_ATTEMPTS, memoryPhotoStore, type FlushResult, type PhotoQueueStore, type QueuedPhoto } from '@/lib/job-photo-queue'
import { getOutboxOwner } from '@/lib/time-clock-queue'
import { visitPhotoUploadSteps } from '@/lib/visit-photo-upload'
import { shrinkQueuedPhoto } from '@/components/job/useJobPhotoQueue'

export const CREW_PHOTO_DB = 'arx-crew-photos'
const CHANGED_EVENT = 'arx-crew-photos-changed'
/** Fired per photo that reached the server: `{ stopId, tag }`. */
export const UPLOADED_EVENT = 'arx-crew-photo-uploaded'

let store: PhotoQueueStore | null = null
export function crewPhotoStore(): PhotoQueueStore {
  if (!store) store = typeof indexedDB === 'undefined' ? memoryPhotoStore() : indexedDbPhotoStore(CREW_PHOTO_DB)
  return store
}
/** Tests only. */
export function setCrewPhotoStoreForTests(s: PhotoQueueStore | null) {
  store = s
}

export type StopPhotos = { count: number; tags: string[]; failed: number; lastError: string | null }

/** What is still on the phone, per stop: how many, which tags (queued = taken), and how many stopped retrying. Another person's My day photos are left out. */
export function summarize(list: QueuedPhoto[], viewer: string | null = null): Record<string, StopPhotos> {
  const out: Record<string, StopPhotos> = {}
  for (const p of list) {
    if (p.owner && p.owner !== viewer) continue
    const s = (out[p.jobId] ??= { count: 0, tags: [], failed: 0, lastError: null })
    s.count += 1
    if (p.tag && !s.tags.includes(p.tag)) s.tags.push(p.tag)
    if (p.attempts >= MAX_ATTEMPTS) {
      s.failed += 1
      s.lastError = p.lastError
    }
  }
  return out
}

function changed() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED_EVENT))
}

/** Save photos on the phone for one stop (a tag for an after photo angle / problem photo; null = a visit's plain photos). Then try to send. */
export async function queueCrewPhotos(stopId: string, base: string, files: File[], tag: string | null): Promise<number> {
  const usable = files.filter((f) => f.size > 0)
  if (usable.length === 0) return 0
  // A My day photo is tagged with its person: it uploads only while that person is signed in here (a shared truck phone).
  const owner = base.startsWith('/api/crew/day/me.') ? getOutboxOwner() : null
  await enqueuePhotos(crewPhotoStore(), usable.map((f) => ({ jobId: stopId, file: f, tag, workOrderId: null, filename: f.name || 'photo.jpg', base, owner })))
  changed()
  void flushCrewPhotos()
  return usable.length
}

let running: Promise<FlushResult> | null = null
/** Upload what is waiting, one flush at a time (two flushes never send the same photo twice). */
export function flushCrewPhotos(): Promise<FlushResult> {
  if (running) return running
  running = flushPhotoQueue(crewPhotoStore(), visitPhotoUploadSteps(''), {
    stepsFor: (item) => visitPhotoUploadSteps(item.base ?? '', item.tag ?? undefined),
    skip: (item) => !!item.owner && item.owner !== getOutboxOwner(),
    prepare: shrinkQueuedPhoto,
    // The page counts it as on the server now (photo count, required angle in).
    onUploaded: (item) => {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(UPLOADED_EVENT, { detail: { stopId: item.jobId, tag: item.tag } }))
      changed()
    },
  })
    .catch(() => ({ uploaded: 0, failed: 0, remaining: -1, offline: true }))
    .finally(() => {
      running = null
      changed()
    })
  return running
}

/** True while a stop still has photos on the phone that are going to be sent (not the ones that stopped retrying). The outbox gate. */
export async function crewPhotosBusy(stopId: string): Promise<boolean> {
  const list = await crewPhotoStore().list(stopId).catch(() => [] as QueuedPhoto[])
  return list.some((p) => p.attempts < MAX_ATTEMPTS) // a waiting Done still goes after WAIT_MAX_MS (lib/time-clock-queue.ts)
}

/** Photos that stopped retrying: try them again (a person tapped "Try again"). */
export async function retryCrewPhotos(): Promise<void> {
  const s = crewPhotoStore()
  for (const p of (await s.list()).filter((x) => x.attempts >= MAX_ATTEMPTS)) await s.update(p.id, { attempts: 0, lastError: null, reg: null })
  changed()
  void flushCrewPhotos()
}

/** The page's live view of the crew photo queue; it flushes on open, back online, focus and every 30 s. */
export function useCrewPhotoQueue() {
  const [byStop, setByStop] = useState<Record<string, StopPhotos>>({})
  const refresh = useCallback(async () => {
    setByStop(summarize(await crewPhotoStore().list().catch(() => [] as QueuedPhoto[]), getOutboxOwner()))
  }, [])
  useEffect(() => {
    void refresh()
    void flushCrewPhotos()
    const onChange = () => void refresh()
    const nudge = () => void flushCrewPhotos()
    const onVisible = () => document.visibilityState === 'visible' && nudge()
    window.addEventListener(CHANGED_EVENT, onChange)
    window.addEventListener('online', nudge)
    window.addEventListener('focus', nudge)
    document.addEventListener('visibilitychange', onVisible)
    const t = window.setInterval(nudge, 30_000)
    return () => {
      window.removeEventListener(CHANGED_EVENT, onChange)
      window.removeEventListener('online', nudge)
      window.removeEventListener('focus', nudge)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(t)
    }
  }, [refresh])
  return { byStop, add: queueCrewPhotos, retry: retryCrewPhotos }
}
