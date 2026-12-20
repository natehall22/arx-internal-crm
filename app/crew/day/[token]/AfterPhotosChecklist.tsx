'use client'

import { useRef, useState } from 'react'

import { afterPhotoSlots } from '@/lib/after-photos'
import { uploadTaggedPhotos } from '@/lib/visit-photo-upload'

/**
 * "Required after photos": Front · Back · Left · Right. One big tap per angle opens the camera and uploads through the existing photo
 * upload (`photoBase` = the visit's photo API, or the lot trade's crew-link photo API) under the angle's tag. An angle already in
 * (uploaded earlier, even with no signal at the time of the tap) shows a check and is never asked for again. Dark text, 56px targets.
 */
export default function AfterPhotosChecklist({ photoBase, tags, onUploaded, title = 'After photos' }: { photoBase: string | null; tags: string[]; onUploaded: (tag: string) => void; title?: string }) {
  const slots = afterPhotoSlots(tags)
  const [busyTag, setBusyTag] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refs = useRef<Record<string, HTMLInputElement | null>>({})
  const left = slots.filter((s) => !s.have).length

  async function onFile(tag: string, file: File | undefined) {
    if (!file || !photoBase || busyTag) return
    setBusyTag(tag)
    setError(null)
    const r = await uploadTaggedPhotos(photoBase, [file], tag)
    setBusyTag(null)
    if (r.ids.length > 0) onUploaded(tag)
    else setError(r.error ?? 'No signal? Try again in a moment.')
  }

  return (
    <div className="mt-3 rounded-lg border-2 border-[#2c2c2a] bg-white p-3 text-[#2c2c2a]" data-testid="after-photos">
      <p className="text-base font-bold text-[#2c2c2a]">{left === 0 ? `${title}: all four in` : `${title}: ${4 - left} of 4`}</p>
      <ul className="mt-2 grid grid-cols-2 gap-2">
        {slots.map((s) => (
          <li key={s.tag}>
            <button
              type="button"
              data-testid={`after-slot-${s.tag}`}
              aria-label={s.have ? `${s.label} photo done` : `Take ${s.label} photo`}
              disabled={s.have || !photoBase || busyTag !== null}
              onClick={() => refs.current[s.tag]?.click()}
              className={`flex min-h-[56px] w-full items-center justify-center rounded-lg border-2 px-2 text-lg font-bold ${s.have ? 'border-green-800 bg-green-50 text-[#2c2c2a]' : 'border-[#2c2c2a] bg-white text-[#2c2c2a]'}`}
            >
              {busyTag === s.tag ? 'Saving…' : s.have ? `✓ ${s.label}` : `${s.label} photo`}
            </button>
            <input
              ref={(el) => {
                refs.current[s.tag] = el
              }}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                void onFile(s.tag, f)
              }}
            />
          </li>
        ))}
      </ul>
      {left > 0 ? <p className="mt-2 text-base text-[#2c2c2a]">Done unlocks when all four are in.</p> : null}
      {!photoBase ? <p className="mt-2 text-base font-semibold text-[#2c2c2a]">No photo link for this stop. Ask the office.</p> : null}
      {error ? (
        <p role="alert" className="mt-2 text-base font-semibold text-red-800">
          {error}
        </p>
      ) : null}
    </div>
  )
}
