'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { card, newRequestKey, postStore, primaryBtn, PrizeImage, pts, redemptionCostLabel, secondaryBtn, shortDate, StatusChip } from '@/components/sisu/store-shared'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { CountTo } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
import { PageHeader } from '@/components/ui/page-header'
import { toast } from '@/components/ui/toast'
import type { EarnContest, LedgerRow, NextPrize, Redemption, StoreItem } from '@/lib/sisu-store-db'

export { redemptionCostLabel }

export type StorePayload =
  | { available: false; message: string }
  | {
      available: true
      items: StoreItem[]
      mine: Redemption[]
      points: { balance: number; held: number; available: number; history: LedgerRow[] }
      next: NextPrize | null
      earn: EarnContest[]
      timeZone?: string
      canRunStore: boolean
      canEditItems: boolean
      waiting?: number
    }

/** The rep's prize store (phone first): points to spend, the next prize, prizes, how to earn, my requests. */
export default function StoreClient({ initial }: { initial?: StorePayload }) {
  const [data, setData] = useState<StorePayload | null>(initial ?? null)
  const [sending, setSending] = useState<string | null>(null)
  const busy = useRef(false)
  const keys = useRef(new Map<string, string>())
  const load = useCallback(async () => {
    const res = await fetch('/api/sisu/store', { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (res.ok) setData(json)
    else toast.error(json.error || 'Could not load the store')
  }, [])
  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])

  const request = async (item: StoreItem) => {
    if (busy.current) return
    busy.current = true
    try {
      const ok = await confirmDialog({ title: `Request ${item.name}?`, description: `${pts(item.points)} points are held now. You get them back if it is declined.`, confirmLabel: 'Request' })
      if (!ok) return
      setSending(item.id)
      const key = keys.current.get(item.id) ?? newRequestKey()
      keys.current.set(item.id, key)
      const r = await postStore({ action: 'request', itemId: item.id, requestKey: key })
      if (!r.lost) keys.current.delete(item.id)
      if (r.ok) toast('Request sent')
      else toast.error(r.error as string)
      await load()
    } finally {
      busy.current = false
      setSending(null)
    }
  }

  const cancel = async (r: Redemption) => {
    if (busy.current) return
    busy.current = true
    try {
      if (!(await confirmDialog({ title: `Cancel your ${r.item_name} request?`, confirmLabel: 'Cancel request', cancelLabel: 'Keep it' }))) return
      const res = await postStore({ action: 'cancel', id: r.id })
      if (res.ok) toast('Cancelled')
      else toast.error(res.error as string)
      await load()
    } finally {
      busy.current = false
    }
  }

  if (!data) return <p className="p-4 text-base text-ink">Loading…</p>
  if (!data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>

  const prizes = data.items.filter((i) => i.active)
  const { points, next, earn, timeZone } = data

  return (
    <div className="space-y-4">
      <PageHeader
        className="pb-0"
        title="Prize store"
        actions={
          data.canEditItems ? (
            <Link href="/sisu/store/manage" className={`${secondaryBtn} inline-flex items-center gap-2`}>
              Manage store
              {!!data.waiting && <span className="inline-flex min-w-[1.5rem] justify-center rounded-full bg-amber-200 px-1.5 text-sm font-bold text-amber-950">{data.waiting}</span>} {/* ui-ok: a count bubble on the button, not a status pill */}
            </Link>
          ) : undefined
        }
      />

      <section aria-label="Your points" className="overflow-hidden rounded-ui border-2 border-amber-300 bg-gradient-to-br from-amber-50 via-white to-amber-100 p-5 shadow-sm">
        <p className="text-sm font-bold text-ink">Your points</p>
        <p className="mt-1 flex items-baseline gap-2 text-ink">
          <span className="text-6xl font-black leading-none tabular-nums"><CountTo value={points.available} /></span>
          <span className="text-base font-semibold">to spend</span>
        </p>
        {points.held > 0 && <p className="mt-2 text-sm text-ink">{pts(points.held)} held on open requests · {pts(points.balance)} total</p>}
        {next ? (
          <div className="mt-4 flex items-center gap-3 rounded-ui border border-amber-200 bg-white p-3"> {/* ui-ok: an inset inside the points panel, not a card */}
            <PrizeImage url={next.image_url} name={next.name} className="h-16 w-16 shrink-0 rounded-ui" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-base font-bold text-ink">Next: {next.name}</p>
              <FillBar share={next.pct / 100} className="mt-2" barClassName="bg-amber-500" />
              <p className="mt-1 text-sm font-semibold text-ink">{pts(next.need)} more to go · {next.pct}%</p>
            </div>
          </div>
        ) : prizes.some((i) => i.left !== 0) ? (
          <p className="mt-3 text-base font-semibold text-ink">You have enough for any prize here.</p>
        ) : null}
      </section>

      <section aria-label="Prizes">
        <h2 className="text-lg font-bold text-ink">Prizes</h2>
        {prizes.length === 0 ? (
          <div className={`${card} mt-2 text-center`}>
            <PrizeImage name="Prizes coming" className="mx-auto h-20 w-20 rounded-full" />
            <p className="mt-3 text-base font-bold text-ink">No prizes yet</p>
            <p className="text-base text-ink">Your points are saved until there are.</p>
            {data.canEditItems && <Link href="/sisu/store/manage" className={`${primaryBtn} mt-3 inline-flex items-center`}>Add the first prize</Link>}
          </div>
        ) : (
          <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {prizes.map((it) => {
              const out = it.left === 0
              const short = it.short ?? 0
              return (
                <li key={it.id} className="look-card flex min-w-0 flex-col overflow-hidden rounded-ui border border-surface-line bg-white shadow-sm">
                  <PrizeImage url={it.image_url} name={it.name} className="aspect-square w-full" />
                  <div className="flex flex-1 flex-col gap-1 p-3">
                    <p className="break-words text-base font-bold leading-snug text-ink">{it.name}</p>
                    <p className="text-base font-semibold tabular-nums text-ink">{pts(it.points)} pts</p>
                    {!out && it.left != null && it.left <= 5 && <p className="text-sm font-semibold text-amber-900">{it.left} left</p>}
                    <button type="button" disabled={out || short > 0 || sending !== null} onClick={() => request(it)} className={`${primaryBtn} mt-auto w-full !px-1`}>
                      {out ? 'Out of stock' : short > 0 ? `Need ${pts(short)} more` : sending === it.id ? 'Sending…' : 'Request'}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className={card} aria-label="Earn points">
        <h2 className="text-lg font-bold text-ink">Earn points</h2>
        {earn.length === 0 ? (
          <p className="mt-2 text-base text-ink">Points come from placing in contests. None of yours is paying points right now.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {earn.map((c) => (
              <li key={c.id}>
                <Link href={`/sisu/contests/${c.id}`} className="flex min-h-[44px] items-center gap-3 py-3 text-ink">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-base font-bold">{c.name}</span>
                    <span className="block text-sm">{c.metricLabel} · {c.upcoming ? `starts ${shortDate(c.startsAt, timeZone)}` : `ends ${shortDate(c.endsAt, timeZone)}`}</span>
                    <span className="block text-sm font-semibold">{c.places.map((p) => `${p.place} ${pts(p.points)} pts`).join(' · ')}</span>
                  </span>
                  <span aria-hidden="true" className="text-xl">›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href="/sisu/contests" className={`${secondaryBtn} mt-2 inline-flex items-center`}>All contests</Link>
      </section>

      <section className={card} aria-label="My requests">
        <h2 className="text-lg font-bold text-ink">My requests</h2>
        {data.mine.length === 0 ? (
          <p className="mt-2 text-base text-ink">Nothing requested yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {data.mine.map((r) => (
              <li key={r.id} className="py-3">
                <div className="flex items-start gap-3">
                  <PrizeImage url={r.image_url} name={r.item_name} className="h-11 w-11 shrink-0 rounded-ui" />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-base font-semibold text-ink">{r.item_name}</p>
                    <p className="text-sm text-ink">{redemptionCostLabel(r.points)} · {shortDate(r.requested_at, timeZone)}</p>
                  </div>
                  <StatusChip status={r.status} />
                </div>
                {r.status === 'declined' && r.reason && <p className="mt-2 rounded-ui bg-red-50 p-2 text-sm text-red-900">{r.reason}</p>}
                {r.status === 'requested' && <button type="button" onClick={() => cancel(r)} className={`${secondaryBtn} mt-2`}>Cancel request</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {points.history.length > 0 && (
        <section className={card} aria-label="Points history">
          <h2 className="text-lg font-bold text-ink">Points history</h2>
          <ul className="mt-2 divide-y divide-surface-line">
            {points.history.map((h, i) => (
              <li key={i} className="flex min-h-[44px] items-center justify-between gap-2 py-2 text-base text-ink">
                <span className="min-w-0 break-words">
                  {h.reason}
                  <span className="block text-sm">{shortDate(h.created_at, timeZone)}</span>
                </span>
                <span className={`shrink-0 font-bold tabular-nums ${h.delta > 0 ? 'text-emerald-800' : 'text-red-800'}`}>{h.delta > 0 ? `+${pts(h.delta)}` : pts(h.delta)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
