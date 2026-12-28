'use client'

import { useEffect, useState } from 'react'

import { Button, Card } from '@/components/ui'

type Rules = { lot: boolean; visits: boolean; startAway: boolean; jobs: boolean }

/** Only the boxes that differ from what the server answered (null = nothing changed). */
export function changedRules(loaded: Rules | null, now: Rules): Partial<Rules> | null {
  const out: Partial<Rules> = {}
  for (const k of ['lot', 'visits', 'startAway', 'jobs'] as const) if (!loaded || loaded[k] !== now[k]) out[k] = now[k]
  return Object.keys(out).length ? out : null
}

/** Settings → Jobs & plans: which crew stops need the front, back, left and right photos before Done. Owners and admins. */
export default function AfterPhotosSettingsCard() {
  const [s, setS] = useState<Rules | null>(null)
  // What the server answered: a save sends only the boxes the owner changed, so an untouched box keeps the company default
  // (never pins startAway / lot / visits just because the card was saved).
  const [loaded, setLoaded] = useState<Rules | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [byTrade, setByTrade] = useState(false)
  useEffect(() => {
    void fetch('/api/admin/after-photos', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return
        const r = { lot: (d as Rules).lot === true, visits: (d as Rules).visits === true, startAway: (d as Rules).startAway === true, jobs: (d as Rules).jobs === true }
        setS(r)
        setLoaded(r)
        setByTrade((d as { jobsByTrade?: boolean }).jobsByTrade === true)
      })
  }, [])
  if (!s) return null
  return (
    <Card className="flex flex-col gap-3 p-4 text-[#2c2c2a]">
      <h2 className="text-lg font-bold text-[#2c2c2a]">Required after photos (front, back, left, right)</h2>
      <p className="text-base text-[#2c2c2a]">On the crew phone page, a stop can’t be marked Done until the front, back, left and right photos are in. The office can still mark it done, and says why.</p>
      <label className="flex min-h-[48px] items-center gap-3 text-base text-[#2c2c2a]">
        <input type="checkbox" className="h-6 w-6" checked={s.lot} onChange={(e) => setS({ ...s, lot: e.target.checked })} />
        <span className="font-semibold text-[#2c2c2a]">Lot stops</span>
      </label>
      <label className="flex min-h-[48px] items-center gap-3 text-base text-[#2c2c2a]">
        <input type="checkbox" className="h-6 w-6" checked={s.visits} onChange={(e) => setS({ ...s, visits: e.target.checked })} />
        <span className="font-semibold text-[#2c2c2a]">Service visits</span>
      </label>
      <label className="flex min-h-[48px] items-center gap-3 text-base text-[#2c2c2a]">
        <input type="checkbox" className="h-6 w-6" checked={s.jobs} onChange={(e) => setS({ ...s, jobs: e.target.checked })} />
        <span className="font-semibold text-[#2c2c2a]">Finished jobs (each crew on a job)</span>
      </label>
      {byTrade && s.jobs ? <p className="text-base text-[#2c2c2a]">As it is now, only crews working on a house’s exterior are asked on finished jobs (and every crew on a builder’s lot while Lot stops is on).</p> : null}
      <h3 className="mt-2 text-base font-bold text-[#2c2c2a]">Job starts</h3>
      <label className="flex min-h-[48px] items-center gap-3 text-base text-[#2c2c2a]">
        <input type="checkbox" className="h-6 w-6" checked={s.startAway} onChange={(e) => setS({ ...s, startAway: e.target.checked })} />
        <span className="font-semibold text-[#2c2c2a]">Flag job starts away from the lot</span>
      </label>
      <p className="text-base text-[#2c2c2a]">On unless you turn it off. The crew’s phone location is saved when they tap Start job. Farther than 300 m from the lot (or no location) still starts, and the office sees “Started away from the lot” or “No location” on the job’s labor card and the labor report.</p>
      {msg ? <p className="text-base font-semibold text-[#2c2c2a]">{msg}</p> : null}
      <Button
        className="self-start"
        loading={busy}
        onClick={async () => {
          const changed = changedRules(loaded, s)
          if (!changed) return setMsg('Saved')
          setBusy(true)
          setMsg(null)
          const res = await fetch('/api/admin/after-photos', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changed) }).catch(() => null)
          const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string } & Partial<Rules>
          setBusy(false)
          if (!res || !res.ok) return setMsg(out.error || 'Couldn’t save')
          setLoaded(s)
          setMsg('Saved')
        }}
      >
        Save
      </Button>
    </Card>
  )
}
