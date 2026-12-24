'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { lotLinesOverlay, overlayItems } from '@/lib/crew-offline'
import { MAX_CREW_LINE_QTY, type CrewLotItems } from '@/lib/lot-work'
import { lineNameWithOption, stepDown, typedQuantity, unitLabel, unitStep } from '@/lib/price-list'
import { useTimeClockQueue } from '@/lib/time-clock-queue'

const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'
const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'
const outline = `look-btn-secondary ${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a] disabled:border-[#e5e3dc] disabled:text-[#2c2c2a]`
const solid = `look-btn-primary ${btn} bg-[#2c2c2a] text-white disabled:bg-[#e5e3dc] disabled:text-[#2c2c2a]`
const round2 = (n: number) => Math.round(n * 100) / 100
/** One key per add attempt: a retry after a lost answer sends the same key, so the server never makes a second line. */
const newKey = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`)
const units = (unit: string | null) => (unit ? ` ${unitLabel(unit)}` : '')

type Mine = CrewLotItems['mine'][number] & { waiting?: boolean }

/**
 * "Extra items" on a builder's lot stop: the crew lead adds what this house needed beyond the plan (more plants, another pallet, mulch)
 * from the lot's own price list. Names and counts only — no prices on a crew page. The crew may change or remove its own item today,
 * until the office bills it; the office sees "Added by crew".
 * Every add / change / remove goes through the phone's outbox (lib/time-clock-queue.ts): it shows at once and sends when there is
 * signal; an add still on the phone says "Waiting to send" and can't be changed until it has the server's line id.
 */
export default function LotAddItems({ token, stopId, items, renderedAt = '', viewerId = null }: { token: string; stopId: string; items: CrewLotItems; renderedAt?: string; viewerId?: string | null }) {
  const enqueue = useTimeClockQueue((s) => s.enqueue)
  const pendingAll = useTimeClockQueue((s) => s.pending)
  const sentAll = useTimeClockQueue((s) => s.sent)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const mine = useMemo<Mine[]>(() => (mounted ? lotLinesOverlay(items.mine, overlayItems(pendingAll, sentAll, token, renderedAt, viewerId), stopId, items.catalog) : items.mine), [mounted, items, pendingAll, sentAll, token, renderedAt, stopId, viewerId])
  const [open, setOpen] = useState(false)
  // One row until tapped: the stop's next button stays near the top.
  const [unfolded, setUnfolded] = useState(false)
  const [search, setSearch] = useState('')
  const [itemId, setItemId] = useState('')
  const [optionKey, setOptionKey] = useState('')
  const [qty, setQty] = useState('1')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  /** The key of the add attempt in progress: it is also the outbox tap id, so a double tap is ONE add (a new key after an add or Cancel). */
  const attemptKey = useRef<string>(newKey())

  const item = items.catalog.find((i) => i.id === itemId) ?? null
  const q = search.trim().toLowerCase()
  const shown = q ? items.catalog.filter((i) => i.name.toLowerCase().includes(q)) : items.catalog
  const qtyNum = Number(qty)
  const qtyOk = Number.isFinite(qtyNum) && qtyNum > 0 && qtyNum <= MAX_CREW_LINE_QTY

  /** `keepKey`: after an add the key stays until the next item is picked, so a second tap of the same Add is the same tap (one line). */
  function reset(keepKey = false) {
    setOpen(false)
    setSearch('')
    setItemId('')
    setOptionKey('')
    setQty('1')
    setNote('')
    if (!keepKey) attemptKey.current = newKey()
  }

  const url = `/api/crew/day/${token}/lot-items`
  function add() {
    if (!item || !qtyOk) return
    const opt = item.options.find((o) => o.key === optionKey)
    const key = attemptKey.current
    enqueue(url, { tapId: key, id: stopId, itemId: item.id, optionKey: optionKey || undefined, qty: typedQuantity(qtyNum), note: note.trim() || undefined, clientKey: key, at: new Date().toISOString() }, undefined, { label: lineNameWithOption(item.name, opt?.label ?? null) })
    reset(true)
    setMsg('Added. The office will see it.')
  }

  function changeQty(l: Mine, next: number) {
    if (next <= 0 || !l.canChange) return
    enqueue(url, { id: stopId, lineId: l.id, qty: round2(next), at: new Date().toISOString() }, undefined, { method: 'PATCH', label: `${l.description} count` })
  }

  function remove(l: Mine) {
    if (!l.canChange) return
    enqueue(url, { id: stopId, lineId: l.id, at: new Date().toISOString() }, undefined, { method: 'DELETE', label: `${l.description} removed` })
  }

  /** + and − move as on the office's quote (half an acre, one pallet). */
  const step = (up: boolean) => {
    const at = Number.isFinite(qtyNum) ? qtyNum : 0
    setQty(String(up ? Math.min(MAX_CREW_LINE_QTY, round2(at + unitStep(item?.unit))) : stepDown(item?.unit, at)))
  }

  return (
    <div className="crew-panel mt-3 rounded-ui bg-[#f1efe8] px-3 py-1 text-[#2c2c2a]" data-testid="lot-add-items">
      <button type="button" aria-expanded={unfolded} className="flex min-h-[52px] w-full items-center justify-between gap-2 text-left text-base font-bold" onClick={() => setUnfolded(!unfolded)} data-testid="lot-extras">
        <span>{`Extra items (${mine.length})${mine.some((l) => l.waiting) ? ' · waiting to send' : ''}`}</span>
        <span aria-hidden>{unfolded ? 'Hide' : '›'}</span>
      </button>
      {!unfolded ? null : (
      <>
      {mine.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-2">
          {mine.map((l) => (
            <li key={l.id} className="rounded-ui border border-surface-line bg-white p-3" data-testid="crew-lot-line">
              <p className="break-words text-base font-bold">{l.description}</p>
              <p className="text-base">{`${l.qty}${units(l.unit)}`}</p>
              {l.note ? <p className="break-words text-base">{`Note: ${l.note}`}</p> : null}
              {l.canChange ? (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" className={outline} aria-label={`One less ${l.description}`} disabled={l.qty - 1 <= 0} onClick={() => changeQty(l, l.qty - 1)}>
                    −
                  </button>
                  <button type="button" className={outline} aria-label={`One more ${l.description}`} disabled={l.qty + 1 > MAX_CREW_LINE_QTY} onClick={() => changeQty(l, l.qty + 1)}>
                    +
                  </button>
                  <button type="button" className={`${outline} col-span-2 mt-3`} onClick={() => remove(l)}>
                    Remove
                  </button>
                </div>
              ) : (
                <p className="mt-1 text-base font-semibold">{l.waiting ? 'Waiting to send' : 'Sent to the office'}</p>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {open ? (
        <div className="mt-3 flex flex-col gap-2" data-testid="lot-add-form">
          {item ? (
            <>
              <div className="flex items-center justify-between gap-2 rounded-lg border-2 border-[#2c2c2a] bg-white p-3">
                <p className="break-words text-lg font-bold">{`${item.name}${units(item.unit)}`}</p>
                <button type="button" className="min-h-[52px] px-2 text-base font-semibold underline" onClick={() => { setItemId(''); setOptionKey('') }}>
                  Change
                </button>
              </div>
              {item.options.length > 0 ? (
                <label className="block text-base font-semibold">
                  Size
                  <select className={`${input} mt-1`} value={optionKey} onChange={(e) => setOptionKey(e.target.value)}>
                    <option value="">Pick a size</option>
                    {item.options.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <p className="text-base font-semibold">How many?</p>
              <div className="grid grid-cols-[1fr_2fr_1fr] gap-2">
                <button type="button" className={outline} aria-label="Less" onClick={() => step(false)}>
                  −
                </button>
                <input className={`${input} text-center`} autoComplete="off" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} aria-label="Quantity" />
                <button type="button" className={outline} aria-label="More" onClick={() => step(true)}>
                  +
                </button>
              </div>
              <p className="text-base">{`Part amounts are fine (1.5). Up to ${MAX_CREW_LINE_QTY}.`}</p>
              <label className="block text-base font-semibold">
                Note (optional)
                <input className={`${input} mt-1`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="why this house needed more" />
              </label>
              <button type="button" className={`${solid} sticky bottom-3 z-10 shadow-md`} disabled={!qtyOk || (item.options.length > 0 && !optionKey)} onClick={add}>
                Add item
              </button>
            </>
          ) : (
            <>
              <label className="block text-base font-semibold">
                Find an item
                <input className={`${input} mt-1`} type="search" enterKeyHint="search" autoComplete="off" autoCapitalize="none" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="plants, sod, mulch…" />
              </label>
              {items.catalog.length === 0 ? <p className="text-base font-semibold">This lot has no price list yet. Call the office.</p> : null}
              <ul className="flex max-h-[45vh] supports-[height:1dvh]:max-h-[45dvh] flex-col gap-2 overflow-y-auto">
                {shown.map((i) => (
                  <li key={i.id}>
                    <button type="button" className={`${outline} w-full justify-start text-left`} onClick={() => { setItemId(i.id); setQty('1'); attemptKey.current = newKey() }}>
                      <span className="break-words">{`${i.name}${units(i.unit)}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {q && shown.length === 0 && items.catalog.length > 0 ? <p className="text-base">Nothing matches. Try another word.</p> : null}
            </>
          )}
          <button type="button" className={outline} onClick={() => reset()}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className={`${outline} mt-2 w-full`} onClick={() => setOpen(true)} data-testid="lot-add-item">
          + Add item
        </button>
      )}
      </>
      )}
      {msg ? <p className="mt-2 text-base font-bold" role="status">{msg}</p> : null}
    </div>
  )
}
