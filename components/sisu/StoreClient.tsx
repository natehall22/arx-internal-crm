'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { accentFill, card, linkBtn, newRequestKey, postStore, primaryBtn, primaryFill, PrizeImage, pts, redemptionCostLabel, shortDate, StatusChip } from '@/components/sisu/store-shared'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { CountTo } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
import { PageHeader } from '@/components/ui/page-header'
import { toast } from '@/components/ui/toast'
import type { ActivityRow, CanGet, EarnContest, LedgerRow, NextPrize, Redemption, StoreItem } from '@/lib/sisu-store-db'

export { redemptionCostLabel }

export type StorePayload =
  | { available: false; message: string }
  | {
      available: true
      items: StoreItem[]
      mine: Redemption[]
      points: { balance: number; held: number; available: number; history: LedgerRow[] }
      next: NextPrize | null
      canGet?: CanGet | null
      activity?: ActivityRow[]
      earn: EarnContest[]
      earnTop?: number
      timeZone?: string
      canRunStore: boolean
      canEditItems: boolean
      waiting?: number
    }

const ACTIVITY_SHOWN = 5

/** How a request moved the rep's points, in words (display only; the amounts come from the server). */
function requestPoints(r: Redemption): string {
  if (Number(r.points) <= 0) return 'Heat win'
  if (r.status === 'requested' || r.status === 'approved') return `${pts(r.points)} held`
  if (r.status === 'handed_out') return `−${pts(r.points)}`
  return `${pts(r.points)} back`
}

/** The rep's prize store (phone first): points to spend, what they can get, how to earn, prizes, activity. */
export default function StoreClient({ initial }: { initial?: StorePayload }) {
  const [data, setData] = useState<StorePayload | null>(initial ?? null)
  const [sending, setSending] = useState<string | null>(null)
  const [allActivity, setAllActivity] = useState(false)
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

  const request = async (item: { id: string; name: string; points: number; image_url?: string | null }) => {
    if (busy.current || !data?.available) return
    busy.current = true
    try {
      const after = data.points.available - item.points
      const ok = await confirmDialog({
        title: `Request ${item.name}?`,
        description: `${pts(data.points.available)} → ${pts(after)} to spend after this. The points are held until it is delivered, and come back if it is declined.`,
        confirmLabel: `Request for ${pts(item.points)} pts`,
        stacked: true,
        confirmClassName: primaryFill,
        media: item.image_url ? <PrizeImage url={item.image_url} name={item.name} className="aspect-[4/3] w-full max-w-[240px] rounded-ui" /> : undefined,
      })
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
      if (!(await confirmDialog({ title: `Cancel your ${r.item_name} request?`, description: 'The held points come straight back.', confirmLabel: 'Cancel request', cancelLabel: 'Keep it' }))) return
      const res = await postStore({ action: 'cancel', id: r.id })
      if (res.ok) toast('Cancelled')
      else toast.error(res.error as string)
      await load()
    } finally {
      busy.current = false
    }
  }

  if (!data) return <p className="p-4 text-base text-ink">Loading…</p>
  if (!data.available) return <p className="rounded-ui border border-surface-line bg-white p-4 text-base text-ink">{data.message}</p>

  const prizes = data.items.filter((i) => i.active)
  const { points, next, earn, timeZone } = data
  const canGet = data.canGet ?? null
  const activity = data.activity ?? []
  const shownActivity = allActivity ? activity : activity.slice(0, ACTIVITY_SHOWN)

  return (
    <div className="space-y-4">
      <PageHeader
        className="pb-0"
        title="Prize store"
        actions={
          data.canEditItems ? (
            <Link href="/sisu/store/manage" className="inline-flex min-h-[44px] items-center gap-2 rounded-ui px-2 text-base font-semibold text-ink underline-offset-4 hover:underline" aria-label={data.waiting ? `Manage store, ${data.waiting} waiting` : 'Manage store'}>
              <svg aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.3 4.3c.4-1.8 3-1.8 3.4 0a1.7 1.7 0 002.6 1.1c1.6-1 3.4.8 2.4 2.4a1.7 1.7 0 001 2.6c1.8.4 1.8 3 0 3.4a1.7 1.7 0 00-1 2.6c1 1.6-.8 3.4-2.4 2.4a1.7 1.7 0 00-2.6 1c-.4 1.8-3 1.8-3.4 0a1.7 1.7 0 00-2.6-1c-1.6 1-3.4-.8-2.4-2.4a1.7 1.7 0 00-1-2.6c-1.8-.4-1.8-3 0-3.4a1.7 1.7 0 001-2.6c-1-1.6.8-3.4 2.4-2.4a1.7 1.7 0 002.6-1.1z M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
              Manage
              {!!data.waiting && <span className={`inline-flex min-w-[1.5rem] justify-center rounded-full px-1.5 text-sm font-bold ${accentFill}`}>{data.waiting}</span>} {/* ui-ok: a count bubble on the link, not a status pill */}
            </Link>
          ) : undefined
        }
      />

      <section aria-label="Your points" className="look-plain rounded-ui border border-surface-line border-l-4 border-l-theme-accent-fill bg-white p-5 shadow-sm">
        <p className="text-sm font-bold text-ink">Your points</p>
        <p className="mt-1 flex items-end gap-2 text-ink">
          <span className="text-6xl font-black leading-none tabular-nums"><CountTo value={points.available} /></span>
          <span className="pb-[0.2rem] text-lg font-semibold">to spend</span>
        </p>
        {points.held > 0 && <p className="mt-2 text-base text-ink">{pts(points.held)} held on open requests · {pts(points.balance)} total</p>}
        {canGet && (
          <div className="mt-4 flex items-center gap-3 border-t border-surface-line pt-4">
            <PrizeImage url={canGet.image_url} name={canGet.name} className="h-16 w-16 shrink-0 rounded-ui" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">You can get</p>
              <p className="break-words text-lg font-bold leading-snug text-ink">{canGet.name}</p>
            </div>
            <button type="button" disabled={sending !== null} onClick={() => request(canGet)} className={`${primaryBtn} shrink-0`}>{sending === canGet.id ? 'Sending…' : 'Request'}</button>
          </div>
        )}
        {next && (
          <div className="mt-4 flex items-center gap-3 border-t border-surface-line pt-4">
            <PrizeImage url={next.image_url} name={next.name} className="h-16 w-16 shrink-0 rounded-ui" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-base font-semibold text-ink">Next: {next.name}</p>
              <p className="text-xl font-bold tabular-nums text-ink">{pts(next.need)} to go</p>
              <FillBar share={next.pct / 100} className="mt-1 h-2" barClassName="bg-theme-accent-fill" />
            </div>
          </div>
        )}
        {!canGet && !next && prizes.some((i) => i.left !== 0) && <p className="mt-3 text-base font-semibold text-ink">You have enough for any prize here.</p>}
      </section>

      <Link href={earn.length === 1 ? `/sisu/contests/${earn[0].id}` : '/sisu/contests'} aria-label="Earn points" className={`${card} flex min-h-[56px] items-center gap-3 !py-3 text-ink`}>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-bold">Earn points</span>
          <span className="block text-base">
            {earn.length === 0
              ? 'No live contest is paying points right now. See all contests.'
              : `${earn.length === 1 ? earn[0].name : `${earn.length} contests paying points`} · up to ${pts(data.earnTop ?? 0)} pts · ends ${shortDate(earn[0].endsAt, timeZone)}`}
          </span>
        </span>
        <span aria-hidden="true" className="text-2xl">›</span>
      </Link>

      <section aria-label="Prizes">
        <h2 className="text-lg font-bold text-ink">Prizes</h2>
        {prizes.length === 0 ? (
          <div className={`${card} mt-2 text-center`}>
            <PrizeImage name="Prizes coming" className="mx-auto h-16 w-16 rounded-full" />
            <p className="mt-3 text-base font-bold text-ink">No prizes yet</p>
            <p className="text-base text-ink">Your points are saved until there are.</p>
            {data.canEditItems && <Link href="/sisu/store/manage" className={`${primaryBtn} mt-3 inline-flex items-center`}>Add the first prize</Link>}
          </div>
        ) : (
          <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {prizes.map((it) => <PrizeCard key={it.id} it={it} sending={sending} onRequest={request} />)}
          </ul>
        )}
      </section>

      <section className={card} aria-label="Activity">
        <h2 className="text-lg font-bold text-ink">Activity</h2>
        {activity.length === 0 ? (
          <p className="mt-2 text-base text-ink">Points you earn and prizes you ask for show here.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {shownActivity.map((a) =>
              a.kind === 'points' ? (
                <li key={a.id} className="flex min-h-[44px] items-center justify-between gap-3 py-3 text-base text-ink">
                  <span className="min-w-0 break-words">
                    {a.label}
                    <span className="block text-sm">{shortDate(a.at, timeZone)}</span>
                  </span>
                  <span className={`shrink-0 font-bold tabular-nums ${a.delta > 0 ? 'text-emerald-800' : 'text-red-800'}`}>{a.delta > 0 ? `+${pts(a.delta)}` : `−${pts(Math.abs(a.delta))}`}</span>
                </li>
              ) : (
                <li key={a.id} className="py-3">
                  <div className="flex items-start gap-3">
                    <PrizeImage url={a.request.image_url} name={a.request.item_name} className="h-11 w-11 shrink-0 rounded-ui" />
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 break-words text-base font-semibold text-ink">{a.request.item_name} <StatusChip status={a.request.status} /></p>
                      <p className="text-sm text-ink">Asked {shortDate(a.request.requested_at, timeZone)}</p>
                    </div>
                    <span className="shrink-0 text-base font-bold tabular-nums text-ink">{requestPoints(a.request)}</span>
                  </div>
                  {a.request.status === 'declined' && a.request.reason && <p className="mt-2 rounded-ui bg-red-50 p-2 text-sm text-red-900">{a.request.reason}</p>}
                  {a.request.status === 'requested' && <button type="button" onClick={() => cancel(a.request)} className={`${linkBtn} mt-1`}>Cancel request</button>}
                </li>
              )
            )}
          </ul>
        )}
        {activity.length > ACTIVITY_SHOWN && (
          <button type="button" onClick={() => setAllActivity(!allActivity)} className={`${linkBtn} mt-1`}>{allActivity ? 'Show less' : `See all (${activity.length})`}</button>
        )}
      </section>
    </div>
  )
}

/**
 * One prize. With a photo: a 4:3 tile. Without one: a compact full-width row (never a big empty square).
 * Can get = "You can get this" tag + Request; short = a thin bar and "N to go" (no button-shaped pill); out of stock = dimmed.
 */
function PrizeCard({ it, sending, onRequest }: { it: StoreItem; sending: string | null; onRequest: (it: StoreItem) => void }) {
  const out = it.left === 0
  const short = it.short ?? 0
  const can = !out && short === 0
  const status = out ? (
    <p className="text-base font-bold text-ink">Out of stock</p>
  ) : can ? (
    <button type="button" disabled={sending !== null} onClick={() => onRequest(it)} className={`${primaryBtn} w-full`}>{sending === it.id ? 'Sending…' : 'Request'}</button>
  ) : (
    <div>
      <p className="text-base font-semibold tabular-nums text-ink">{pts(short)} to go</p>
      <FillBar share={(it.pct ?? 0) / 100} className="mt-1 h-1.5" barClassName="bg-theme-accent-fill" />
    </div>
  )
  const tag = can ? <span className={`rounded-ui px-2 py-0.5 text-sm font-bold ${accentFill}`}>You can get this</span> : null /* ui-ok: one accent tag, not a status pill */
  const meta = (
    <p className="text-base font-semibold tabular-nums text-ink">
      {pts(it.points)} pts
      {!out && it.left != null && it.left <= 5 ? <span className="font-bold"> · {it.left} left</span> : null}
    </p>
  )
  if (!it.image_url) {
    return (
      <li className={`${card} col-span-2 flex items-center gap-3 self-start !p-3 sm:col-span-1`}>
        <PrizeImage name={it.name} className="h-[72px] w-[72px] shrink-0 rounded-ui" />
        <div className="min-w-0 flex-1 space-y-1">
          {tag}
          <p className="break-words text-base font-bold leading-snug text-ink">{it.name}</p>
          {meta}
          {status}
        </div>
      </li>
    )
  }
  return (
    <li className="look-card look-plain relative flex min-w-0 flex-col overflow-hidden rounded-ui border border-surface-line bg-white shadow-sm">
      <PrizeImage url={it.image_url} name={it.name} dim={out} className="aspect-[4/3] w-full" />
      {tag && <span className="absolute left-2 top-2">{tag}</span>}
      <div className="flex flex-1 flex-col gap-1 p-3">
        <p className="break-words text-base font-bold leading-snug text-ink">{it.name}</p>
        {meta}
        <div className="mt-auto pt-1">{status}</div>
      </div>
    </li>
  )
}
