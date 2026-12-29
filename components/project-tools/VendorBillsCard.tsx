'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { formatPrice } from '@/lib/format'
import type { StatusTone } from '@/lib/status'
import { billPill, billState, billTotals, creditLeftCents, owedCents, payableCents, type BillState, type TradeBill } from '@/lib/trade-bills'
import type { BillsView } from '@/lib/trade-bills-db'
import BillSheet from './BillSheet'
import { api, Card } from './ui'

const BILL_TONE: Record<BillState, StatusTone> = { credit: 'info', paid: 'success', held: 'success', overdue: 'danger', due_soon: 'warning', open: 'neutral' }
/** A bill to pay with no due date stands out: nobody will be told when it is late. */
export const billTone = (b: Parameters<typeof billState>[0], today: string): StatusTone => (billState(b, today) === 'open' && !b.dueDate ? 'warning' : BILL_TONE[billState(b, today)])
export const usd = (cents: number): string => formatPrice(cents / 100)
export type BillAct = (action: string, input: Record<string, unknown>, done?: string) => Promise<{ ok: boolean; error?: string; openCents?: number; needsConfirm?: boolean }>

/** OK to pay, waiting on a draw and what is held are said beside the pill: each is its own fact. */
function facts(b: TradeBill): string {
  return [
    b.billNumber ? `#${b.billNumber}` : null,
    owedCents(b) === 0 ? null : b.okToPay ? 'OK to pay' : 'Not OK to pay yet',
    b.waitsOn && b.waitsOn.over !== 'removed' && owedCents(b) > 0 ? (b.waitsOn.over ? `${b.waitsOn.label} is paid` : `Waits on ${b.waitsOn.label}`) : null,
    b.heldCents > 0 && owedCents(b) > 0 ? `${usd(b.heldCents)} held` : null,
  ].filter(Boolean).join(' · ')
}

/** The bills behind one address (a job's, or one bill's own): read, and changed one save after another. Used by the card and the Supplier bills page. */
export function useBills(url: string, { onChanged, refreshKey }: { onChanged?: () => void; refreshKey?: number } = {}) {
  const [view, setView] = useState<BillsView | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  /** Not there for this person (any more). */
  const [gone, setGone] = useState(false)
  /** The bill on screen right now: a save that fails after its sheet closed is said on the page instead. */
  const onScreen = useRef<string | null>(null)
  /** Saves run one after another: a tap during a save waits its turn, it is never dropped. */
  const line = useRef<Promise<unknown>>(Promise.resolve())
  /** "bill:version" before one of our own saves → the version after it, so a waiting save goes in with the bill as we just left it. */
  const ours = useRef(new Map<string, number>())
  const reads = useRef(0)

  const load = useCallback(async () => {
    const mine = ++reads.current
    const r = await api<BillsView>(url, { cache: 'no-store' })
    if (mine !== reads.current) return
    const none = r.status === 403 || r.status === 404
    setGone(none)
    if (r.ok) { setView(r.data); setFailed(null) }
    else setFailed(none ? null : r.data.error ?? 'Could not load the bills. Try again.')
  }, [url])
  useEffect(() => void load(), [load, refreshKey])

  const act: BillAct = (action, input, done) => {
    const mine = line.current.then(() => send(action, input, done))
    line.current = mine.catch(() => undefined)
    return mine
  }
  const send: BillAct = async (action, input, done) => {
    let version = input.version as number | undefined
    while (version !== undefined && ours.current.has(`${input.bill_id}:${version}`)) version = ours.current.get(`${input.bill_id}:${version}`)
    const r = await api<{ openCents?: number; needsConfirm?: boolean; version?: number }>(url, { method: 'POST', body: JSON.stringify({ action, ...input, ...(version === undefined ? {} : { version }) }) })
    if (r.ok && version !== undefined && r.data.version && r.data.version !== version) ours.current.set(`${input.bill_id}:${version}`, r.data.version)
    if (r.data.needsConfirm) return { ok: false, needsConfirm: true, error: r.data.error }
    // Saved, or someone else changed it: show it as it is now either way.
    if (r.ok || r.status === 409 || r.status === 404) await load()
    if (!r.ok) {
      const error = r.data.error ?? 'That did not save. Try again.'
      if (onScreen.current !== input.bill_id) toast.error(`${view?.ready ? view.bills.find((b) => b.id === input.bill_id)?.vendorName ?? 'Bill' : 'Bill'}: ${error}`)
      return { ok: false, error, openCents: r.data.openCents }
    }
    if (done) toast.success(done)
    onChanged?.()
    return { ok: true }
  }
  const isOurs = (id: string, version: number) => Array.from(ours.current).some(([k, v]) => v === version && k.startsWith(`${id}:`))
  return { view, failed, gone, load, act, isOurs, onScreen }
}

/**
 * Bills: every supplier and sub bill on the job, one line each, with its next step (switch `tradeBills`, any contractor). It is a record: the
 * CRM pays nobody. A bill's cost counted once, when it was entered. Hidden while off or before the database update.
 */
export default function VendorBillsCard({ jobId, onChanged, refreshKey }: { jobId: string; /** A payment, a hold or a code changed: the budget reads again. */ onChanged?: () => void; refreshKey?: number }) {
  const { view, failed, load, act, isOurs, onScreen } = useBills(`/api/ops/jobs/${jobId}/bills`, { onChanged, refreshKey })
  const [open, setOpen] = useState<{ id: string; pay: boolean } | null>(null)
  useEffect(() => { onScreen.current = open?.id ?? null }, [open, onScreen])
  const [showPaid, setShowPaid] = useState(false)

  if (failed) return <Card title="Bills" testId="bills-card"><p role="alert" className="text-base text-ink">{failed} <button type="button" className="min-h-tap font-semibold underline" onClick={() => void load()}>Try again</button></p></Card>
  if (!view?.ready) return null
  const t = billTotals(view.bills, view.today)
  const settled = (b: TradeBill) => (b.isCredit ? creditLeftCents(b) === 0 : owedCents(b) === 0)
  const live = view.bills.filter((b) => !settled(b))
  const done = view.bills.filter(settled)
  const shown = showPaid ? [...live, ...done] : live
  const bill = open ? view.bills.find((b) => b.id === open.id) : undefined
  const lead = live.find((b) => b.okToPay && payableCents(b) > 0)?.id ?? null

  return (
    <Card title="Supplier bills" testId="bills-card" subtitle={view.bills.length ? undefined : view.canAdd ? 'No supplier bills on this job yet.' : 'No supplier bills yet. Add one on its purchase order, under Materials & POs.'} action={view.canAdd ? <Button asChild size="sm" variant="secondary"><Link href={`/ops/bills?add=1&job=${jobId}`}>+ Add bill</Link></Button> : undefined}>
      {view.bills.length ? (
        <>
          <dl data-testid="bill-totals" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([['To pay', t.owedCents], ['OK to pay now', t.okCents], ['Late', t.overdueCents], t.creditCents > 0 && t.heldCents === 0 ? ['Credits', t.creditCents] : ['Held back', t.heldCents]] as Array<[string, number]>).map(([label, cents]) => (
              <div key={label} className="min-w-0 rounded-box bg-inset px-1.5 py-2 min-[380px]:px-3">
                <dt className="text-ui-sm text-ink">{label}</dt>
                <dd className="text-base font-semibold tabular-nums text-ink min-[380px]:text-lg">{usd(cents)}</dd>
              </div>
            ))}
          </dl>
          <ul data-testid="bill-rows" className="mt-3 divide-y divide-surface-line border-t border-surface-line">
            {shown.map((b) => (
              <li key={b.id} data-testid="bill-row" className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 text-base text-ink hover:bg-inset sm:grid-cols-[minmax(0,1fr)_7rem_8.5rem_9.5rem] sm:px-2 sm:py-1.5">
                {/* The name opens the bill; its tap area is the whole row (the button sits above it). */}
                {/* Phone: name and amount, the facts, then the pill and the button. Computer: one line. */}
                <span className="contents sm:block sm:min-w-0">
                  <button type="button" onClick={() => setOpen({ id: b.id, pay: false })} className="order-1 block min-h-[28px] w-full truncate text-left font-semibold after:absolute after:inset-0">{b.vendorName}</button>
                  <span className="order-3 col-span-2 block text-ui-sm empty:hidden sm:truncate">{facts(b)}</span>
                </span>
                <span className="order-2 text-right font-semibold tabular-nums sm:order-none">{b.isCredit ? `− ${usd(creditLeftCents(b) || b.amountCents)}` : usd(owedCents(b) || b.amountCents)}</span>
                <span className="order-4 col-span-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:contents">
                  <span className="justify-self-start"><Badge tone={billTone(b, view.today)} className="whitespace-nowrap">{billPill(b, view.today)}</Badge></span>
                  <span className="empty:hidden sm:w-full">
                    {view.canEdit && payableCents(b) > 0 ? <Button size="sm" variant={b.id === lead ? 'primary' : 'secondary'} className="relative z-10 sm:w-full" onClick={() => setOpen({ id: b.id, pay: true })}>Record payment</Button> : null}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {done.length ? <button type="button" className="mt-1 min-h-tap text-base font-semibold text-ink underline" aria-expanded={showPaid} onClick={() => setShowPaid((s) => !s)}>{showPaid ? 'Hide' : 'Show'} {done.length} paid</button> : null}
        </>
      ) : null}
      {bill && open ? <BillSheet key={`${bill.id}:${open.pay}`} jobId={jobId} bill={bill} view={view} startWithPayment={open.pay} act={act} reload={load} isOurs={(version) => isOurs(bill.id, version)} onClose={() => setOpen(null)} /> : null}
    </Card>
  )
}
