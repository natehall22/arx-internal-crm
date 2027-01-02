'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { card, input, keyFor, linkBtn, plainHeader, postStore, primaryBtn, PrizeImage, pts, redemptionCostLabel, secondaryBtn, shortDate, slotChip, StatusChip } from '@/components/sisu/store-shared'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { FillBar } from '@/components/ui/fill-bar'
import { PageHeader } from '@/components/ui/page-header'
import { PHOTOS_NOT_READY } from '@/lib/photos-copy'
import { ACCEPT_WITH_HEIC, PhotoField, readyPhoto } from '@/components/ui/photo-field'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import type { Redemption, StoreItem } from '@/lib/sisu-store-db'

type Row = Redemption & { who: string }
export type ManagePayload =
  | { available: false; message: string }
  | {
      available: true
      items: StoreItem[]
      /** Requests that need the owner (server count; the rep page's Manage badge shows the same number). */
      toDo?: number
      queue: Row[]
      recent: Row[]
      people: Array<{ id: string; name: string; balance: number; available: number }>
      history: Array<{ id: string; who: string; delta: number; reason: string; created_at: string }>
      budget: { budgetCents: number | null; approvedCents: number; waitingCents: number; month: string } | null
      timeZone: string
      canRunStore: boolean
      extrasReady: boolean
      /** false = the photo update (202612311100) is not applied: no photo control. */
      photosReady?: boolean
    }

/** Sends one change, says what happened, reloads. True when it was saved. */
type Send = (body: Record<string, unknown>, done: string) => Promise<{ ok: boolean; lost?: boolean; id?: string }>

/** Tabs: every label dark ink; the selected one is bold with an underline in the company's main color. Radix moves focus and selection together, so that underline is the focus mark (no box after a tap). */
const TAB = 'text-base font-medium text-ink focus:outline-none focus-visible:ring-0 data-[state=active]:border-theme-primary data-[state=active]:font-bold'

const dollars = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
const centsText = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2).replace(/\.00$/, ''))

/** Manage store (owner / admin): requests, prizes, points. Separate from what reps see. */
export default function StoreManageClient({ initial, initialTab = 'requests' }: { initial?: ManagePayload; initialTab?: 'requests' | 'prizes' | 'points' }) {
  const [data, setData] = useState<ManagePayload | null>(initial ?? null)
  const busy = useRef(false)
  const load = useCallback(async () => {
    const res = await fetch('/api/sisu/store?view=manage', { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (res.ok) setData(json)
    else toast.error(json.error || 'Could not load the store')
  }, [])
  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])

  const send: Send = async (body, done) => {
    if (busy.current) return { ok: false }
    busy.current = true
    try {
      const r = await postStore(body)
      if (r.ok) toast(done)
      else toast.error(r.error as string)
      await load()
      return r
    } finally {
      busy.current = false
    }
  }

  if (!data) return <p className="p-4 text-base text-ink">Loading…</p>
  if (!data.available) return <p className="rounded-ui border border-surface-line bg-white p-4 text-base text-ink">{data.message}</p>

  const toDo = data.toDo ?? data.queue.length
  return (
    <div className="space-y-4">
      <PageHeader className={plainHeader} title="Manage store" />
      <Tabs defaultValue={initialTab}>
        <TabsList>
          <TabsTrigger value="requests" className={TAB}>Requests{toDo ? ` (${toDo})` : ''}</TabsTrigger>
          <TabsTrigger value="prizes" className={TAB}>Prizes</TabsTrigger>
          <TabsTrigger value="points" className={TAB}>Points</TabsTrigger>
        </TabsList>
        <TabsContent value="requests" className="space-y-4 pt-4">
          <Requests data={data} send={send} />
        </TabsContent>
        <TabsContent value="prizes" className="space-y-4 pt-4">
          <Prizes data={data} send={send} reload={load} />
        </TabsContent>
        <TabsContent value="points" className="space-y-4 pt-4">
          <Points data={data} send={send} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

type Ready = Extract<ManagePayload, { available: true }>

function Requests({ data, send }: { data: Ready; send: Send }) {
  const [declining, setDeclining] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  // Free points after their own holds (from the server's one balance reader), so the approver sees context.
  const free = new Map(data.people.map((p) => [p.id, p.available]))
  // What needs doing, in order: approve the waiting ones (oldest first), then hand out the approved ones.
  const groups = [
    { title: 'To approve', rows: data.queue.filter((r) => r.status === 'requested') },
    { title: 'To deliver', rows: data.queue.filter((r) => r.status === 'approved') },
  ]
  return (
    <>
      {data.queue.length === 0 && (
        <section className={card} aria-label="Requests waiting">
          <h2 className="text-lg font-bold text-ink">Requests</h2>
          <p className="mt-2 text-base text-ink">All caught up.</p>
        </section>
      )}
      {groups.map((g) => g.rows.length > 0 && (
        <section key={g.title} className={card} aria-label={g.title}>
          <h2 className="text-lg font-bold text-ink">{g.title} ({g.rows.length})</h2>
          {!data.canRunStore && <p className="mt-1 text-sm text-ink">The owner approves and delivers requests.</p>}
          <ul className="mt-2 divide-y divide-surface-line">
            {g.rows.map((r) => (
              <li key={r.id} data-fix="sisu:sisu-requests" className="space-y-3 py-3">
                <p className="break-words text-base font-bold text-ink">{r.who}</p>
                <div className="flex items-center gap-3">
                  <PrizeImage url={r.image_url} name={r.item_name} className="h-14 w-14 shrink-0 rounded-ui" />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-base text-ink"><span className="font-semibold">{r.item_name}</span> · {redemptionCostLabel(r.points)}</p>
                    <p className="text-sm text-ink">
                      Asked {shortDate(r.requested_at, data.timeZone)}
                      {free.has(r.user_id) ? ` · has ${pts(free.get(r.user_id) as number)} free` : ''}
                    </p>
                  </div>
                </div>
                {data.canRunStore && declining !== r.id && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {r.status === 'requested' && <button type="button" onClick={() => send({ action: 'approve', id: r.id }, 'Approved')} className={`${primaryBtn} w-full sm:w-auto sm:min-w-[12rem]`}>Approve</button>}
                    {r.status === 'approved' && <button type="button" onClick={() => send({ action: 'hand_out', id: r.id }, r.points > 0 ? 'Delivered · points taken off' : 'Delivered')} className={`${primaryBtn} w-full sm:w-auto sm:min-w-[12rem]`}>Mark delivered</button>}
                    <button type="button" onClick={() => { setDeclining(r.id); setReason('') }} className={linkBtn}>Decline</button>
                  </div>
                )}
                {declining === r.id && (
                  <form
                    className="space-y-2"
                    onSubmit={async (e) => {
                      e.preventDefault()
                      if ((await send({ action: 'decline', id: r.id, reason }, 'Declined · points returned')).ok) setDeclining(null)
                    }}
                  >
                    <label className="block text-sm font-semibold text-ink">
                      Why? {r.who} will see this.
                      <input className={input} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} autoFocus />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button type="submit" disabled={!reason.trim()} className={`${primaryBtn} flex-1`}>Decline request</button>
                      <button type="button" onClick={() => setDeclining(null)} className={linkBtn}>Back</button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data.recent.length > 0 && (
        <section className={card} aria-label="Recent requests">
          <h2 className="text-lg font-bold text-ink">Recent</h2>
          <ul className="mt-2 divide-y divide-surface-line">
            {data.recent.map((r) => (
              <li key={r.id} className="flex items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-base text-ink"><span className="font-semibold">{r.who}</span> · {r.item_name} · {redemptionCostLabel(r.points)}</p>
                  <p className="text-sm text-ink">{shortDate(r.handed_out_at ?? r.decided_at ?? r.requested_at, data.timeZone)}{r.reason ? ` · ${r.reason}` : ''}</p>
                </div>
                <StatusChip status={r.status} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Prizes({ data, send, reload }: { data: Ready; send: Send; reload: () => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null)
  const [showRetired, setShowRetired] = useState(false)
  const active = data.items.filter((i) => i.active)
  const retired = data.items.filter((i) => !i.active)
  const money = data.budget !== null
  const row = (it: StoreItem) => (
    <li key={it.id} className="py-3">
      <div className="flex items-center gap-3">
        <PrizeImage url={it.image_url} name={it.name} dim={it.active && it.left === 0} className="h-14 w-14 shrink-0 rounded-ui" />
        <div className="min-w-0 flex-1">
          <p className="break-words text-base font-bold text-ink">{it.name}</p>
          <p className="text-sm text-ink">
            {pts(it.points)} pts
            {it.left != null && it.left > 0 ? ` · ${it.left} left` : ''}
            {it.cost_cents != null ? ` · ${dollars(it.cost_cents)}` : ''}
          </p>
          {it.active && it.left === 0 && <p className={cn(slotChip, 'mt-1 inline-flex min-h-0 w-auto border py-0.5 text-sm')}>Out of stock</p>}
        </div>
        <button type="button" aria-label={`Edit ${it.name}`} onClick={() => setOpen(open === it.id ? null : it.id)} className={secondaryBtn}>{open === it.id ? 'Close' : 'Edit'}</button>
      </div>
      {open === it.id && <PrizeForm item={it} extras={data.extrasReady} photos={data.photosReady !== false} money={money} send={send} reload={reload} onDone={() => setOpen(null)} />}
    </li>
  )
  return (
    <>
      {!data.extrasReady && <p className="rounded-ui border border-surface-line bg-white p-3 text-base text-ink">Photos, stock limits, costs and point adjustments turn on after one database update that is waiting for the owner to approve.</p>}
      {data.extrasReady && data.photosReady === false && <p className="rounded-ui border border-surface-line bg-white p-3 text-base text-ink">{PHOTOS_NOT_READY}</p>}
      {data.budget && <Budget budget={data.budget} send={send} />}
      {open === 'new' ? (
        <PrizeForm extras={data.extrasReady} photos={data.photosReady !== false} money={money} send={send} reload={reload} onDone={() => setOpen(null)} />
      ) : (
        <button type="button" onClick={() => setOpen('new')} className={`${primaryBtn} w-full`}>+ New prize</button>
      )}
      <section className={card} aria-label="Prizes in the store">
        <h2 className="text-lg font-bold text-ink">In the store ({active.length})</h2>
        {active.length === 0 && <p className="mt-2 text-base text-ink">No prizes yet. Add one and your reps see it right away.</p>}
        <ul className="mt-2 divide-y divide-surface-line">{active.map(row)}</ul>
      </section>
      {retired.length > 0 && (
        <section className={card} aria-label="Retired prizes">
          <button type="button" aria-expanded={showRetired} aria-controls="retired-prizes" onClick={() => setShowRetired(!showRetired)} className="flex min-h-[44px] w-full items-center justify-between gap-2 text-left text-lg font-bold text-ink">
            Retired ({retired.length})
            <svg aria-hidden="true" className={`h-5 w-5 shrink-0 transition-transform ${showRetired ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 9l6 6 6-6" /></svg>
          </button>
          {showRetired && <ul id="retired-prizes" className="mt-2 divide-y divide-surface-line">{retired.map(row)}</ul>}
        </section>
      )}
    </>
  )
}

/** Add or edit one prize. A new prize's photo is picked here and uploaded right after the prize exists. */
function PrizeForm({ item, extras, photos, money, send, reload, onDone }: { item?: StoreItem; extras: boolean; photos: boolean; money: boolean; send: Send; reload: () => Promise<void>; onDone: () => void }) {
  const [name, setName] = useState(item?.name ?? '')
  const [points, setPoints] = useState(item ? String(item.points) : '')
  const [left, setLeft] = useState(item?.left != null ? String(item.left) : '')
  const [cost, setCost] = useState(centsText(item?.cost_cents))
  const [photo, setPhoto] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const armed = useRef(false)

  const pick = (files: File[]) => {
    const f = files[0]
    if (!f) return
    setPhoto(f)
    setPreview(typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : null)
  }
  const body = (active: boolean) => ({
    action: 'save_item',
    ...(item ? { id: item.id } : {}),
    name,
    points: Number(points),
    active,
    // Unchanged fields are not sent, so editing a name never resets the stock count.
    ...(extras && left !== (item?.left != null ? String(item.left) : '') ? { left } : {}),
    ...(money && cost !== centsText(item?.cost_cents) ? { cost } : {}),
  })

  const save = async (active: boolean, done: string) => {
    if (armed.current) return
    armed.current = true
    setSaving(true)
    try {
      const r = await send(body(active), done)
      if (!r.ok) return
      if (photo && r.id) {
        // The prize is saved by now, so whatever happens to its photo is said, and the form still closes (a second save would add the prize twice).
        try {
          const form = new FormData()
          form.append('file', await readyPhoto(photo))
          const res = await fetch(`/api/sisu/store/items/${r.id}/image`, { method: 'POST', body: form })
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error)
        } catch (e) {
          toast.error(`The prize was saved, but not its photo. ${e instanceof Error ? e.message : ''}`.trim())
        }
        await reload()
      }
      onDone()
    } finally {
      armed.current = false
      setSaving(false)
    }
  }

  return (
    <form
      className={item ? 'mt-3 space-y-3' : `${card} space-y-3`}
      onSubmit={(e) => {
        e.preventDefault()
        void save(item ? item.active : true, item ? 'Saved' : 'Prize added')
      }}
    >
      {!item && <h2 className="text-lg font-bold text-ink">New prize</h2>}
      {photos &&
        (item ? (
          <PhotoField endpoint={`/api/sisu/store/items/${item.id}/image`} name={item.name} imageUrl={item.image_url ?? null} canEdit heic hint="One photo, shown to your reps" onChange={() => void reload()} />
        ) : (
          <div className="space-y-2">
            {preview && <img src={preview} alt="" onError={() => setPreview(null)} className="h-32 w-32 rounded-ui object-cover" />}
            <FileDropZone multiple={false} converts accept={ACCEPT_WITH_HEIC} compact={!!photo} label={photo ? (preview ? 'Change photo' : `${photo.name} · tap to change`) : 'Drop a photo here or tap to choose'} onFiles={pick} />
          </div>
        ))}
      <label className="block text-sm font-semibold text-ink">
        Prize name
        <input className={input} value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm font-semibold text-ink">
          Points
          <input className={input} inputMode="numeric" value={points} required onChange={(e) => setPoints(e.target.value.replace(/\D/g, ''))} />
        </label>
        {extras && (
          <label className="block text-sm font-semibold text-ink">
            How many left
            <input className={input} inputMode="numeric" value={left} aria-describedby="prize-left-help" onChange={(e) => setLeft(e.target.value.replace(/\D/g, ''))} />
            <span id="prize-left-help" className="mt-1 block text-sm font-normal text-ink">Leave blank for no limit</span>
          </label>
        )}
        {money && (
          <label className="block text-sm font-semibold text-ink">
            Your cost ($)
            <input className={input} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
          </label>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className={`${primaryBtn} flex-1`}>{saving ? 'Saving…' : item ? 'Save' : 'Add to store'}</button>
        {item ? (
          <button type="button" disabled={saving} onClick={() => save(!item.active, item.active ? 'Retired' : 'Back in the store')} className={secondaryBtn}>{item.active ? 'Retire' : 'Put back'}</button>
        ) : (
          <button type="button" onClick={onDone} className={secondaryBtn}>Cancel</button>
        )}
      </div>
    </form>
  )
}

function Budget({ budget, send }: { budget: NonNullable<Ready['budget']>; send: Send }) {
  const [edit, setEdit] = useState(false)
  const [amount, setAmount] = useState(centsText(budget.budgetCents))
  const { budgetCents, approvedCents, waitingCents, month } = budget
  const over = budgetCents != null && approvedCents > budgetCents
  return (
    <section className={card} aria-label="Prize budget">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-ink">{month} prize budget</h2>
        <button type="button" onClick={() => setEdit(!edit)} className={secondaryBtn}>{edit ? 'Close' : budgetCents == null ? 'Set' : 'Change'}</button>
      </div>
      <p className="mt-1 text-base text-ink">
        <span className="text-2xl font-black tabular-nums">{dollars(approvedCents)}</span> approved{budgetCents != null ? ` of ${dollars(budgetCents)}` : ''}
      </p>
      {budgetCents != null && budgetCents > 0 && <FillBar share={approvedCents / budgetCents} className="mt-2" barClassName={over ? 'bg-red-600' : 'bg-emerald-600'} />}
      {over && <p className="mt-1 text-sm font-semibold text-red-800">Over budget by {dollars(approvedCents - (budgetCents as number))}</p>}
      {waitingCents > 0 && <p className="mt-1 text-sm text-ink">{dollars(waitingCents)} more is waiting for approval</p>}
      {edit && (
        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            if ((await send({ action: 'set_budget', amount }, 'Budget saved')).ok) setEdit(false)
          }}
        >
          <label className="block flex-1 text-sm font-semibold text-ink">
            Monthly budget ($)
            <input className={input} inputMode="decimal" value={amount} placeholder="None" onChange={(e) => setAmount(e.target.value)} />
          </label>
          <button type="submit" className={primaryBtn}>Save</button>
        </form>
      )}
    </section>
  )
}

function Points({ data, send }: { data: Ready; send: Send }) {
  const [userId, setUserId] = useState('')
  const [amount, setAmount] = useState('')
  const [take, setTake] = useState(false)
  const [reason, setReason] = useState('')
  const key = useRef<{ what: string; key: string } | null>(null)
  const chosen = data.people.find((p) => p.id === userId)
  const armed = useRef(false)

  const adjust = async (e: React.FormEvent) => {
    e.preventDefault()
    if (armed.current) return
    armed.current = true
    try {
      const who = data.people.find((p) => p.id === userId)?.name ?? 'this person'
      const delta = (take ? -1 : 1) * Number(amount)
      if (!(await confirmDialog({ title: take ? `Take ${pts(Number(amount))} points from ${who}?` : `Give ${who} ${pts(Number(amount))} points?`, description: 'It shows in their points history with your reason.', confirmLabel: take ? 'Take points' : 'Give points' }))) return
      key.current = keyFor(key.current, JSON.stringify([userId, delta, reason.trim()]))
      const r = await send({ action: 'adjust', userId, delta, reason, requestKey: key.current.key }, 'Points updated')
      if (!r.lost) key.current = null
      if (r.ok) {
        setAmount('')
        setReason('')
      }
    } finally {
      armed.current = false
    }
  }

  return (
    <>
      <section className={card} aria-label="Balances">
        <h2 className="text-lg font-bold text-ink">Balances</h2>
        {data.people.length === 0 && <p className="mt-2 text-base text-ink">Nobody has points yet.</p>}
        <ul className="mt-2 divide-y divide-surface-line">
          {data.people.map((p) => (
            <li key={p.id} className="flex min-h-[44px] items-center justify-between gap-2 py-2 text-ink">
              <span className="min-w-0 break-words text-base">{p.name}</span>
              <span className="shrink-0 text-right text-base font-bold tabular-nums">
                {pts(p.balance)} pts
                {p.available !== p.balance && <span className="block text-sm font-normal">{pts(p.available)} free</span>}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {data.canRunStore && data.extrasReady && (
        <form className={`${card} space-y-3`} onSubmit={adjust} aria-label="Adjust points">
          <h2 className="text-lg font-bold text-ink">Adjust points</h2>
          <label className="block text-sm font-semibold text-ink">
            Person
            <select className={input} value={userId} required onChange={(e) => setUserId(e.target.value)}>
              <option value="">Choose…</option>
              {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {chosen && <p className="text-base text-ink">{chosen.name} has <span className="font-bold tabular-nums">{pts(chosen.balance)}</span> pts ({pts(chosen.available)} free).</p>}
          <div className="grid grid-cols-2 overflow-hidden rounded-ui border border-surface-line" role="group" aria-label="Give or take">
            <button type="button" aria-pressed={!take} onClick={() => setTake(false)} className={`min-h-[44px] text-base font-semibold ${!take ? 'bg-theme-primary text-theme-on-primary' : 'bg-white text-ink'}`}>Give</button>
            <button type="button" aria-pressed={take} onClick={() => setTake(true)} className={`min-h-[44px] border-l border-surface-line text-base font-semibold ${take ? 'bg-theme-primary text-theme-on-primary' : 'bg-white text-ink'}`}>Take away</button>
          </div>
          <label className="block text-sm font-semibold text-ink">
            Points
            <input className={input} type="number" inputMode="numeric" min={1} step={1} value={amount} required onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
          </label>
          <label className="block text-sm font-semibold text-ink">
            Reason
            <input className={input} value={reason} maxLength={120} required onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="submit" disabled={!userId || !Number(amount) || !reason.trim()} className={`${primaryBtn} w-full`}>Save adjustment</button>
        </form>
      )}

      <section className={card} aria-label="All points history">
        <h2 className="text-lg font-bold text-ink">History</h2>
        {data.history.length === 0 && <p className="mt-2 text-base text-ink">No points have been earned yet.</p>}
        <ul className="mt-2 divide-y divide-surface-line">
          {data.history.map((h) => (
            <li key={h.id} className="flex min-h-[44px] items-center justify-between gap-2 py-2 text-ink">
              <span className="min-w-0 break-words text-base">
                <span className="font-semibold">{h.who}</span> · {h.reason}
                <span className="block text-sm">{shortDate(h.created_at, data.timeZone)}</span>
              </span>
              <span className={`shrink-0 font-bold tabular-nums ${h.delta > 0 ? 'text-emerald-800' : 'text-red-800'}`}>{h.delta > 0 ? `+${pts(h.delta)}` : pts(h.delta)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
