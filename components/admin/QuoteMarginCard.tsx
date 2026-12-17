'use client'

import { useEffect, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { formatCents } from '@/lib/format'

type S = { panel: boolean; quickPricing: boolean; targetPercent: number; overheadCents: number; sodWastePercent: number | null; tripMinMiles: number | null; tripItemId: string | null }
type Choice = { id: string; name: string; rateCents: number }

/**
 * Settings → Quotes → Margin and travel (owners). Everything OFF until an owner turns it on (lib/quote-margin.ts). Route
 * /api/admin/quote-margin. The travel fee's amount is the price of the chosen price-book item (change it in the price book).
 */
export default function QuoteMarginCard() {
  const [s, setS] = useState<S | null>(null)
  const [choices, setChoices] = useState<Choice[]>([])
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState('30')
  const [overhead, setOverhead] = useState('0.00')
  const [waste, setWaste] = useState('')
  const [miles, setMiles] = useState('')
  const [tripItem, setTripItem] = useState('')

  function fill(v: S, c?: Choice[]) {
    setS(v)
    if (c) setChoices(c)
    setTarget(String(v.targetPercent))
    setOverhead((v.overheadCents / 100).toFixed(2))
    setWaste(v.sodWastePercent === null ? '' : String(v.sodWastePercent))
    setMiles(v.tripMinMiles === null ? '' : String(v.tripMinMiles))
    setTripItem(v.tripItemId ?? '')
  }
  useEffect(() => {
    void fetch('/api/admin/quote-margin', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: S; tripChoices?: Choice[] } | null) => { if (d?.settings) fill(d.settings, d.tripChoices ?? []) })
      .catch(() => null)
  }, [])

  async function save(patch: Record<string, unknown>) {
    setBusy(true)
    const res = await fetch('/api/admin/quote-margin', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quoteMargin: patch }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { settings?: S; tripChoices?: Choice[]; error?: string }) : null
    setBusy(false)
    if (!res?.ok || !data?.settings) return toast.error(data?.error || 'Could not save')
    fill(data.settings, data.tripChoices)
    toast.success('Saved')
  }

  if (!s) return null
  const chosen = choices.find((c) => c.id === tripItem)
  const input = 'mt-1 min-h-[44px] w-full rounded-ui border border-gray-300 bg-white px-3 text-base text-[#2c2c2a]'
  return (
    <Card>
      <CardHeader>
        <CardTitle>Margin and travel</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-[#2c2c2a]">
        <p className="text-base">A live margin bar on the quote for people who can see costs (never on the customer&apos;s copy), a quick pricing screen, sod waste, and a travel fee by driving distance from your office.</p>
        <label className="flex min-h-[44px] items-center gap-3 text-base">
          <input type="checkbox" className="h-5 w-5" checked={s.panel} disabled={busy} onChange={(e) => void save({ panel: e.target.checked })} />
          Show the margin bar on quotes
        </label>
        <label className="flex min-h-[44px] items-center gap-3 text-base">
          <input type="checkbox" className="h-5 w-5" checked={s.quickPricing} disabled={busy} onChange={(e) => void save({ quickPricing: e.target.checked })} />
          Quick pricing screen (service chips, packages, Bill each / Our cost rows)
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm">Goal margin (%)
            <input type="number" inputMode="decimal" min="0" max="90" step="0.5" className={input} value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <label className="text-sm">Overhead per quote ($)
            <input type="number" inputMode="decimal" min="0" step="0.01" className={input} value={overhead} onChange={(e) => setOverhead(e.target.value)} />
          </label>
          <label className="text-sm">Sod waste (%) — blank = no waste box
            <input type="number" inputMode="decimal" min="0" max="50" step="0.5" className={input} value={waste} onChange={(e) => setWaste(e.target.value)} />
          </label>
        </div>
        <Button className="min-h-[44px]" disabled={busy} onClick={() => void save({ targetPercent: Number(target), overheadCents: Math.round(Number(overhead || 0) * 100), sodWastePercent: waste.trim() === '' ? null : Number(waste) })}>Save margin and waste</Button>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm">Travel fee at (driving miles from your office, or more)
            <input type="number" inputMode="decimal" min="0" step="1" className={input} value={miles} onChange={(e) => setMiles(e.target.value)} />
          </label>
          <label className="text-sm">Travel fee item (from your price book)
            <select className={input} value={tripItem} onChange={(e) => setTripItem(e.target.value)}>
              <option value="">No travel fee</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.name} ({formatCents(c.rateCents)})</option>)}
            </select>
          </label>
        </div>
        {chosen && <p className="text-sm">The fee is {formatCents(chosen.rateCents)}: change the amount on that price-book item.</p>}
        <Button className="min-h-[44px]" disabled={busy} onClick={() => void save(miles.trim() === '' || !tripItem ? { tripMinMiles: null, tripItemId: null } : { tripMinMiles: Number(miles), tripItemId: tripItem })}>Save travel fee</Button>
      </CardContent>
    </Card>
  )
}
