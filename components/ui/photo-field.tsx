'use client'

import * as React from 'react'

import { confirmDialog } from '@/components/ui/confirm-dialog'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { PhotoBanner } from '@/components/ui/photo-banner'
import { heicToJpeg, isHeicFile } from '@/lib/inspection-report/image-client'
import { shrinkFileForUpload } from '@/lib/photo-shrink'

const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif'
const TYPES = ACCEPT.split(',')
/** Also lets an iPhone HEIC be picked; `readyPhoto` turns it into a JPEG. */
export const ACCEPT_WITH_HEIC = `${ACCEPT},image/heic,image/heif,.heic,.heif`

/** Shrunk for upload; an iPhone HEIC the browser could not open itself is converted first. */
export async function readyPhoto(file: File): Promise<File> {
  const small = await shrinkFileForUpload(file)
  if (!isHeicFile(small)) return small
  try {
    return await shrinkFileForUpload(await heicToJpeg(small))
  } catch {
    throw new Error('This iPhone photo could not be opened here. Pick another one, or save it as a JPEG first.')
  }
}

export type PhotoChange = { image_url: string | null; updated_at?: string | null }

/**
 * THE photo control for "one optional picture on a row" (price-book item, plan template / package): picker AND drag and drop,
 * the picture is shrunk in the browser first (lib/photo-shrink.ts), then POSTed to `endpoint` (multipart `file`; DELETE removes).
 * `layout="thumb"` = the 40px cell in a table row; `layout="card"` = a full-width 16:9 preview with a drop zone.
 * Without `canEdit` it only shows the picture. The server route is the real gate.
 */
export function PhotoField({
  endpoint,
  name,
  imageUrl,
  canEdit,
  layout = 'card',
  expectedUpdatedAt,
  onChange,
  hint = 'One photo, shown on this card for customers',
  stackOnPhone = false,
  heic = false,
  picture,
  center = false,
}: {
  endpoint: string
  name: string
  imageUrl: string | null
  canEdit: boolean
  layout?: 'thumb' | 'card'
  /** Thumb layout on a phone: the picture itself is the add / change button, with only Remove under it. */
  stackOnPhone?: boolean
  /** iPhone HEIC photos may be picked too (converted here before sending). */
  heic?: boolean
  /** Thumb layout: draw the picture yourself (a person's round photo or initials) instead of the 40px square. */
  picture?: (url: string | null) => React.ReactNode
  /** Thumb layout: the buttons sit under the picture, in the middle. */
  center?: boolean
  /** The row's save version the screen holds (plan templates): sent with the change; a row that moved on answers 409. */
  expectedUpdatedAt?: string | null
  onChange?: (c: PhotoChange) => void
  /** The empty drop zone's second line (card layout). */
  hint?: string
}) {
  const [url, setUrl] = React.useState(imageUrl)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [note, setNote] = React.useState<string | null>(null)
  const [over, setOver] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const busyRef = React.useRef(false)
  React.useEffect(() => setUrl(imageUrl), [imageUrl])

  async function upload(files: File[]) {
    const file = files[0]
    if (!file || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      // The type is checked AFTER shrinking: a phone photo (HEIC) that the browser can convert becomes a JPEG first.
      const shrunk = await (heic ? readyPhoto(file) : shrinkFileForUpload(file))
      if (!TYPES.includes(shrunk.type)) throw new Error('Use a JPEG, PNG, WebP or GIF picture')
      const form = new FormData()
      form.append('file', shrunk)
      if (expectedUpdatedAt) form.append('expectedUpdatedAt', expectedUpdatedAt)
      const res = await fetch(endpoint, { method: 'POST', body: form })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Upload failed')
      const next: string | null = data.image_url ?? data.photo_url ?? null
      setUrl(next)
      onChange?.({ image_url: next, updated_at: data.updated_at })
      if (files.length > 1) setNote('Only one photo is kept, so the first one was used')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function remove() {
    if (busyRef.current) return
    if (!(await confirmDialog({ title: `Remove photo for "${name}"?`, destructive: true }))) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      const res = await fetch(expectedUpdatedAt ? `${endpoint}?expectedUpdatedAt=${encodeURIComponent(expectedUpdatedAt)}` : endpoint, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Remove failed')
      setUrl(null)
      onChange?.({ image_url: null, updated_at: data.updated_at })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const spinner = busy ? (
    <div role="status" aria-label="Uploading" className="absolute inset-0 z-10 flex items-center justify-center bg-white/80">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-600 border-t-transparent" />
    </div>
  ) : null

  if (layout === 'card') {
    return (
      <div className="flex flex-col gap-2">
        {url ? (
          <div className="relative overflow-hidden rounded-ui border border-surface-line">
            <PhotoBanner src={url} alt={name} />
            {spinner}
          </div>
        ) : null}
        {canEdit ? (
          <div className="relative">
            <FileDropZone
              multiple={false}
              converts
              accept={heic ? ACCEPT_WITH_HEIC : ACCEPT}
              compact={!!url}
              disabled={busy}
              label={url ? 'Change photo — tap or drop a new one here' : 'Drop a photo here or tap to choose'}
              hint={url ? undefined : hint}
              onFiles={(f) => void upload(f)}
            />
            {!url ? spinner : null}
          </div>
        ) : null}
        {canEdit && url ? (
          <button type="button" onClick={() => void remove()} disabled={busy} className="min-h-tap self-start text-ui-base font-semibold text-red-700 underline disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed disabled:no-underline">
            Remove photo
          </button>
        ) : null}
        {error ? <p role="alert" className="text-ui-sm font-medium text-red-700">{error}</p> : null}
        {note ? <p role="status" className="text-ui-sm text-ink">{note}</p> : null}
      </div>
    )
  }

  const thumbnail = picture ? (
    <span className={`relative block rounded-full ${over ? 'ring-4 ring-brand-700' : ''}`}>{picture(url)}{spinner}</span>
  ) : (
    <div className={`relative flex ${stackOnPhone ? 'max-sm:h-11 max-sm:w-11' : ''} h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-md border bg-gray-50 ${over ? 'border-brand-700' : 'border-gray-200'}`}>
      {url ? (
        <img src={url} alt={name} className="h-full w-full object-cover" />
      ) : (
        <svg className="h-5 w-5 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M4 8h16M4 4h16v16H4V4z" />
        </svg>
      )}
      {spinner}
    </div>
  )
  if (!canEdit) return thumbnail
  return (
    <div className={`flex items-center ${center ? 'flex-col gap-1' : picture ? 'gap-4' : 'gap-2'} ${stackOnPhone ? 'max-sm:flex-col max-sm:gap-0' : ''}`}>
      <button
        type="button"
        aria-label={stackOnPhone || picture ? `${url ? 'Change' : 'Add'} photo of ${name}` : undefined}
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        className="disabled:cursor-wait"
        title="Click to change photo, or drop a picture here"
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          void upload(Array.from(e.dataTransfer?.files ?? []))
        }}
      >
        {thumbnail}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={heic ? ACCEPT_WITH_HEIC : ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = Array.from(e.target.files ?? [])
          e.target.value = ''
          void upload(f)
        }}
      />
      <div className={picture ? `flex flex-wrap items-center gap-x-4 text-ui-base font-semibold ${center ? 'justify-center text-center' : ''}` : 'flex flex-col text-sm'}>
        <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className={`min-h-tap text-left text-brand-700 hover:text-brand-900 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed ${stackOnPhone ? 'max-sm:hidden' : ''}`}>
          {busy ? 'Uploading…' : url ? (picture ? 'Change photo' : 'Change') : 'Add photo'}
        </button>
        {url ? (
          <button type="button" onClick={() => void remove()} disabled={busy} className="min-h-tap text-left text-red-700 hover:text-red-900 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed">
            Remove
          </button>
        ) : null}
        {error ? <span role="alert" className="text-red-700">{error}</span> : null}
        {note ? <span role="status" className="text-ink">{note}</span> : null}
      </div>
    </div>
  )
}
