'use client'

import { useEffect, useRef, useState } from 'react'

import AddressAutocomplete from '@/components/AddressAutocomplete'
import { Button } from '@/components/ui/button'
import { lotLabel, type Property } from '@/lib/properties'

/**
 * Fast start: ONE sheet to begin a quote (lib/fast-start.ts, POST /api/proposals/fast-start). Pick a builder or another existing
 * customer (and a lot), or type a new customer's name + address. Returns the deal and the customer's contact; the caller opens the
 * builder on it (New quote) or saves the scratch pad's lines onto it (Scratch pad → Save as quote).
 * Phone first: a full-height bottom sheet on phones (dvh), 44px targets, 16px inputs, dark text.
 */
/** `priceListId`: the list this customer's quotes are priced from (undefined = could not be read). */
export type FastStartDone = { opportunityId: string; customer: { name: string; phone: string; email: string; address: string }; priceListId?: string | null }

type Found = { id: string; name: string | null; address_text: string | null; category: string | null }

const input = 'mt-1 min-h-[44px] w-full rounded-ui border border-gray-300 bg-white px-3 text-base text-[#2c2c2a]'

export default function FastStartSheet({ title = 'Start a quote', actionLabel = 'Start quote', onDone, onClose }: { title?: string; actionLabel?: string; onDone: (r: FastStartDone) => void; onClose: () => void }) {
  const [tab, setTab] = useState<'existing' | 'new'>('existing')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Found[]>([])
  const [picked, setPicked] = useState<Found | null>(null)
  const [lots, setLots] = useState<Property[] | null>(null)
  const [lotId, setLotId] = useState('')
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The ref stops a second request before the first await; a retry or a reopened sheet reuses the empty deal (server side).
  const inFlight = useRef(false)
  // Only the newest search / lots answer is shown (an older, slower reply never overwrites it).
  const searchSeq = useRef(0)
  const lotsSeq = useRef(0)

  useEffect(() => {
    if (tab !== 'existing' || picked || q.trim().length < 2) { setFound([]); return }
    const seq = ++searchSeq.current
    const t = setTimeout(() => {
      void fetch(`/api/customers/search?q=${encodeURIComponent(q.trim())}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : { customers: [] }))
        .then((d: { customers?: Found[] }) => { if (seq === searchSeq.current) setFound((d.customers ?? []).slice(0, 8)) })
        .catch(() => { if (seq === searchSeq.current) setFound([]) })
    }, 250)
    return () => { clearTimeout(t); searchSeq.current++ }
  }, [q, tab, picked])

  useEffect(() => {
    setLots(null)
    setLotId('')
    const seq = ++lotsSeq.current
    if (!picked) return
    void fetch(`/api/customers/${picked.id}/properties`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { properties: [] }))
      .then((d: { properties?: Property[] }) => { if (seq === lotsSeq.current) setLots((d.properties ?? []).filter((p) => p.active)) })
      .catch(() => { if (seq === lotsSeq.current) setLots([]) })
  }, [picked])

  const ready = tab === 'existing' ? !!picked : name.trim() !== '' && address.trim() !== ''

  async function start() {
    if (inFlight.current || !ready) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    const body = tab === 'existing'
      ? { kind: 'existing', customerId: picked!.id, propertyId: lotId || null }
      : { kind: 'new', name, address, phone, email }
    try {
      const res = await fetch('/api/proposals/fast-start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = (await res.json().catch(() => ({}))) as Partial<FastStartDone> & { error?: string }
      if (!res.ok || !data.opportunityId || !data.customer) {
        setError(data.error || 'Could not start the quote. Try again.')
        inFlight.current = false
        setBusy(false)
        return
      }
      onDone({ opportunityId: data.opportunityId, customer: data.customer, priceListId: data.priceListId })
    } catch {
      setError('Could not reach the server. Try again.')
      inFlight.current = false
      setBusy(false)
    }
  }

  const tabBtn = (k: 'existing' | 'new', label: string) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setError(null) }}
      className={`min-h-[44px] flex-1 rounded-ui border px-3 text-base font-semibold ${tab === k ? 'border-brand-700 bg-brand-50 text-[#2c2c2a]' : 'border-gray-300 bg-white text-[#2c2c2a]'}`}>{label}</button>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label={title} data-testid="fast-start-sheet">
      <div className="flex max-h-[100dvh] w-full flex-col overflow-y-auto rounded-t-ui bg-white p-4 text-[#2c2c2a] sm:max-w-lg sm:rounded-ui">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" className="min-h-[44px] px-3 text-base font-semibold underline" onClick={onClose}>Cancel</button>
        </div>
        <div className="mt-3 flex gap-2" role="tablist">
          {tabBtn('existing', 'Builder or customer')}
          {tabBtn('new', 'New customer')}
        </div>

        {tab === 'existing' ? (
          <div className="mt-3 flex flex-col gap-3">
            {picked ? (
              <div className="flex items-center justify-between gap-2 rounded-ui border border-brand-700 bg-brand-50 p-3">
                <span className="text-base font-semibold">{picked.name}</span>
                <button type="button" className="min-h-[44px] px-3 text-base underline" onClick={() => { setPicked(null); setQ('') }}>Change</button>
              </div>
            ) : (
              <label className="text-sm">Search by name, phone or email
                <input aria-label="Search customers" className={input} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
              </label>
            )}
            {!picked && found.length > 0 && (
              <ul className="flex flex-col divide-y divide-gray-200 rounded-ui border border-gray-200" data-testid="fast-start-results">
                {found.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="flex min-h-[44px] w-full flex-col items-start px-3 py-2 text-left" onClick={() => setPicked(c)}>
                      <span className="text-base font-medium">{c.name}</span>
                      {c.address_text && <span className="text-sm">{c.address_text}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {picked && lots && lots.length > 0 && (
              <label className="text-sm">Lot or property
                <select aria-label="Lot or property" className={input} value={lotId} onChange={(e) => setLotId(e.target.value)}>
                  <option value="">No lot (the customer&apos;s address)</option>
                  {lots.map((p) => <option key={p.id} value={p.id}>{lotLabel(p) || p.address_text}</option>)}
                </select>
              </label>
            )}
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-3">
            <label className="text-sm">Name
              <input aria-label="Customer name" className={input} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </label>
            <label className="text-sm">Address (sets the travel fee)
              <AddressAutocomplete mode="full" aria-label="Address" className={input} value={address} onChange={setAddress} />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-sm">Phone
                <input aria-label="Phone" type="tel" inputMode="tel" className={input} value={phone} onChange={(e) => setPhone(e.target.value)} />
              </label>
              <label className="text-sm">Email (optional)
                <input aria-label="Email" type="email" inputMode="email" className={input} value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
            </div>
            <p className="text-sm">If this person is already a customer, the quote goes on their file (no duplicate).</p>
          </div>
        )}

        {error && <p className="mt-3 text-base font-medium text-red-800" role="alert">{error}</p>}
        <Button className="mt-4 min-h-[48px] w-full text-base" disabled={!ready || busy} onClick={() => void start()} data-testid="fast-start-go">{busy ? 'Starting…' : actionLabel}</Button>
      </div>
    </div>
  )
}
