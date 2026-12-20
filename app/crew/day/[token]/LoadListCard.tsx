'use client'

import { useRef, useState } from 'react'

import { quantityText, type LoadItem } from '@/lib/truck-sheet'

const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'

/**
 * "Load list for today": what the day's stops need on the truck (scope counts totalled by item + unit, lib/crew-flow.ts loadList), and
 * an optional "Pallets loaded on truck" number the End day summary compares with the pallets used. Counts only — never a price.
 */
export default function LoadListCard({ token, items, loaded, showPallets, onSaved }: { token: string; items: LoadItem[]; loaded: { ready: boolean; value: number | null }; showPallets: boolean; onSaved?: (v: number | null) => void }) {
  const [open, setOpen] = useState(true)
  const [saved, setSaved] = useState<number | null>(loaded.value)
  const [text, setText] = useState(loaded.value == null ? '' : String(loaded.value))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const inFlight = useRef(false)
  const dirty = text.trim() !== (saved == null ? '' : String(saved))
  if (items.length === 0 && !(showPallets && loaded.ready)) return null

  async function save() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(`/api/crew/day/${token}/load`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ palletsLoaded: text.trim() === '' ? null : text.trim() }) })
      const d = (await res.json().catch(() => ({}))) as { error?: string; palletsLoaded?: number | null }
      if (!res.ok) return setMsg(d.error ?? 'Could not save. Try again.')
      setSaved(d.palletsLoaded ?? null)
      onSaved?.(d.palletsLoaded ?? null)
      setMsg('Saved')
    } catch {
      setMsg('No signal. Try again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <section aria-label="Load list for today" className="look-card crew-panel rounded-xl border-2 border-[#2c2c2a] bg-white p-4 text-[#2c2c2a]" data-testid="load-list">
      <button type="button" aria-expanded={open} className="flex min-h-[52px] w-full items-center justify-between text-left text-lg font-bold" onClick={() => setOpen((o) => !o)}>
        <span>Load list for today</span>
        <span aria-hidden>{open ? 'Hide' : 'Show'}</span>
      </button>
      {open ? (
        <>
          {items.length > 0 ? (
            <ul className="mt-1 flex flex-col gap-1">
              {items.map((i) => (
                <li key={`${i.name}|${i.unit}`} className="flex items-baseline justify-between gap-3 border-b border-[#2c2c2a]/30 py-1 text-base">
                  <span className="min-w-0 break-words">{i.name}</span>
                  <span className="shrink-0 font-bold">{quantityText(i)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-base">No load counts on today’s stops.</p>
          )}
          {showPallets && loaded.ready ? (
            <div className="mt-3">
              <label className="block text-base font-semibold">
                Pallets loaded on truck (optional)
                <input className={`${input} mt-1`} inputMode="decimal" autoComplete="off" enterKeyHint="done" value={text} onChange={(e) => setText(e.target.value)} aria-label="Pallets loaded on truck" />
              </label>
              {dirty ? (
                <button type="button" className="look-btn-primary mt-2 inline-flex min-h-[52px] w-full items-center justify-center rounded-lg bg-[#2c2c2a] px-4 text-lg font-semibold text-white disabled:bg-[#e5e3dc] disabled:text-[#2c2c2a]" disabled={busy} onClick={() => void save()}>
                  {busy ? 'Saving…' : 'Save pallets loaded'}
                </button>
              ) : null}
              {msg ? <p className="mt-2 text-base font-bold" role="status">{msg}</p> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
