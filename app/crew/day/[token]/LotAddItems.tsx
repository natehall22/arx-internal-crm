'use client'

import { useRef, useState } from 'react'

import { MAX_CREW_LINE_QTY, type CrewLotItems } from '@/lib/lot-work'
import { lineNameWithOption, unitLabel } from '@/lib/price-list'

const input = 'min-h-[52px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'
const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'
const outline = `look-btn-secondary ${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a] disabled:border-[#e5e3dc] disabled:text-[#2c2c2a]`
const solid = `look-btn-primary ${btn} bg-[#2c2c2a] text-white disabled:bg-[#e5e3dc] disabled:text-[#2c2c2a]`
const round2 = (n: number) => Math.round(n * 100) / 100
/** One key per add attempt: a retry after a lost answer sends the same key, so the server never makes a second line. */
const newKey = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`)
const units = (unit: string | null) => (unit ? ` ${unitLabel(unit)}` : '')

type Mine = CrewLotItems['mine'][number]

/**
 * "Extra items" on a builder's lot stop: the crew lead adds what this house needed beyond the plan (more plants, another pallet, mulch)
 * from the lot's own price list. Names and counts only — no prices on a crew page. The crew may change or remove its own item today,
 * until the office bills it; the office sees "Added by crew".
 */
export default function LotAddItems({ token, stopId, items }: { token: string; stopId: string; items: CrewLotItems }) {
  const [mine, setMine] = useState<Mine[]>(items.mine)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [itemId, setItemId] = useState('')
  const [optionKey, setOptionKey] = useState('')
  const [qty, setQty] = useState('1')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  /** Armed at the first tap: a double tap never adds the same item twice. */
  const inFlight = useRef(false)
  /** The key of the add attempt in progress (kept across retries; a new one after a successful add or Cancel). */
  const attemptKey = useRef<string>(newKey())

  const item = items.catalog.find((i) => i.id === itemId) ?? null
  const q = search.trim().toLowerCase()
  const shown = q ? items.catalog.filter((i) => i.name.toLowerCase().includes(q)) : items.catalog
  const qtyNum = Number(qty)
  const qtyOk = Number.isFinite(qtyNum) && qtyNum > 0 && qtyNum <= MAX_CREW_LINE_QTY && (item?.fraction || Number.isInteger(qtyNum))

  async function send(method: 'POST' | 'PATCH' | 'DELETE', body: Record<string, unknown>): Promise<{ ok: boolean; id?: string }> {
    if (inFlight.current) return { ok: false }
    inFlight.current = true
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(`/api/crew/day/${token}/lot-items`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: stopId, ...body }) })
      const d = (await res.json().catch(() => ({}))) as { error?: string; id?: string }
      if (!res.ok) {
        setMsg(d.error ?? 'Could not save. Try again.')
        return { ok: false }
      }
      return { ok: true, id: d.id }
    } catch {
      setMsg('No signal. Try again.')
      return { ok: false }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function reset() {
    setOpen(false)
    setSearch('')
    setItemId('')
    setOptionKey('')
    setQty('1')
    setNote('')
    attemptKey.current = newKey()
  }

  async function add() {
    if (!item || !qtyOk) return
    const r = await send('POST', { itemId: item.id, optionKey: optionKey || undefined, qty: round2(qtyNum), note: note.trim() || undefined, clientKey: attemptKey.current })
    if (!r.ok || !r.id) return
    // A retry that found the line already made: it is already in the list when the page was reloaded; never show it twice.
    if (mine.some((x) => x.id === r.id)) {
      reset()
      return
    }
    const opt = item.options.find((o) => o.key === optionKey)
    setMine((m) => [...m, { id: r.id as string, description: lineNameWithOption(item.name, opt?.label ?? null), unit: item.unit || null, qty: round2(qtyNum), note: note.trim() || null, fraction: item.fraction, canChange: true }])
    reset()
    setMsg('Added. The office will see it.')
  }

  async function changeQty(l: Mine, next: number) {
    if (next <= 0) return
    const r = await send('PATCH', { lineId: l.id, qty: round2(next) })
    if (r.ok) setMine((m) => m.map((x) => (x.id === l.id ? { ...x, qty: round2(next) } : x)))
  }

  async function remove(l: Mine) {
    const r = await send('DELETE', { lineId: l.id })
    if (r.ok) setMine((m) => m.filter((x) => x.id !== l.id))
  }

  const step = (by: number) => setQty(String(Math.min(MAX_CREW_LINE_QTY, Math.max(item?.fraction ? 0.5 : 1, round2((Number.isFinite(qtyNum) ? qtyNum : 0) + by)))))

  return (
    <div className="mt-3 rounded-lg bg-[#f1efe8] p-3 text-[#2c2c2a] crew-panel" data-testid="lot-add-items">
      <p className="text-base font-bold">Extra items for this house</p>
      {mine.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-2">
          {mine.map((l) => (
            <li key={l.id} className="rounded-lg border-2 border-[#2c2c2a] bg-white p-3" data-testid="crew-lot-line">
              <p className="break-words text-base font-bold">{l.description}</p>
              <p className="text-base">{`${l.qty}${units(l.unit)}`}</p>
              {l.note ? <p className="break-words text-base">{`Note: ${l.note}`}</p> : null}
              {l.canChange ? (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" className={outline} aria-label={`One less ${l.description}`} disabled={busy || l.qty - 1 <= 0} onClick={() => void changeQty(l, l.qty - 1)}>
                    −
                  </button>
                  <button type="button" className={outline} aria-label={`One more ${l.description}`} disabled={busy || l.qty + 1 > MAX_CREW_LINE_QTY} onClick={() => void changeQty(l, l.qty + 1)}>
                    +
                  </button>
                  <button type="button" className={`${outline} col-span-2 mt-3`} disabled={busy} onClick={() => void remove(l)}>
                    Remove
                  </button>
                </div>
              ) : (
                <p className="mt-1 text-base font-semibold">Sent to the office</p>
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
                <button type="button" className="min-h-[44px] px-2 text-base font-semibold underline" onClick={() => { setItemId(''); setOptionKey('') }}>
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
                <button type="button" className={outline} aria-label="Less" onClick={() => step(-1)}>
                  −
                </button>
                <input className={`${input} text-center`} autoComplete="off" inputMode={item.fraction ? 'decimal' : 'numeric'} value={qty} onChange={(e) => setQty(e.target.value)} aria-label="Quantity" />
                <button type="button" className={outline} aria-label="More" onClick={() => step(1)}>
                  +
                </button>
              </div>
              <p className="text-base">{`${item.fraction ? 'Part amounts are fine (1.5).' : 'Whole numbers.'} Up to ${MAX_CREW_LINE_QTY}.`}</p>
              <label className="block text-base font-semibold">
                Note (optional)
                <input className={`${input} mt-1`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="why this house needed more" />
              </label>
              <button type="button" className={`${solid} sticky bottom-3 z-10 shadow-md`} disabled={busy || !qtyOk || (item.options.length > 0 && !optionKey)} onClick={() => void add()}>
                {busy ? 'Saving…' : 'Add item'}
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
          <button type="button" className={outline} onClick={reset}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className={`${solid} mt-2 w-full`} onClick={() => setOpen(true)} data-testid="lot-add-item">
          + Add item
        </button>
      )}
      {msg ? <p className="mt-2 text-base font-bold" role="status">{msg}</p> : null}
    </div>
  )
}
