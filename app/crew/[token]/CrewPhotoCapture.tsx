'use client'

import CrewRunSheetBox from '@/components/crew/CrewRunSheetBox'
import type { CrewRunSheet } from '@/lib/job-run-sheet'
import { useRef, useState } from 'react'
import { Camera } from 'lucide-react'

import { uploadToSignedUrl } from '@/lib/supabase/client'
import { uploadPhotoPreview } from '@/lib/photo-preview-upload'
import { shrinkFileForUpload } from '@/lib/photo-shrink'
import { REQUIRED_FINAL_PHOTO_TAGS, WORK_DONE_PHOTO_TAG } from '@/lib/final-photo-tags'
import type { DocumentBrand } from '@/lib/org-brand'
import DailyLogForm from '@/components/project-tools/DailyLogForm'

/**
 * Crew walk-around. Field UI: plain "what goes where" labels, big targets,
 * dark text on a light ground (legible outdoors). One tap per shot — a browser
 * only opens the camera from a tap, so the flow advances to the next angle and
 * waits for the crew to tap again.
 */

const STEP_LABELS: Record<string, string> = {
  final_front: 'Front of house',
  final_back: 'Back of house',
  final_left: 'Left side',
  final_right: 'Right side',
}

type Props = {
  token: string
  /** The company's look as CSS variables (null = Plain). */
  lookVars?: Record<string, string> | null
  /** The office's run sheet for this job (notes + scope counts; never prices). */
  runSheet?: CrewRunSheet | null
  tradeLabel: string
  /** "Lot 14 · Oak Ridge" (property tools on); null = none. */
  lot?: string | null
  addressText: string | null
  jobNumber: string
  initialCounts: Record<string, number>
  /** false = no photos are required: one optional "work done" photo instead of the walk-around. */
  photosRequired?: boolean
  /** The company the crew works for (org brand): casual name in the header, short name in "Notes from …". */
  brand: Pick<DocumentBrand, 'casualName' | 'shortName'>
  /** Insurance job: send the original photo (no resize), it is claim evidence. */
  keepOriginal?: boolean
  /** Crew-audience notes from the company (text only; never pricing). */
  crewNotes?: { id: string; body: string; created_at: string }[]
  /** Project tools: show the one-tap daily log (note + photos) under the walk-around. */
  dailyLog?: boolean
}

type UploadState = { status: 'idle' } | { status: 'uploading'; label: string } | { status: 'failed'; message: string; retry: () => void }

async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Upload failed')
  return data
}

export default function CrewPhotoCapture({ token, lot = null, tradeLabel, addressText, jobNumber, initialCounts, brand, crewNotes, dailyLog, keepOriginal = false, lookVars = null, runSheet = null, photosRequired = true }: Props) {
  const [counts, setCounts] = useState<Record<string, number>>(initialCounts)
  const [started, setStarted] = useState(false)
  const [upload, setUpload] = useState<UploadState>({ status: 'idle' })
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const moreInputRef = useRef<HTMLInputElement>(null)

  const missing = photosRequired ? REQUIRED_FINAL_PHOTO_TAGS.filter((t) => !counts[t]) : counts[WORK_DONE_PHOTO_TAG] ? [] : [WORK_DONE_PHOTO_TAG]
  const currentStep = missing[0] ?? null
  const stepLabel = (tag: string) => (tag === WORK_DONE_PHOTO_TAG ? 'Work done' : STEP_LABELS[tag])
  const allRequiredDone = missing.length === 0
  const extraCount = counts.other_final ?? 0
  const busy = upload.status === 'uploading'
  const [logOpen, setLogOpen] = useState(false)
  const [logSaved, setLogSaved] = useState(false)

  async function postLog(body: { note: string; photoIds: string[]; weather: string }): Promise<string | null> {
    try {
      await postJson(`/api/crew/${token}/daily-log`, body)
      setLogSaved(true)
      setLogOpen(false)
      return null
    } catch (e) {
      return e instanceof Error ? e.message : 'Could not save the log'
    }
  }

  // One flag for as long as this page is open: on a stalled signal the crew waits for a preview once, not once per photo.
  const previewRun = useRef({ previewsSlow: false })
  async function uploadOne(file: File, tag: string, label: string): Promise<boolean> {
    const run = previewRun.current
    setUpload({ status: 'uploading', label })
    try {
      // Always a shrunk display copy (what every screen and the claim package use). Insurance job: the untouched original also goes up
      // as evidence in its own slot (or IS the stored file when nothing needed shrinking).
      const body = await shrinkFileForUpload(file)
      const separate = keepOriginal && body !== file
      const reg = await postJson(`/api/crew/${token}/photos/register`, {
        filename: body.name || 'photo.jpg',
        ...(separate ? { original: true, original_filename: file.name } : {}),
      })
      if (separate) {
        const orig = reg.original as { storagePath: string; signedUploadToken: string } | undefined
        if (!orig) throw new Error('Upload failed — try again')
        const { error: origError } = await uploadToSignedUrl(String(reg.bucket), orig.storagePath, orig.signedUploadToken, file, { contentType: file.type || 'application/octet-stream' })
        if (origError) throw new Error('Upload failed — check signal and try again')
      }
      const { error } = await uploadToSignedUrl(String(reg.bucket), String(reg.storagePath), String(reg.signedUploadToken), body, {
          contentType: body.type || 'image/jpeg',
        })
      if (error) throw new Error('Upload failed — check signal and try again')
      await postJson(`/api/crew/${token}/photos/finalize`, {
        photoId: reg.photoId,
        photo_tag: tag,
        mime_type: body.type || 'image/jpeg',
        file_size: body.size,
        ...(keepOriginal ? { original: true, original_is_display: !separate } : {}),
      })
      setCounts((c) => ({ ...c, [tag]: (c[tag] ?? 0) + 1 }))
      // Only now that the photo is recorded: a page killed here only loses the preview.
      if (!run.previewsSlow) run.previewsSlow = !(await uploadPhotoPreview(String(reg.bucket), reg.preview, body))
      setUpload({ status: 'idle' })
      return true
    } catch (e) {
      setUpload({
        status: 'failed',
        message: e instanceof Error ? e.message : 'Upload failed',
        retry: () => void uploadOne(file, tag, label),
      })
      return false
    }
  }

  async function onCameraPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !currentStep) return
    await uploadOne(file, currentStep, stepLabel(currentStep))
  }

  async function onMorePhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    for (let i = 0; i < files.length; i++) {
      const ok = await uploadOne(files[i], 'other_final', `Photo ${i + 1} of ${files.length}`)
      if (!ok) return
    }
  }

  return (
    <main className={`crew-skin min-h-screen px-4 pb-10 pt-6 text-[#2c2c2a] ${lookVars ? 'bg-theme-page' : 'bg-[#f7f6f2]'}`} data-look={lookVars ? 'themed' : undefined} style={lookVars ? (lookVars as React.CSSProperties) : undefined}>
      <div className="mx-auto max-w-md md:max-w-xl">
        <div className="look-header">
        <p className="text-base font-semibold uppercase tracking-wide text-[#2c2c2a]">{[brand.casualName, `Job #${jobNumber}`].filter(Boolean).join(' · ')}</p>
        <h1 className="mt-1 text-2xl font-bold">{tradeLabel} photos</h1>
        {lot && <p className="mt-1 text-lg font-bold">{lot}</p>}
        {addressText && <p className="mt-1 text-lg">{addressText}</p>}
        </div>

        {runSheet ? <CrewRunSheetBox sheet={runSheet} /> : null}

        {crewNotes && crewNotes.length > 0 && (
          <section aria-label={`Notes from ${brand.shortName}`} className="mt-4 rounded-card border border-amber-600 bg-amber-50 p-4">
            <h2 className="text-lg font-bold">{`Notes from ${brand.shortName}`}</h2>
            <ul className="mt-2 space-y-2">
              {crewNotes.map((n) => <li key={n.id} className="whitespace-pre-wrap break-words text-lg">{n.body}</li>)}
            </ul>
          </section>
        )}

        {!photosRequired && !allRequiredDone && <p className="mt-5 text-lg">Photo of the finished work (optional). Adding it marks your part done.</p>}

        {photosRequired && !allRequiredDone && (
          <p className="mt-5 text-lg font-bold" data-testid="photo-count">{`${REQUIRED_FINAL_PHOTO_TAGS.length - missing.length} of ${REQUIRED_FINAL_PHOTO_TAGS.length} done`}</p>
        )}
        {photosRequired && <ol className="mt-2 space-y-2">
          {REQUIRED_FINAL_PHOTO_TAGS.map((tag) => {
            const done = Boolean(counts[tag])
            return (
              <li
                key={tag}
                className={`flex min-h-[52px] items-center justify-between rounded-ui border px-4 text-lg ${
                  done ? 'border-emerald-700 bg-emerald-50' : tag === currentStep ? 'border-[#2c2c2a] bg-white ring-1 ring-[#2c2c2a]' : 'border-surface-line bg-white'
                }`}
              >
                <span className="font-medium">{STEP_LABELS[tag]}</span>
                <span className={`font-bold ${done ? 'text-emerald-800' : 'text-[#2c2c2a]'}`}>{done ? '✓ Done' : tag === currentStep ? 'Next' : ''}</span>
              </li>
            )
          })}
        </ol>}

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={onCameraPhoto}
        />
        <input ref={moreInputRef} type="file" accept="image/*" multiple className="hidden" onChange={onMorePhotos} />

        <div className="mt-6">
          {upload.status === 'uploading' && (
            <div className="rounded-lg border border-[#d6d3ca] bg-white px-4 py-5 text-center text-lg font-semibold" role="status">
              Uploading {upload.label}…
            </div>
          )}

          {upload.status === 'failed' && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-4" role="alert">
              <p className="text-base font-semibold text-red-900">{upload.message}</p>
              <button
                type="button"
                onClick={upload.retry}
                className="mt-3 min-h-[56px] w-full rounded-lg bg-red-700 text-lg font-bold text-white"
              >
                Try again
              </button>
            </div>
          )}

          {upload.status === 'idle' && !allRequiredDone && (
            <button
              type="button"
              onClick={() => {
                setStarted(true)
                cameraInputRef.current?.click()
              }}
              className="look-btn-primary inline-flex min-h-[64px] w-full items-center justify-center gap-3 rounded-card bg-[#2c2c2a] px-4 text-xl font-bold text-white active:bg-black"
            >
              <Camera aria-hidden className="h-6 w-6 shrink-0" />
              {!photosRequired
                ? 'Add “work done” photo'
                : started || missing.length < REQUIRED_FINAL_PHOTO_TAGS.length
                  ? `Take photo: ${stepLabel(currentStep as string)}`
                  : 'Take photos'}
            </button>
          )}

          {upload.status === 'idle' && allRequiredDone && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-5 text-center">
              <p className="text-xl font-bold text-emerald-900">{photosRequired ? 'All 4 photos done ✓' : 'Photo added ✓'}</p>
              <p className="mt-1 text-base">{`Add close-ups or anything ${brand.shortName} should see.`}</p>
            </div>
          )}

          {(allRequiredDone || extraCount > 0 || !photosRequired) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => moreInputRef.current?.click()}
              className="mt-3 min-h-[56px] w-full rounded-xl border-2 border-[#2c2c2a] bg-white px-4 text-lg font-bold disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
            >
              Add more photos{extraCount > 0 ? ` (${extraCount} added)` : ''}
            </button>
          )}
        </div>

        {dailyLog && (
          <section aria-label="Progress updates" className="mt-6 rounded-xl border border-[#d6d3ca] bg-white p-4">
            <h2 className="text-lg font-bold">Progress updates</h2>
            {logSaved && !logOpen && <p className="mt-1 text-base font-semibold text-emerald-800">Update saved ✓</p>}
            {logOpen ? (
              <div className="mt-3">
                <DailyLogForm photoBase={`/api/crew/${token}/photos`} post={postLog} canSendSummary={false} />
              </div>
            ) : (
              <button type="button" onClick={() => setLogOpen(true)} className="mt-2 min-h-[56px] w-full rounded-xl border-2 border-[#2c2c2a] bg-white px-4 text-lg font-bold">
                {logSaved ? 'Add another update' : 'Add today’s update'}
              </button>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
