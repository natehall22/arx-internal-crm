'use client'

import { Camera, Check } from 'lucide-react'
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import PhotoLightbox from '@/components/PhotoLightbox'
import PhotoThumb from '@/components/PhotoThumb'
import { jobPhotoDownloadUrl, jobPhotoOriginalUrl } from '@/lib/ops-job-photo-url'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { multipartFilenameForUpload } from '@/lib/files/storage'
import { finalPhotoTagsFor, REQUIRED_FINAL_PHOTO_TAGS, finalPhotoTagLabel } from '@/lib/final-photo-tags'
import type { Trade } from '@/lib/org-trades'
import { toast } from '@/components/ui/toast'
import PhotoQueueNotice from '@/components/job/PhotoQueueNotice'
import { useJobPhotoQueue } from '@/components/job/useJobPhotoQueue'

interface FinalPhoto {
  id: string
  filename: string
  photo_tag: string | null
  created_at: string
  work_order_id: string | null
  shared_with_customer?: boolean
  /** An insurance job's photo with a separate original file (claim evidence). */
  has_original?: boolean
  preview_url?: string | null
}

interface FinalPhotosCardProps {
  jobId: string
  /** The job's crews, from Schedule & Crews. Each needs its own 4 walk-around photos. */
  /** The job's crews with the company's label for each (from JobTradesCard). */
  trades: { id: string; trade: Trade; label: string; status: string; photos_required?: boolean }[]
  /** Insurance job: the final photos go in the depreciation package, so they upload as the original file. */
  claimEvidence?: boolean
  /** The company is priced by the roof: only then is a roofing crew offered roof tags. */
  roofing: boolean
  /** The job has roof work (`loadJobRoofWork`): decides the list while the job has no crew rows. */
  roofWork: boolean
  /** A short line for the row that holds this card while it is closed. */
  onSummary?: (text: string) => void
}

/** Photos not tied to a crew (uploaded before trades existed, or by ops without picking one). */
const JOB_LEVEL = 'job'

/**
 * Final photos, PER CREW. Crews normally shoot these from the photo link in
 * their calendar invite; ops can add or fill gaps here. The 4 required angles
 * are required for each trade — the siding crew shows the siding.
 */
export default function FinalPhotosCard({ jobId, trades, claimEvidence = false, roofing, roofWork, onSummary }: FinalPhotosCardProps) {
  const [loading, setLoading] = useState(true)
  /** The first read failed: the row must not say there are none. */
  const [failed, setFailed] = useState(false)
  const readOnce = useRef(false)
  const [photos, setPhotos] = useState<FinalPhoto[]>([])
  const [required, setRequired] = useState(true)
  const [portal, setPortal] = useState<{ on: boolean; canShare: boolean; crewPhotos: boolean } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [opened, setOpened] = useState(false)
  const [selectedTag, setSelectedTag] = useState<string>('final_front')
  const [selectedTradeId, setSelectedTradeId] = useState<string>(JOB_LEVEL)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // The list follows the picked crew's trade; a tag the next crew doesn't have falls back to Front.
  const tagTrade = trades.length > 0 ? (trades.find((t) => t.id === selectedTradeId) ?? trades[0]).trade : roofWork ? 'roofing' : null
  const tagOptions = finalPhotoTagsFor(tagTrade, { roofing })
  const uploadTag = tagOptions.some((t) => t.value === selectedTag) ? selectedTag : 'final_front'

  // Default the upload target to the first crew once crews load.
  useEffect(() => {
    if (selectedTradeId === JOB_LEVEL && trades.length > 0) setSelectedTradeId(trades[0].id)
    if (selectedTradeId !== JOB_LEVEL && !trades.some((t) => t.id === selectedTradeId)) {
      setSelectedTradeId(trades[0]?.id ?? JOB_LEVEL)
    }
  }, [trades, selectedTradeId])

  const loadPhotos = useCallback(async () => {
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/photos`)
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Failed to load photos')
      setPhotos((data.photos || []) as FinalPhoto[])
      setRequired(data.photosRequired !== false)
      setPortal((data.portal ?? null) as { on: boolean; canShare: boolean; crewPhotos: boolean } | null)
      readOnce.current = true
      setFailed(false)
    } catch (err) {
      console.error('Load photos error:', err)
      setPhotos([])
      if (!readOnce.current) setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [jobId])

  useEffect(() => {
    void loadPhotos()
  }, [loadPhotos])

  // Customer portal: hidden by default. One tap shows the crews' four walk-around photos; any single photo can also be shown.
  async function share(body: Record<string, unknown>, apply: (on: boolean) => void, on: boolean) {
    apply(on)
    const res = await fetch('/api/portal-sharing', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    if (!res?.ok) {
      apply(!on)
      toast.error('Could not change what the customer sees')
    }
  }
  const toggleCrewPhotos = (on: boolean) => share({ jobId, crewPhotos: on }, (v) => setPortal((p) => (p ? { ...p, crewPhotos: v } : p)), on)
  const togglePhoto = (id: string, on: boolean) => share({ photoId: id, shared: on }, (v) => setPhotos((list) => list.map((p) => (p.id === id ? { ...p, shared_with_customer: v } : p))), on)

  // Every job photo stays visible here, as before; only the checklist counts final tags.
  const finalPhotos = photos
  const told = loading ? null : failed ? 'Couldn’t load' : finalPhotos.length === 0 ? 'None yet' : `${finalPhotos.length} ${finalPhotos.length === 1 ? 'photo' : 'photos'}`
  useEffect(() => {
    if (told) onSummary?.(told)
  }, [told, onSummary])

  const lightboxEntries = useMemo(
    () =>
      finalPhotos.map((p) => {
        const trade = trades.find((t) => t.id === p.work_order_id)
        return {
          id: p.id,
          src: jobPhotoDownloadUrl(jobId, p.id),
          href: jobPhotoDownloadUrl(jobId, p.id),
          originalHref: p.has_original ? jobPhotoOriginalUrl(jobId, p.id) : null,
          title: p.filename,
          caption: [trade ? trade.label : null, finalPhotoTagLabel(p.photo_tag)].filter(Boolean).join(' · ') || null,
        }
      }),
    [finalPhotos, jobId, trades]
  )

  const tagsByTrade = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const p of finalPhotos) {
      const key = p.work_order_id ?? JOB_LEVEL
      const set = map.get(key) ?? new Set<string>()
      if (p.photo_tag) set.add(p.photo_tag)
      map.set(key, set)
    }
    return map
  }, [finalPhotos])

  // Saved on the phone first, then uploaded; waits for signal and retries on its own (lib/job-photo-queue.ts).
  const photoQueue = useJobPhotoQueue(jobId, () => void loadPhotos(), true, claimEvidence)
  const uploadFiles = async (picked: File[]) => {
    // A dropped file is not checked against `accept`: keep images (HEIC/HEIF by extension when the browser gives no type) and
    // say what was left out. The photo queue saves them one at a time.
    const files = picked.filter((f) => f.type.startsWith('image/') || (!f.type && /\.(heic|heif)$/i.test(f.name)))
    const skipped = picked.length - files.length
    if (skipped > 0) toast.error(files.length === 0 ? 'Only photos can be added here.' : `${skipped} file${skipped === 1 ? ' was' : 's were'} skipped (photos only).`)
    if (files.length === 0) return
    setUploading(true)
    try {
      await photoQueue.add(files, { tag: uploadTag, workOrderId: selectedTradeId === JOB_LEVEL ? null : selectedTradeId })
    } catch (err) {
      console.error('Upload error:', err)
      toast.error(err instanceof Error ? err.message : 'Failed to save the photo on this phone')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const checklistRows: { key: string; label: string }[] =
    trades.length > 0
      ? trades.map((t) => ({ key: t.id, label: t.label }))
      : [{ key: JOB_LEVEL, label: 'Job' }]
  const selectedTags = tagsByTrade.get(selectedTradeId) ?? new Set<string>()
  // The crews whose work is photographed from four sides (`photos_required` per crew; the company rule when unknown).
  const requiredRows = required ? checklistRows.filter((row) => trades.find((t) => t.id === row.key)?.photos_required !== false) : []
  const anyRequired = requiredRows.length > 0
  const allRequiredDone = requiredRows.every((row) =>
    REQUIRED_FINAL_PHOTO_TAGS.every((tag) => tagsByTrade.get(row.key)?.has(tag))
  )

  // Nothing taken yet: one line with its add button (dragging a file over it opens the full card, drop zone and all).
  if (!opened && !loading && finalPhotos.length === 0 && !portal?.canShare) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-white px-4 py-2 shadow-sm" onDragEnter={() => setOpened(true)} data-testid="final-photos-empty">
        <h2 className="text-base sm:text-lg font-semibold text-[#2c2c2a] max-sm:flex-1">Final Photos</h2>
        <p className="min-w-0 flex-1 text-sm text-[#2c2c2a] max-sm:order-last max-sm:flex-none max-sm:basis-full">{failed ? 'Couldn’t load' : anyRequired ? 'None yet · 4 per crew' : 'None yet'}</p>
        <button type="button" onClick={() => setOpened(true)} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50">Add photos</button>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base sm:text-lg font-semibold text-[#2c2c2a]">Final Photos</h2>
        <span
          className={`text-sm px-2 py-1 rounded-full font-medium ${
            !anyRequired ? 'bg-gray-100 text-[#2c2c2a]' : allRequiredDone ? 'bg-emerald-100 text-emerald-900 ring-1 ring-emerald-200' : 'bg-amber-100 text-amber-900'
          }`}
        >
          {anyRequired ? '4 per crew' : 'Optional'}
        </span>
      </div>

      {portal?.canShare && (
        <label className="mb-4 flex min-h-[44px] items-center gap-3 rounded-lg bg-gray-50 px-3 py-2 text-base text-[#2c2c2a]">
          <input type="checkbox" className="h-5 w-5" checked={portal.crewPhotos} onChange={(e) => void toggleCrewPhotos(e.target.checked)} />
          Show crew photos to customer
        </label>
      )}
      <ul className="mb-4 space-y-1.5">
        {requiredRows.map((row) => {
          const have = REQUIRED_FINAL_PHOTO_TAGS.filter((tag) => tagsByTrade.get(row.key)?.has(tag)).length
          return (
            <li key={row.key} className="flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-sm">
              <span className="font-medium text-[#2c2c2a]">{row.label}</span>
              <span className={have === 4 ? 'font-semibold text-emerald-800' : 'text-[#57574f]'}>{have}/4</span>
            </li>
          )
        })}
      </ul>

      <div className="mb-4 p-3 bg-gray-50 rounded-lg">
        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3">
          {trades.length > 0 && (
            <select
              aria-label="Crew"
              value={selectedTradeId}
              onChange={(e) => setSelectedTradeId(e.target.value)}
              className="min-h-[44px] w-full min-w-0 text-base sm:w-auto sm:min-w-[10rem] sm:text-sm border-gray-300 rounded-md shadow-sm text-[#2c2c2a]"
            >
              {trades.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="Photo"
            value={uploadTag}
            onChange={(e) => setSelectedTag(e.target.value)}
            className="min-h-[44px] w-full min-w-0 text-base sm:w-auto sm:min-w-[10rem] sm:text-sm border-gray-300 rounded-md shadow-sm text-[#2c2c2a]"
          >
            {tagOptions.map((tag) => (
              <option key={tag.value} value={tag.value}>
                {tag.label}
              </option>
            ))}
          </select>
          <FileDropZone
            compact
            accept="image/*"
            disabled={uploading}
            label={uploading ? 'Saving…' : 'Upload a photo or drop one here'}
            onFiles={(files) => void uploadFiles(files)}
            className="min-w-0 flex-1 sm:min-w-[12rem]"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 sm:w-auto"
          >
            <span className="inline-flex items-center gap-1.5"><Camera aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />Take photo</span>
          </button>
          {/* The camera picker: opened by "Take photo" and by the checklist tiles below (each for its own angle). */}
          <input ref={fileInputRef} type="file" accept="image/*" capture="environment" onChange={(e) => void uploadFiles(Array.from(e.target.files ?? []))} disabled={uploading} className="hidden" />
        </div>
        <PhotoQueueNotice queue={photoQueue} className="mt-2" />
      </div>

      <div className="mb-4">
        <h3 className="text-sm font-medium text-[#2c2c2a] mb-2">
          Checklist{trades.length > 1 ? ` — ${trades.find((t) => t.id === selectedTradeId)?.label ?? trades[0].label}` : ''}
        </h3>
        <div className="grid grid-cols-2 gap-2">
          {tagOptions.filter((t) => t.value !== 'cleanup' && t.value !== 'other_final').map((tag) => {
            const hasPhoto = selectedTags.has(tag.value)
            const isRequired = requiredRows.some((r) => r.key === (trades.length > 0 ? selectedTradeId : JOB_LEVEL)) && (REQUIRED_FINAL_PHOTO_TAGS as readonly string[]).includes(tag.value)
            return (
              <button
                key={tag.value}
                type="button"
                onClick={() => {
                  setSelectedTag(tag.value)
                  fileInputRef.current?.click()
                }}
                className={`min-h-[44px] flex items-center gap-2 p-3 rounded-lg text-sm text-left transition-colors ${
                  hasPhoto
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                    : isRequired
                      ? 'bg-amber-50 text-amber-900 border border-amber-200'
                      : 'bg-gray-50 text-[#57574f] border border-gray-200'
                }`}
              >
                <span aria-hidden className="w-5 text-center">
                  {hasPhoto ? <Check className="h-4 w-4" /> : <Camera className="h-4 w-4" />}
                </span>
                <span className={`truncate ${isRequired ? 'font-medium text-[#2c2c2a]' : ''}`}>{tag.label}</span>
                {isRequired && !hasPhoto && <span className="text-sm ml-auto text-amber-800">*</span>}
              </button>
            )
          })}
        </div>
      </div>

      {loading ? (
        <div className="animate-pulse grid grid-cols-3 gap-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="aspect-square bg-gray-200 rounded"></div>
          ))}
        </div>
      ) : finalPhotos.length > 0 ? (
        <>
          <div className="grid grid-cols-3 gap-2">
            {finalPhotos.map((photo, i) => (
              <button
                key={photo.id}
                type="button"
                onClick={() => {
                  setLightboxIndex(i)
                  setLightboxOpen(true)
                }}
                className="relative aspect-square bg-gray-100 rounded-lg overflow-hidden group min-h-[80px] w-full text-left ring-offset-2 focus:outline-none focus:ring-2 focus:ring-brand-600"
              >
                <PhotoThumb preview={photo.preview_url} full={jobPhotoDownloadUrl(jobId, photo.id)} alt={photo.filename} className="w-full h-full object-cover pointer-events-none" />
                <div className="absolute inset-x-0 bottom-0 pointer-events-none">
                  <span className="block w-full px-1.5 py-1 bg-black/70 text-white text-sm truncate">
                    {lightboxEntries[i]?.caption}
                  </span>
                </div>
              </button>
            ))}
          </div>
          {portal?.canShare && (
            <ul className="mt-3 divide-y divide-gray-200">
              {finalPhotos.map((photo, i) => (
                <li key={photo.id}>
                  <label className="flex min-h-[44px] items-center gap-3 text-base text-[#2c2c2a]">
                    <input type="checkbox" className="h-5 w-5 shrink-0" checked={photo.shared_with_customer === true} onChange={(e) => void togglePhoto(photo.id, e.target.checked)} />
                    <span className="min-w-0 truncate text-ink">Show to customer: {lightboxEntries[i]?.caption || photo.filename}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <PhotoLightbox
            photos={lightboxEntries}
            open={lightboxOpen}
            index={lightboxIndex}
            onClose={() => setLightboxOpen(false)}
            onIndexChange={setLightboxIndex}
          />
        </>
      ) : (
        <p className="text-sm text-[#57574f] text-center py-4">
          {failed ? 'Couldn’t load' : 'No final photos yet. Crews add them from the photo link in their calendar invite.'}
        </p>
      )}
    </div>
  )
}
