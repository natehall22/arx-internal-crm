'use client'

import { useEffect, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'

type S = { lockPrices: boolean; repBandPercent: number; repTypedLines: boolean }

/**
 * Settings → Quotes → Price lock (owners). OFF until an owner turns it on. On: reps quote at the price book price or within the band
 * (measured on the whole quote); beyond it, an owner approves before the quote goes out. Route /api/admin/quote-pricing; rules lib/quote-pricing.ts.
 */
export default function QuotePriceLockCard() {
  const [s, setS] = useState<S | null>(null)
  const [ready, setReady] = useState(true)
  const [band, setBand] = useState('5')
  const [busy, setBusy] = useState(false)

  function fill(v: S) {
    setS(v)
    setBand(String(v.repBandPercent))
  }
  useEffect(() => {
    void fetch('/api/admin/quote-pricing', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: S; ready?: boolean } | null) => { if (d?.settings) { fill(d.settings); setReady(d.ready !== false) } })
      .catch(() => null)
  }, [])

  async function save(patch: Partial<S>) {
    setBusy(true)
    const res = await fetch('/api/admin/quote-pricing', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: patch }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { settings?: S; error?: string }) : null
    setBusy(false)
    if (!res?.ok || !data?.settings) return toast.error(data?.error || 'Could not save')
    fill(data.settings)
    toast.success('Saved')
  }

  if (!s) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Price lock</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-base text-gray-800">Reps quote at the price book price, or lower within the limit below (checked on the whole quote). Past it, an owner approves before the quote goes out. Every price change is logged.</p>
        {!ready && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-gray-900">Needs a database update first (migration 202612030020).</p>}
        <label className="flex min-h-[44px] items-center gap-3 text-base text-gray-900">
          <input type="checkbox" className="h-5 w-5" checked={s.lockPrices} disabled={busy || !ready} onChange={(e) => void save({ lockPrices: e.target.checked })} />
          Lock prices to the price book
        </label>
        <label className="text-sm text-gray-800">
          Rep limit below the price book (percent of the whole quote)
          <input type="number" inputMode="decimal" min="0" max="20" step="0.5" className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-300 px-3 text-base" value={band} onChange={(e) => setBand(e.target.value)} />
        </label>
        <label className="flex min-h-[44px] items-center gap-3 text-base text-gray-900">
          <input type="checkbox" className="h-5 w-5" checked={s.repTypedLines} disabled={busy || !ready} onChange={(e) => void save({ repTypedLines: e.target.checked })} />
          Reps may add lines that are not in the price book
        </label>
        <Button className="min-h-[44px]" disabled={busy || !ready} onClick={() => void save({ repBandPercent: Number(band) })}>Save limit</Button>
      </CardContent>
    </Card>
  )
}
