'use client'

import { useEffect, useState } from 'react'

import { useTimeClockQueue } from '@/lib/time-clock-queue'
import { quantityText, type LoadItem } from '@/lib/truck-sheet'

const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'

/**
 * "Load list for today": what the day's stops need on the truck (scope counts totalled by item + unit, lib/crew-flow.ts loadList), and
 * an optional "Pallets loaded on truck" number the End day summary compares with the pallets used. Counts only — never a price.
 */
export default function LoadListCard({ token, items, loaded, showPallets }: { token: string; items: LoadItem[]; loaded: { ready: boolean; value: number | null }; showPallets: boolean }) {
  // One line until tapped (owner 2026-12-22: no endless scroll); the items and the pallets field open in place.
  const [open, setOpen] = useState(false)
  const enqueue = useTimeClockQueue((s) => s.enqueue)
  const saved = loaded.value
  const [text, setText] = useState(loaded.value == null ? '' : String(loaded.value))
  const [msg, setMsg] = useState<string | null>(null)
  // The page's number changed (a save waiting on the phone, read back after a reload): show it unless someone is typing.
  const [shown, setShown] = useState(loaded.value)
  useEffect(() => {
    if (loaded.value === shown) return
    setShown(loaded.value)
    setText(loaded.value == null ? '' : String(loaded.value))
  }, [loaded.value, shown])
  const dirty = text.trim() !== (saved == null ? '' : String(saved))
  if (items.length === 0 && !(showPallets && loaded.ready)) return null

  /** Into the phone's outbox (the page shows the number at once; it sends when there is signal). */
  function save() {
    const v = text.trim()
    enqueue(`/api/crew/day/${token}/load`, { palletsLoaded: v === '' ? null : v, at: new Date().toISOString() }, undefined, { label: 'Pallets loaded' })
    setMsg('Saved')
  }

  return (
    <section aria-label="Load list for today" className="look-card crew-panel rounded-xl border-2 border-[#2c2c2a] bg-white px-3 py-1 text-[#2c2c2a]" data-testid="load-list">
      <button type="button" aria-expanded={open} className="flex min-h-[48px] w-full items-center justify-between gap-2 text-left text-base font-bold" onClick={() => setOpen((o) => !o)}>
        <span>{`Load: ${items.length} item${items.length === 1 ? '' : 's'}${showPallets && loaded.ready && shown != null ? ` · ${shown} pallets loaded` : ''}`}</span>
        <span aria-hidden>{open ? 'Hide' : '›'}</span>
      </button>
      {open ? (
        <div className="pb-2">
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
                <button type="button" className="look-btn-primary mt-2 inline-flex min-h-[52px] w-full items-center justify-center rounded-lg bg-[#2c2c2a] px-4 text-lg font-semibold text-white disabled:bg-[#e5e3dc] disabled:text-[#2c2c2a]" onClick={save}>
                  Save pallets loaded
                </button>
              ) : null}
              {msg ? <p className="mt-2 text-base font-bold" role="status">{msg}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
