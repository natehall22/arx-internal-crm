'use client'

import { useRef } from 'react'
import { Camera } from 'lucide-react'

import { afterPhotoSlots } from '@/lib/after-photos'

/**
 * "Required after photos": Front · Back · Left · Right. One big tap per angle opens the camera; the page saves the photo on the phone
 * under the angle's tag and uploads it when there is signal (lib/crew-photo-queue.ts; `photoBase` = the visit's photo API, or the
 * lot trade's crew-link photo API). An angle already in — uploaded, or saved on the phone and waiting (`waiting`) — shows a check and
 * is never asked for again; a waiting one says it sends later. Dark text, 56px targets.
 */
export default function AfterPhotosChecklist({ photoBase, tags, waiting = [], onTake, title = 'After photos' }: { photoBase: string | null; tags: string[]; waiting?: string[]; onTake: (tag: string, file: File) => void; title?: string }) {
  const slots = afterPhotoSlots(tags)
  const refs = useRef<Record<string, HTMLInputElement | null>>({})
  const left = slots.filter((s) => !s.have).length

  function onFile(tag: string, file: File | undefined) {
    if (!file || !photoBase) return
    onTake(tag, file)
  }

  return (
    <div className="mt-3 rounded-ui border border-surface-line bg-white p-3 text-[#2c2c2a]" data-testid="after-photos">
      <p className="text-base font-bold text-[#2c2c2a]">{left === 0 ? `${title}: all four in` : `${title}: ${4 - left} of 4`}</p>
      <ul className="mt-2 grid grid-cols-2 gap-2">
        {slots.map((s) => (
          <li key={s.tag}>
            <button
              type="button"
              data-testid={`after-slot-${s.tag}`}
              aria-label={s.have ? `${s.label} photo done` : `Take ${s.label} photo`}
              disabled={s.have || !photoBase}
              onClick={() => refs.current[s.tag]?.click()}
              className={`flex min-h-[56px] w-full items-center justify-center gap-2 rounded-ui border-2 px-2 text-lg font-bold ${s.have ? 'border-green-800 bg-green-50 text-[#2c2c2a]' : 'border-[#2c2c2a] bg-white text-[#2c2c2a]'}`}
            >
              {s.have ? null : <Camera aria-hidden className="h-5 w-5 shrink-0" />}
              {s.have ? (waiting.includes(s.tag) ? `✓ ${s.label} · sends later` : `✓ ${s.label}`) : `${s.label} photo`}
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
                onFile(s.tag, f)
              }}
            />
          </li>
        ))}
      </ul>
      {left > 0 ? <p className="mt-2 text-base text-[#2c2c2a]">Done unlocks when all four are in.</p> : null}
      {!photoBase ? <p className="mt-2 text-base font-semibold text-[#2c2c2a]">No photo link for this stop. Ask the office.</p> : null}
    </div>
  )
}
