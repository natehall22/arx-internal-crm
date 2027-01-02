'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import EarnPointsBox from '@/components/sisu/EarnPointsBox'
import { PrizeArt, sisuCard } from '@/components/sisu/look/pieces'
import { Sweeps } from '@/components/sisu/look/sweeps'
import { accentFill, linkBtn, newRequestKey, postStore, primaryBtn, PrizeImage, pts, redemptionCostLabel, shortDate, slotChip, StatusChip } from '@/components/sisu/store-shared'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { CountTo } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
import { toast } from '@/components/ui/toast'
import { chasedPrize, readChase, writeChase } from '@/lib/sisu-chase'
import type { EarnInfo } from '@/lib/sisu-work-points-db'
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
      work?: EarnInfo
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
  const [picked, setPicked] = useState<string | null>(null)
  const busy = useRef(false)
  const mineRef = useRef<HTMLElement>(null)
  useEffect(() => setPicked(readChase()), [])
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
        emphasis: `${pts(data.points.available)} → ${pts(after)} to spend after this`,
        description: 'The points are held until it is delivered, and come back if it is declined.',
        confirmLabel: `Request for ${pts(item.points)} pts`,
        stacked: true,
        media: item.image_url ? <PrizeImage url={item.image_url} name={item.name} className="mx-auto aspect-video w-full rounded-ui" /> : undefined,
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
  const mine = chasedPrize(prizes, picked, data.canGet?.id, next?.id)
  const others = prizes.filter((p) => p.id !== mine?.id)
  const have = Math.max(0, points.available)
  const chase = (id: string) => {
    setPicked(id)
    writeChase(id)
    mineRef.current?.scrollIntoView?.({ block: 'nearest' })
  }
  const activity = data.activity ?? []
  const shownActivity = allActivity ? activity : activity.slice(0, ACTIVITY_SHOWN)

  return (
    <div className="space-y-4">
      <div>
      <section ref={mineRef} aria-label="My prize" className="sisu-panel sisu-deep relative isolate scroll-mt-4 overflow-hidden rounded-card p-4 pb-8 shadow-card sm:p-8 sm:pb-10">
        <Sweeps className="top-32 h-80" />
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">Prize store</h1> {/* ui-ok: the title sits on the dark panel, where PageHeader cannot go */}
          {data.canEditItems ? (
            <Link href="/sisu/store/manage" className="sisu-glass inline-flex min-h-[44px] items-center gap-2 rounded-full px-4 text-base font-semibold" aria-label={data.waiting ? `Manage store, ${data.waiting} waiting` : 'Manage store'}>
              Manage
              {!!data.waiting && <span className={`inline-flex min-w-[1.5rem] justify-center rounded-full px-1.5 text-sm font-bold ${accentFill}`}>{data.waiting}</span>} {/* ui-ok: a count bubble on the link, not a status pill */}
            </Link>
          ) : null}
        </div>
        <div className="mx-auto flex max-w-md flex-col items-center text-center">
          <section aria-label="Your points" className="mt-1">
            <p className="text-base">
              <span className="text-xl font-bold tabular-nums"><CountTo value={have} /></span> points to spend
            </p>
            {points.held > 0 && <p className="text-sm">{pts(points.held)} held on open requests · {pts(points.balance)} total</p>}
          </section>
          {mine ? <MyPrize it={mine} have={have} sending={sending} onRequest={request} /> : <p className="mt-6 text-2xl font-extrabold">No prizes yet</p>}
        </div>
      </section>
      <section aria-label="Prizes" className="sisu-cream keep-light relative -mt-4 rounded-card p-4">
        {prizes.length === 0 ? (
          <div className="flex flex-col items-center py-4 text-center">
            <p className="text-base">Your points are saved until there are prizes.</p>
            {data.canEditItems && <Link href="/sisu/store/manage" className={`${primaryBtn} mt-3 inline-flex items-center`}>Add the first prize</Link>}
          </div>
        ) : others.length ? (
          <>
            <h2 className="text-xl font-extrabold">More prizes</h2>
            <p className="text-sm">Tap one to make it your prize.</p>
            <ul className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {others.map((it) => <PrizeTile key={it.id} it={it} onPick={chase} />)}
            </ul>
          </>
        ) : (
          <p className="text-base">That is the only prize so far.</p>
        )}
      </section>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <div className="space-y-4">
      <section id="activity" className={`${sisuCard} scroll-mt-4 p-4`} aria-label="Activity">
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

      <EarnPointsBox work={data.work} earn={earn} earnTop={data.earnTop} timeZone={timeZone} />
      </div>
      </div>
    </div>
  )
}

/**
 * The prize being chased, large: photo (or a quiet dark tile with its name), "760 of 4,000 points", one slim bar, and the
 * one Request button on the page, only when it can be asked for.
 */
function MyPrize({ it, have, sending, onRequest }: { it: StoreItem; have: number; sending: string | null; onRequest: (it: StoreItem) => void }) {
  const out = it.left === 0
  const short = it.short ?? 0
  return (
    <>
      <p className="mt-4 text-3xl font-extrabold tracking-tight">My prize</p>
      <h2 className="sisu-gold-num max-w-full break-words text-4xl font-extrabold leading-tight tracking-tight">{it.name}</h2>
      <PrizeArt url={it.image_url} name={it.name} dim={out} fade className="mt-4 aspect-square w-full max-w-[17rem] rounded-card" />
      <div className="mt-4 w-full">
        <p className="text-left text-xl font-semibold">
          <span className="sisu-gold-num text-4xl font-extrabold tabular-nums"><CountTo value={Math.min(have, it.points)} /></span> of {pts(it.points)} points
        </p>
        <FillBar share={it.points > 0 ? have / it.points : 1} className="sisu-track mt-2 h-2.5" barClassName="sisu-bar" />
        {!out && it.left != null && it.left <= 5 ? <p className="mt-2 text-base font-semibold">{it.left} left</p> : null}
        <div className="mt-3">
          {it.myOpen ? (
            <a href="#activity" className={slotChip}>{it.myOpen === 'approved' ? 'Approved' : 'Requested'}</a>
          ) : out ? (
            <p className={slotChip}>Out of stock</p>
          ) : short === 0 ? (
            <button type="button" disabled={sending !== null} onClick={() => onRequest(it)} className="sisu-tab-on min-h-[52px] w-full rounded-full text-xl font-extrabold">{sending === it.id ? 'Sending…' : 'Request'}</button>
          ) : (
            <p className="text-base font-semibold tabular-nums">{pts(short)} to go</p>
          )}
        </div>
      </div>
    </>
  )
}

/** One of the other prizes: its picture, name and where you stand. Tapping it makes it "My prize". */
function PrizeTile({ it, onPick }: { it: StoreItem; onPick: (id: string) => void }) {
  const out = it.left === 0
  const short = it.short ?? 0
  const state = it.myOpen ? (it.myOpen === 'approved' ? 'Approved' : 'Requested') : out ? 'Out of stock' : short === 0 ? 'You can get it' : `${pts(short)} to go`
  return (
    <li className="min-w-0">
      <button type="button" onClick={() => onPick(it.id)} className="block w-full rounded-ui text-center">
        <PrizeArt url={it.image_url} name={it.name} dim={out} className="aspect-square w-full rounded-ui" />
        <span className="mt-1 block break-words text-base font-bold leading-snug">{it.name}</span>
        <span className="block text-sm tabular-nums">{pts(it.points)} pts</span>
        <span className="block text-sm font-semibold">{state}</span>
      </button>
    </li>
  )
}
