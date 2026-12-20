'use client'

import { useRef, useState } from 'react'

import { CANT_FINISH_LABELS, CANT_FINISH_REASONS, MAX_PROBLEM_NOTE } from '@/lib/crew-flow'
import { ROLL_REASONS, ROLL_REASON_LABELS } from '@/lib/work-order-rolls'

const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'
const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'

export type ProblemInput = { reason: string; palletsSoFar: string; note: string; photo: File | null }

/**
 * "Can't finish" (stops the job clock, keeps what was laid, moves the stop to the next working day) and "Skip / Problem" on a job stop
 * (moves it, with an optional photo). Both tell the office. One reason tap, then Send.
 */
export default function StopProblemSheet({ mode, askPallets, busy, onSend, onCancel }: { mode: 'cant' | 'problem'; askPallets: boolean; busy: boolean; onSend: (p: ProblemInput) => Promise<boolean>; onCancel: () => void }) {
  const reasons: Array<{ key: string; label: string }> =
    mode === 'cant' ? CANT_FINISH_REASONS.map((r) => ({ key: r, label: CANT_FINISH_LABELS[r] })) : ROLL_REASONS.map((r) => ({ key: r, label: ROLL_REASON_LABELS[r] }))
  const [reason, setReason] = useState('')
  const [pallets, setPallets] = useState('')
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const inFlight = useRef(false)
  return (
    <div className="crew-panel mt-3 flex flex-col gap-3 rounded-xl border-2 border-red-800 bg-white p-3 text-[#2c2c2a]" role="group" aria-label={mode === 'cant' ? 'Can’t finish' : 'Skip / Problem'} data-testid="problem-sheet">
      <p className="text-lg font-bold">{mode === 'cant' ? 'Can’t finish — why?' : 'Skip / Problem — why?'}</p>
      <div className="grid grid-cols-2 gap-2">
        {reasons.map((r) => (
          <button key={r.key} type="button" aria-pressed={reason === r.key} className={`${btn} border-2 ${reason === r.key ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-[#2c2c2a] bg-white'}`} onClick={() => setReason(r.key)}>
            {r.label}
          </button>
        ))}
      </div>
      {mode === 'cant' && askPallets ? (
        <label className="block text-base font-semibold">
          Pallets laid so far
          <input className={`${input} mt-1`} inputMode="decimal" autoComplete="off" value={pallets} onChange={(e) => setPallets(e.target.value)} aria-label="Pallets laid so far" />
        </label>
      ) : null}
      <label className="block text-base font-semibold">
        Note (optional)
        <input className={`${input} mt-1`} maxLength={MAX_PROBLEM_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {mode === 'problem' ? (
        <>
          <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => fileRef.current?.click()}>
            {photo ? '✓ Photo added' : 'Add a photo (optional)'}
          </button>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden tabIndex={-1} aria-hidden onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </>
      ) : null}
      <p className="text-base">{mode === 'cant' ? 'The job clock stops and this stop moves to the next working day. The office is told.' : 'This stop moves to the next working day. The office is told.'}</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={onCancel}>
          Back
        </button>
        <button
          type="button"
          className={`${btn} bg-red-800 text-white disabled:bg-gray-200 disabled:text-ink`}
          disabled={!reason || busy}
          onClick={async () => {
            if (inFlight.current) return
            inFlight.current = true
            await onSend({ reason, palletsSoFar: pallets.trim(), note: note.trim(), photo }).catch(() => false)
            inFlight.current = false
          }}
        >
          {busy ? 'Sending…' : 'Send'}
        </button>
      </div>
    </div>
  )
}
