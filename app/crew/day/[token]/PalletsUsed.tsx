'use client'

import { useRef, useState } from 'react'

import { palletsDiffText } from '@/lib/lot-pallets'

type Pallets = { sold: number; used: number | null; note: string | null }

const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'

/** "Pallets used" on a lot stop: a count and a short note, saved with one big button. A count only: no prices on a crew page. */
export default function PalletsUsed({ token, stopId, pallets }: { token: string; stopId: string; pallets: Pallets }) {
  const [saved, setSaved] = useState<Pallets>(pallets)
  const [used, setUsed] = useState(pallets.used == null ? '' : String(pallets.used))
  const [note, setNote] = useState(pallets.note ?? '')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [msg, setMsg] = useState<string | null>(null)
  const dirty = used.trim() !== (saved.used == null ? '' : String(saved.used)) || note.trim() !== (saved.note ?? '')

  async function save() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(`/api/crew/day/${token}/pallets`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: stopId, used, note }) })
      const d = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setMsg(d.error ?? 'Could not save. Try again.')
        return
      }
      setSaved({ ...saved, used: Number(used), note: note.trim() || null })
      setMsg('Saved')
    } catch {
      setMsg('No signal. Try again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 rounded-lg bg-[#f1efe8] p-3 crew-panel" data-testid="pallets-used">
      <p className="text-base font-bold">
        Pallets used
        <span className="font-normal">{` · ${saved.sold} in scope`}</span>
      </p>
      <label className="mt-2 block text-base font-semibold">
        How many pallets did you lay?
        <input className={`${input} mt-1`} inputMode="decimal" autoComplete="off" enterKeyHint="done" value={used} onChange={(e) => setUsed(e.target.value)} aria-label="Pallets used" />
      </label>
      <label className="mt-2 block text-base font-semibold">
        Note (optional)
        <input className={`${input} mt-1`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="corner lot, ditch…" />
      </label>
      {saved.used != null && !dirty ? <p className="mt-2 text-base font-bold">{`Saved: ${saved.used} used (${palletsDiffText(saved.sold, saved.used)})`}</p> : null}
      <button type="button" className="look-btn-primary mt-2 inline-flex min-h-[52px] w-full items-center justify-center rounded-lg bg-[#2c2c2a] px-4 text-lg font-semibold text-white disabled:bg-[#e5e3dc] disabled:text-[#2c2c2a]" disabled={busy || !dirty || used.trim() === ''} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save pallets'}
      </button>
      {msg ? <p className="mt-2 text-base font-bold" role="status">{msg}</p> : null}
    </div>
  )
}
