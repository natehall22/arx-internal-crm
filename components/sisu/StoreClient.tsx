'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { CountTo } from '@/components/ui/count-to'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { toast } from '@/components/ui/toast'
import type { Redemption, StoreItem } from '@/lib/sisu-store-db'

export type StorePayload =
  | { available: false; message: string }
  | {
      available: true
      items: StoreItem[]
      mine: Redemption[]
      points: { balance: number; held: number; available: number; history: Array<{ delta: number; reason: string; created_at: string }> }
      queue: Array<Redemption & { who: string }>
      canRunStore: boolean
      canEditItems: boolean
    }

const STATUS: Record<string, string> = { requested: 'Waiting for the owner', approved: 'Approved — to hand out', handed_out: 'Handed out', declined: 'Declined', cancelled: 'Cancelled' }
const input = 'mt-1 block min-h-[44px] w-full rounded-ui border border-surface-line bg-white px-3 text-base text-ink'

/** What a request cost: its points, or "Heat win" for a prize won in a heat (no points; lib/sisu-heat-prize.ts). */
export function redemptionCostLabel(points: number | string): string {
  const n = Number(points) || 0
  return n > 0 ? `${n} pts` : 'Heat win'
}

/** The prize store (phone first): points to spend, prizes, my requests; the owner approves and hands out here too. */
export default function StoreClient({ initial }: { initial?: StorePayload }) {
  const [data, setData] = useState<StorePayload | null>(initial ?? null)
  const busy = useRef(false)
  const load = useCallback(async () => {
    const res = await fetch('/api/sisu/store', { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (res.ok) setData(json)
    else toast.error(json.error || 'Could not load the store')
  }, [])
  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])

  const post = async (body: Record<string, unknown>, done: string) => {
    if (busy.current) return
    busy.current = true
    try {
      const res = await fetch('/api/sisu/store', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) return toast.error(json.error || 'Not done')
      toast(done)
      await load()
    } finally {
      busy.current = false
    }
  }

  if (!data) return <p className="p-4 text-base text-ink-muted">Loading…</p>
  if (!data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>

  return (
    <div className="space-y-4">
      <PageHeader className="pb-0" title="Prize store" subtitle="Points come from placing in contests." />
      <Card className="p-4">
        <p className="text-base text-ink">
          <span className="text-3xl font-black tabular-nums text-ink"><CountTo value={data.points.available} /></span> points to spend
        </p>
        {data.points.held > 0 && <p className="text-sm text-ink-muted">{data.points.held} on requests waiting · {data.points.balance} total</p>}
      </Card>

      <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Prizes">
        <h2 className="text-lg font-bold text-ink">Prizes</h2>
        {data.items.length === 0 ? (
          <p className="mt-2 text-base text-ink-muted">No prizes in the store yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {data.items.map((it) => (
              <li key={it.id} className="flex min-h-[44px] flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 break-words text-base font-semibold text-ink">{it.name}{!it.active ? ' (hidden)' : ''}</span>
                <span className="text-base tabular-nums text-ink">{it.points} pts</span>
                {it.active && (
                  <button type="button" disabled={data.points.available < it.points} onClick={() => post({ action: 'request', itemId: it.id }, 'Request sent')} className="look-btn-primary min-h-[44px] rounded-ui bg-brand-700 px-4 text-base font-semibold text-white disabled:bg-gray-200 disabled:text-ink">
                    Get it
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {data.canEditItems && <ItemEditor onSave={(b) => post({ action: 'save_item', ...b }, 'Saved')} />}
      </section>

      {data.canRunStore && (
        <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Requests waiting">
          <h2 className="text-lg font-bold text-ink">Requests waiting</h2>
          {data.queue.length === 0 ? (
            <p className="mt-2 text-base text-ink-muted">Nothing waiting.</p>
          ) : (
            <ul className="mt-2 divide-y divide-surface-line">
              {data.queue.map((r) => (
                <li key={r.id} className="space-y-2 py-3">
                  <p className="break-words text-base text-ink"><span className="font-semibold">{r.who}</span> · {r.item_name} · {redemptionCostLabel(r.points)}</p>
                  <p className="text-sm text-ink-muted">{STATUS[r.status]}</p>
                  <div className="flex flex-wrap gap-2">
                    {r.status === 'requested' && <button type="button" onClick={() => post({ action: 'approve', id: r.id }, 'Approved')} className="look-btn-primary min-h-[44px] rounded-ui bg-brand-700 px-4 text-base font-semibold text-white">Approve</button>}
                    {r.status === 'approved' && <Button onClick={() => post({ action: 'hand_out', id: r.id }, r.points > 0 ? 'Handed out · points taken off' : 'Handed out')}>Handed out</Button>}
                    <button type="button" onClick={() => post({ action: 'decline', id: r.id }, 'Declined')} className="look-btn-secondary min-h-[44px] rounded-ui border border-surface-line bg-white px-4 text-base font-semibold text-ink">Decline</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="My requests">
        <h2 className="text-lg font-bold text-ink">My requests</h2>
        {data.mine.length === 0 ? (
          <p className="mt-2 text-base text-ink-muted">None yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {data.mine.map((r) => (
              <li key={r.id} className="flex min-h-[44px] flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 break-words text-base text-ink">{r.item_name} · {redemptionCostLabel(r.points)}</span>
                <span className="text-sm text-ink-muted">{STATUS[r.status]}</span>
                {r.status === 'requested' && <button type="button" onClick={() => post({ action: 'cancel', id: r.id }, 'Cancelled')} className="look-btn-secondary min-h-[44px] rounded-ui border border-surface-line bg-white px-3 text-base font-semibold text-ink">Cancel</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.points.history.length > 0 && (
        <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Points history">
          <h2 className="text-lg font-bold text-ink">Points history</h2>
          <ul className="mt-2 divide-y divide-surface-line">
            {data.points.history.map((h, i) => (
              <li key={i} className="flex min-h-[44px] items-center justify-between gap-2 py-2 text-base text-ink">
                <span className="min-w-0 break-words">{h.reason}</span>
                <span className={`shrink-0 font-bold tabular-nums ${h.delta > 0 ? 'text-emerald-800' : 'text-red-800'}`}>{h.delta > 0 ? `+${h.delta}` : h.delta}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function ItemEditor({ onSave }: { onSave: (b: { name: string; points: number }) => void }) {
  const [name, setName] = useState('')
  const [points, setPoints] = useState('')
  return (
    <div className="mt-3 grid grid-cols-1 gap-2 rounded-ui border border-dashed border-surface-line p-3 sm:grid-cols-3">
      <label className="text-sm font-semibold text-ink sm:col-span-2">
        New prize
        <input className={input} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Yeti cup" />
      </label>
      <label className="text-sm font-semibold text-ink">
        Points
        <input className={input} inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value)} />
      </label>
      <button type="button" onClick={() => { onSave({ name, points: Number(points) }); setName(''); setPoints('') }} className="look-btn-secondary min-h-[44px] rounded-ui border border-brand-700 bg-white px-4 text-base font-semibold text-brand-800 sm:col-span-3">
        Add to store
      </button>
    </div>
  )
}
