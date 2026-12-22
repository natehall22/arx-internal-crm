'use client'

import { useRef, useState, type ReactNode } from 'react'

import { MAX_PALLETS_NOTE } from '@/lib/lot-pallets'
import { RESULT_TONE_CLASS, type StepResultOption } from '@/lib/service-plans'

const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'
const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'

export type FinishInput = { used: string; note: string; result?: string }

/**
 * "Finish job": ONE checklist that slides up under the stop — pallets used (one tap "Same as scope (N)" or a number), the after photos
 * (the caller's checklist, camera direct), an optional note, then Done. Done is refused here while photos are missing (the server
 * checks again). A follow-on step visit picks its result instead of a plain Done. Never a price.
 */
export default function FinishSheet({
  pallets,
  photos,
  photosMissing,
  allowNote,
  results = [],
  warning,
  busy,
  onDone,
  onCancel,
}: {
  /** A lot with pallets: the scope (sold) count and what was saved before. Null = no pallets question. */
  pallets: { sold: number; used: number | null } | null
  photos: ReactNode
  /** What Done would say while photos are missing or the job's checklist is still open; null = nothing missing. */
  photosMissing: string | null
  allowNote: boolean
  results?: StepResultOption[]
  /** A soft warning shown above Done (services not checked); never blocks. */
  warning?: string | null
  busy: boolean
  onDone: (input: FinishInput) => Promise<boolean>
  onCancel: () => void
}) {
  const [used, setUsed] = useState(pallets?.used == null ? '' : String(pallets.used))
  const [note, setNote] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const inFlight = useRef(false)
  const go = async (result?: string) => {
    if (inFlight.current) return
    if (photosMissing) return setErr(photosMissing)
    if (pallets && used.trim() !== '' && !(Number(used) >= 0)) return setErr('Pallets used must be a number')
    inFlight.current = true
    setErr(null)
    const ok = await onDone({ used: used.trim(), note: note.trim(), result }).catch(() => false)
    inFlight.current = false
    if (!ok) setErr(null)
  }
  return (
    <div className="crew-panel mt-3 flex flex-col gap-3 rounded-xl border-2 border-[#2c2c2a] bg-[#f1efe8] p-3 text-[#2c2c2a]" role="group" aria-label="Finish job" data-testid="finish-sheet">
      <p className="text-lg font-bold">Finish job</p>
      {pallets ? (
        <div className="flex flex-col gap-2" data-testid="pallets-used">
          <p className="text-base font-bold">Pallets used</p>
          {pallets.sold > 0 ? (
            <button type="button" aria-pressed={used === String(pallets.sold)} className={`${btn} border-2 ${used === String(pallets.sold) ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-[#2c2c2a] bg-white'}`} onClick={() => setUsed(String(pallets.sold))}>
              {`Same as scope (${pallets.sold})`}
            </button>
          ) : null}
          <label className="block text-base font-semibold">
            Or how many?
            <input className={`${input} mt-1`} inputMode="decimal" autoComplete="off" enterKeyHint="done" value={used} onChange={(e) => setUsed(e.target.value)} aria-label="Pallets used" />
          </label>
        </div>
      ) : null}
      {photos}
      {allowNote ? (
        <label className="block text-base font-semibold">
          Note (optional)
          <input className={`${input} mt-1`} maxLength={MAX_PALLETS_NOTE} value={note} onChange={(e) => setNote(e.target.value)} placeholder="corner lot, ditch…" />
        </label>
      ) : null}
      {warning ? <p className="text-base font-semibold">{warning}</p> : null}
      {err ? (
        <p role="alert" className="text-base font-semibold text-red-800">
          {err}
        </p>
      ) : null}
      {results.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-base font-bold">How did it go?</p>
          {results.map((r) => (
            <button key={r.key} type="button" className={`${btn} ${RESULT_TONE_CLASS[r.tone]}`} disabled={busy} onClick={() => void go(r.key)}>
              {r.label}
            </button>
          ))}
        </div>
      ) : (
        <button
          type="button"
          data-testid="finish-done"
          aria-disabled={!!photosMissing}
          disabled={busy}
          className={`${btn} look-btn-primary min-h-[56px] w-full ${photosMissing ? 'border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]' : 'bg-green-800 text-white'}`}
          onClick={() => void go()}
        >
          {busy ? 'Saving…' : 'Done'}
        </button>
      )}
      {photosMissing ? <p className="text-base font-semibold">{photosMissing}</p> : null}
      <button type="button" className={`${btn} look-btn-secondary border-2 border-[#2c2c2a] bg-white`} onClick={onCancel}>
        Back
      </button>
    </div>
  )
}
