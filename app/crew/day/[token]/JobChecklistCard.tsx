'use client'

import { useRef, useState } from 'react'

import SignaturePad from '@/components/contracts/SignaturePad'
import type { ChecklistRow } from '@/lib/job-checklist'

const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'

export type CrewChecklistRow = ChecklistRow & { waiting?: boolean; signedBy?: string }

/** One tappable checklist line (visits and jobs alike): a big box, the words, dark ink on light. */
export function CheckRow({ label, done, onClick, hint, testId }: { label: string; done: boolean; onClick: () => void; hint?: string | null; testId?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      data-testid={testId}
      className={`flex min-h-[52px] w-full items-center gap-3 rounded-lg border-2 px-3 text-left text-lg font-semibold text-[#2c2c2a] ${done ? 'border-green-800 bg-green-50' : 'border-[#2c2c2a] bg-white'}`}
      onClick={onClick}
    >
      <span aria-hidden className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border-2 text-xl leading-none ${done ? 'border-green-800 bg-green-800 text-white' : 'border-[#2c2c2a] bg-white'}`}>
        {done ? '✓' : ''}
      </span>
      <span className="min-w-0 break-words">
        {label}
        {hint ? <span className="block text-base font-normal">{hint}</span> : null}
      </span>
    </button>
  )
}

/**
 * The job's checklist on the crew phone (lib/job-checklist.ts). A tick saves on the phone at once and sends when there is signal. A
 * photo item opens the camera: the photo is saved on the phone and ticks the item when it reaches the office. "Super sign-off" opens
 * the signing screen: the builder's super types their name and signs with a finger; it is saved to the job and the builder's
 * documents with the time. Never a price.
 */
export default function JobChecklistCard({
  items,
  photoBase,
  onTick,
  onPhoto,
  onSign,
}: {
  items: CrewChecklistRow[]
  /** The stop's photo API (the trade's crew link); null = no photo link, photo items say ask the office. */
  photoBase: string | null
  onTick: (label: string, done: boolean) => void
  onPhoto: (label: string, file: File) => void
  onSign: (label: string, name: string, signature: string) => void
}) {
  const [signing, setSigning] = useState<string | null>(null)
  const photoFor = useRef<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const done = items.filter((c) => c.done).length
  return (
    <div className="mt-3 flex flex-col gap-2 text-[#2c2c2a]" data-testid="job-checklist">
      <p className="text-base font-bold uppercase tracking-wide">{`Checklist · ${done} of ${items.length}`}</p>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        aria-label="Take the checklist photo"
        onChange={(e) => {
          const file = e.target.files?.[0]
          const label = photoFor.current
          e.target.value = ''
          if (file && label) onPhoto(label, file)
        }}
      />
      <ul className="flex flex-col gap-2" aria-label="Job checklist">
        {items.map((c) => {
          const kind = c.kind ?? 'tick'
          const hint = c.done
            ? kind === 'signoff' && (c.signoff?.name || c.signedBy)
              ? `Signed by ${c.signoff?.name ?? c.signedBy}${c.waiting ? ' · sends later' : ''}`
              : c.waiting
                ? 'Saved on this phone · sends later'
                : null
            : kind === 'photo'
              ? photoBase
                ? 'Tap to take the photo'
                : 'No photo link for this stop. Ask the office.'
              : kind === 'signoff'
                ? 'Tap to hand the phone to the super'
                : null
          return (
            <li key={c.label}>
              <CheckRow
                label={c.label}
                done={c.done}
                hint={hint}
                testId={`job-check-${kind}`}
                onClick={() => {
                  if (kind === 'signoff') {
                    if (!c.done) setSigning(c.label)
                    return
                  }
                  if (kind === 'photo' && !c.done) {
                    if (!photoBase) return
                    photoFor.current = c.label
                    fileRef.current?.click()
                    return
                  }
                  onTick(c.label, !c.done)
                }}
              />
            </li>
          )
        })}
      </ul>
      {signing ? (
        <SignoffSheet
          label={signing}
          onCancel={() => setSigning(null)}
          onSave={(name, signature) => {
            onSign(signing, name, signature)
            setSigning(null)
          }}
        />
      ) : null}
    </div>
  )
}

/** "Hand the phone to the builder's super": typed name + finger signature. Saved to the job and the builder's records, with the time. */
function SignoffSheet({ label, onCancel, onSave }: { label: string; onCancel: () => void; onSave: (name: string, signature: string) => void }) {
  const [name, setName] = useState('')
  const [sig, setSig] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="crew-panel mt-1 flex flex-col gap-3 rounded-xl border-2 border-[#b7863a] bg-white p-3 text-[#2c2c2a]" role="group" aria-label={label} data-testid="signoff-sheet">
      <p className="text-lg font-bold">{label}</p>
      <p className="text-base">Hand the phone to the builder’s super.</p>
      <label className="block text-base font-semibold">
        Super’s name
        <input className="mt-1 min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]" autoComplete="name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </label>
      <div>
        <p className="text-base font-semibold">Sign here with a finger</p>
        <div className="mt-1 bg-white">
          <SignaturePad onChange={setSig} value={sig} width={320} height={130} />
        </div>
      </div>
      {err ? (
        <p role="alert" className="text-base font-semibold text-red-800">
          {err}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className={`${btn} look-btn-secondary border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]`} onClick={onCancel}>
          Not now
        </button>
        <button
          type="button"
          data-testid="signoff-save"
          className={`${btn} look-btn-primary bg-green-800 text-white`}
          onClick={() => {
            if (!name.trim()) return setErr('Type the super’s name')
            if (!sig) return setErr('Sign in the box first')
            onSave(name.trim(), sig)
          }}
        >
          Save signature
        </button>
      </div>
      <p className="text-base">Saved to the job and the builder’s records, with the time.</p>
    </div>
  )
}
