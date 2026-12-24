'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { crewApiPrefix } from '@/lib/crew-offline'
import type { StopPhotos } from '@/lib/crew-photo-queue'
import { useTimeClockQueue } from '@/lib/time-clock-queue'

const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg border-2 border-[#2c2c2a] bg-white px-4 text-base font-semibold text-[#2c2c2a]'

/**
 * The crew page's ONE line about saves (the outbox, lib/time-clock-queue.ts, and the photos, lib/crew-photo-queue.ts):
 * "N saves waiting — they'll send when you have signal", then "All saved" for a moment once they went. A save the server
 * refused is listed with its words and "Ask the office" until someone taps OK: nothing is ever dropped without a word.
 * Dark text on light ground (read in the sun). Renders nothing until mounted (the server never sees the phone's outbox).
 */
export default function CrewOutboxBanner({ token, viewerId = null, photos, onRetryPhotos }: { token: string; viewerId?: string | null; photos: Record<string, StopPhotos>; onRetryPhotos: () => void }) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const prefix = crewApiPrefix(token)
  const pendingAll = useTimeClockQueue((s) => s.pending)
  const failedAll = useTimeClockQueue((s) => s.failed)
  const dismiss = useTimeClockQueue((s) => s.dismissFailed)
  // Another person's waiting My day taps on this phone are theirs: never counted or shown here.
  const pending = useMemo(() => pendingAll.filter((t) => t.endpoint.startsWith(prefix) && (!t.owner || t.owner === viewerId)).length, [pendingAll, prefix, viewerId])
  const failed = useMemo(() => failedAll.filter((t) => t.endpoint.startsWith(prefix) && (!t.owner || t.owner === viewerId)), [failedAll, prefix, viewerId])
  const photoList = Object.values(photos)
  const photosWaiting = photoList.reduce((t, p) => t + p.count - p.failed, 0)
  const photosFailed = photoList.reduce((t, p) => t + p.failed, 0)
  const photoError = photoList.find((p) => p.failed > 0)?.lastError ?? null
  const waiting = pending + photosWaiting

  // "All saved" for a few seconds right after the last waiting save went.
  const [justSaved, setJustSaved] = useState(false)
  const prev = useRef(0)
  useEffect(() => {
    if (prev.current > 0 && waiting === 0) {
      setJustSaved(true)
      const t = window.setTimeout(() => setJustSaved(false), 4000)
      prev.current = waiting
      return () => window.clearTimeout(t)
    }
    prev.current = waiting
    return undefined
  }, [waiting])

  if (!mounted) return null
  if (waiting === 0 && !justSaved && failed.length === 0 && photosFailed === 0) return null
  return (
    <section aria-label="Saves" className="flex flex-col gap-2" data-testid="crew-outbox">
      {waiting > 0 ? (
        <p role="status" className="rounded-lg border-2 border-[#2c2c2a] bg-[#fff4cc] px-3 py-2 text-base font-semibold text-[#2c2c2a]" data-testid="crew-outbox-waiting">
          {`${waiting} save${waiting === 1 ? '' : 's'} waiting — they’ll send when you have signal`}
        </p>
      ) : justSaved ? (
        <p role="status" className="rounded-lg border-2 border-green-800 bg-green-50 px-3 py-2 text-base font-semibold text-[#2c2c2a]" data-testid="crew-outbox-saved">
          All saved
        </p>
      ) : null}
      {failed.map((f) => (
        <div key={f.id} role="alert" className="flex flex-col gap-2 rounded-lg border-2 border-red-700 bg-white p-3 text-base text-[#2c2c2a]" data-testid="crew-outbox-failed">
          <p className="font-semibold text-red-800">{`${f.label ?? 'A save'} didn’t go through: ${f.error}`}</p>
          <p>Ask the office.</p>
          <button type="button" className={btn} onClick={() => dismiss(f.id)}>
            OK
          </button>
        </div>
      ))}
      {photosFailed > 0 ? (
        <div role="alert" className="flex flex-col gap-2 rounded-lg border-2 border-red-700 bg-white p-3 text-base text-[#2c2c2a]">
          <p className="font-semibold text-red-800">{`${photosFailed} photo${photosFailed === 1 ? '' : 's'} didn’t upload${photoError ? `: ${photoError}` : ''}. They’re still on this phone.`}</p>
          <p>Try again, or ask the office.</p>
          <button type="button" className={btn} onClick={onRetryPhotos}>
            Try again
          </button>
        </div>
      ) : null}
    </section>
  )
}
