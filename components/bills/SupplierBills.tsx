'use client'

import { ChevronDown, ReceiptText } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import BillSheet from '@/components/project-tools/BillSheet'
import { api } from '@/components/project-tools/ui'
import { billTone, usd, useBills } from '@/components/project-tools/VendorBillsCard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { EmptyState, LoadFailed } from '@/components/ui/empty-state'
import { FilterBar } from '@/components/ui/filter-bar'
import { PageHeader } from '@/components/ui/page-header'
import { billMatches, groupBySupplier, inFilter, type BillFilter, type BillRow, type SupplierGroup } from '@/lib/bill-entry'
import type { BillsPage } from '@/lib/bills-page-db'
import { cn } from '@/lib/cn'
import { formatDateDue, formatDateShort } from '@/lib/format'
import { BILL_IN_BOOKS, billPill, billState, creditLeftCents, owedCents, payableCents } from '@/lib/trade-bills'
import BillForm from './BillForm'

type Ready = Extract<BillsPage, { ready: true }>
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const forText = (b: BillRow) => [b.ref ?? (b.jobId ? null : b.visitId ? 'Visit' : 'Job deleted'), b.customer ?? b.address].filter(Boolean).join(' · ')

/** Money → Supplier bills: what is owed to each supplier, late first, and "+ Add bill". A tap opens the same bill sheet as on the job. */
export default function SupplierBills({ initial, startBill, startAdd }: { /** Null = the read failed. */ initial: BillsPage | null; startBill: string | null; startAdd: { jobId: string | null } | null }) {
  const [page, setPage] = useState(initial)
  const [failed, setFailed] = useState(initial === null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<BillFilter>('owed')
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [bill, setBill] = useState<string | null>(startBill)
  const [adding, setAdding] = useState(startAdd)
  const [paid, setPaid] = useState(false)
  const [version, setVersion] = useState(0)
  const reads = useRef(0)

  // The address asked for one thing, once: a reload or a bookmark must not ask again.
  useEffect(() => { if (startBill || startAdd) window.history.replaceState(null, '', window.location.pathname) }, [startBill, startAdd])
  const reload = useCallback(async () => {
    const mine = ++reads.current
    const r = await api<BillsPage>('/api/ops/bills', { cache: 'no-store' })
    if (mine !== reads.current) return
    setFailed(!r.ok)
    if (r.ok) { setPage(r.data); setVersion((v) => v + 1) }
  }, [])

  if (!page) return <><PageHeader title="Supplier bills" />{failed ? <LoadFailed what="bills" onRetry={() => void reload()} /> : null}</>
  if (!page.ready) return <><PageHeader title="Supplier bills" /><EmptyState icon={<ReceiptText className="h-6 w-6" strokeWidth={1.75} />} title="Almost ready" body="This page needs a database update that has not been applied yet. Until then, bills are on each job, under Money." /></>

  const { bills, today, canEdit } = page
  const add = canEdit ? <Button onClick={() => setAdding({ jobId: null })}>+ Add bill</Button> : undefined
  const shown = bills.filter((b) => inFilter(b, filter, today) && (!search.trim() || billMatches(b, search)))
  /** Something was asked for: every group is open, so the answer is on the screen. */
  const narrowed = !!search.trim() || filter !== 'owed'
  const groups = groupBySupplier(shown, today)
  const all = groupBySupplier(bills, today)
  const sum = (pick: (b: BillRow) => number) => bills.reduce((a, b) => a + pick(b), 0)
  const totals: Array<[BillFilter, string, number]> = [
    ['owed', 'Owed', sum(owedCents)],
    ['late', 'Late', all.reduce((a, g) => a + g.lateCents, 0)],
    ['soon', 'Due in 7 days', sum((b) => (billState(b, today) === 'due_soon' ? payableCents(b) : 0))],
    ['ok', 'OK to pay', sum((b) => (b.okToPay ? payableCents(b) : 0))],
  ]
  const toggle = (id: string) => setOpened((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })

  return (
    <>
      <PageHeader title="Supplier bills" inline primary={bills.length ? add : undefined} />
      {failed ? <p role="alert" className="text-ui-base font-semibold text-ink">Couldn’t read the bills again. <button type="button" className="min-h-tap underline" onClick={() => void reload()}>Try again</button></p> : null}
      {bills.length ? (
        <>
          <div role="group" aria-label="Show" data-testid="bill-page-totals" className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
            {totals.map(([key, label, cents]) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(filter === key ? 'owed' : key)}
                className={cn('min-w-0 rounded-card border bg-surface px-3 py-2.5 text-left shadow-card hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-4 sm:py-3', filter === key ? 'border-accent ring-1 ring-inset ring-accent' : 'border-surface-line')}>
                <span className={cn('block text-ui-sm text-ink', filter === key && 'font-semibold')}>{label}</span>
                <span className={cn('block text-base font-semibold tabular-nums min-[380px]:text-xl', key === 'late' && cents > 0 ? 'text-danger' : 'text-ink')}>{usd(cents)}</span>
              </button>
            ))}
          </div>
          <FilterBar search={search} onSearch={setSearch} searchPlaceholder="Supplier, job or invoice number" />
          {groups.length ? (
            <ul data-testid="suppliers" className="overflow-hidden rounded-card border border-surface-line bg-surface shadow-card">
              {groups.map((g) => <Supplier key={g.vendorId} g={g} today={today} open={narrowed || groups.length === 1 || opened.has(g.vendorId)} onToggle={() => toggle(g.vendorId)} onBill={setBill} />)}
            </ul>
          ) : (
            <p role="status" className="py-4 text-ui-base text-ink">
              {search.trim() ? `No open bill matches “${search.trim()}”${filter === 'owed' ? '' : ` under ${totals.find(([k]) => k === filter)![1]}`}.` : filter === 'late' ? 'Nothing is late.' : filter === 'soon' ? 'Nothing is due in the next 7 days.' : 'No bill is marked OK to pay.'}{' '}
              {filter !== 'owed' ? <button type="button" className="min-h-tap font-semibold underline" onClick={() => setFilter('owed')}>Show all</button> : null}
            </p>
          )}
        </>
      ) : (
        <EmptyState icon={<ReceiptText className="h-6 w-6" strokeWidth={1.75} />} title="No open bills" action={add}
          body={canEdit ? 'Type in a supplier’s bill once: who it is from, how much, which job. It shows here until it is paid.' : 'Bills show here once someone types them in.'} />
      )}
      <Button variant="ghost" className="self-start underline" aria-expanded={paid} onClick={() => setPaid((p) => !p)}>{paid ? 'Hide paid bills' : 'Show paid bills'}</Button>
      {paid ? <Paid search={search.trim()} version={version} today={today} onBill={setBill} /> : null}

      {bill ? <OneBill key={bill} id={bill} row={bills.find((b) => b.id === bill)} onChanged={() => void reload()} onClose={() => setBill(null)} /> : null}
      {adding ? <BillForm jobId={adding.jobId} onClose={() => setAdding(null)} onSaved={() => void reload()} onOpen={setBill} /> : null}
    </>
  )
}

function Supplier({ g, today, open, onToggle, onBill }: { g: SupplierGroup; today: string; open: boolean; onToggle: () => void; onBill: (id: string) => void }) {
  const live = g.bills.filter((b) => !b.isCredit).length
  const credits = g.bills.length - live
  const next = !g.nextDue ? null : `Next due ${formatDateDue(g.nextDue, today)}`
  return (
    <li data-testid="supplier" className="border-b border-surface-line last:border-b-0">
      <button type="button" aria-expanded={open} onClick={onToggle} className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 px-3 py-3 text-left text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-4">
        <span className="min-w-0 break-words text-base font-semibold">{g.name}</span>
        <span className="text-right text-base font-semibold tabular-nums sm:text-lg">{usd(g.openCents)}</span>
        <ChevronDown aria-hidden="true" className={cn('row-span-2 h-5 w-5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-180')} strokeWidth={1.75} />
        {/* Its own line, so a long name keeps the width of a small phone. */}
        <span className="col-span-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="text-ui-sm">{[live ? plural(live, 'bill') : null, live ? next : null, g.noDue ? `${g.noDue} with no due date` : null, credits ? `${usd(g.creditCents)} credit` : null].filter(Boolean).join(' · ')}</span>
          {g.lateCount ? <Badge tone="danger" className="whitespace-nowrap tabular-nums">{g.lateCents === g.openCents ? 'All late' : `${usd(g.lateCents)} late`}</Badge> : null}
        </span>
      </button>
      {open ? <Rows bills={g.bills} today={today} onBill={onBill} className="border-t border-surface-line bg-inset px-3 sm:px-4" /> : null}
    </li>
  )
}

/** One line per bill: number, job, what is owed, when, OK to pay. The whole line opens it. */
function Rows({ bills, today, onBill, supplier = false, className }: { bills: readonly BillRow[]; today: string; onBill: (id: string) => void; /** Say whose it is (the paid list mixes suppliers). */ supplier?: boolean; className?: string }) {
  return (
    <ul className={cn('divide-y divide-surface-line', className)}>
      {bills.map((b) => {
        const owed = owedCents(b)
        const held = b.heldCents > 0 && owed > 0 ? `${usd(b.heldCents)} held` : null
        return (
          <li key={b.id} data-testid="bill-line">
            <button type="button" onClick={() => onBill(b.id)} className="grid min-h-tap w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 text-left text-ui-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_6.5rem_7.5rem_8.5rem] lg:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_7rem_7.5rem_8.5rem_10rem]">
              <span className="min-w-0 break-words font-semibold underline decoration-[var(--ui-line-strong,#cfccc4)] underline-offset-4">{supplier ? `${b.vendorName}${b.billNumber ? ` #${b.billNumber}` : ''}` : b.billNumber ? `#${b.billNumber}` : b.isCredit ? 'Credit' : 'No number'}</span>
              <span className="text-right font-semibold tabular-nums sm:order-1">{b.isCredit ? `− ${usd(creditLeftCents(b) || b.amountCents)}` : usd(owed || b.amountCents)}</span>
              <span className="col-span-2 min-w-0 break-words text-ui-sm sm:col-span-1 sm:text-ui-base">{forText(b)}</span>
              <span className="col-span-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 sm:contents">
              <span data-testid="bill-pill" className="sm:order-2"><Badge tone={billTone(b, today)} className="whitespace-nowrap">{billPill(b, today)}</Badge></span>
              <span data-testid="bill-facts-line" className="text-ui-sm sm:order-3">{owed === 0 ? (b.billDate ? formatDateShort(b.billDate) : '') : [b.okToPay ? 'OK to pay' : 'Not OK to pay yet', held].filter(Boolean).join(' · ')}</span>
              {b.quickBooks ? <span data-testid="bill-books" className={cn('basis-full text-ui-sm sm:order-4 sm:max-lg:col-span-full', b.quickBooks === 'needs_you' && 'font-semibold text-danger')}>{b.quickBooks === 'sent' ? BILL_IN_BOOKS.sent : `QuickBooks: ${BILL_IN_BOOKS[b.quickBooks].toLowerCase()}`}</span> : null}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** Paid bills, newest first, out of the way until asked for. The page's search box looks through all of them. */
function Paid({ search, version, today, onBill }: { search: string; version: number; today: string; onBill: (id: string) => void }) {
  const [list, setList] = useState<Ready | null>(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    const t = setTimeout(() => {
      void api<BillsPage>(`/api/ops/bills?paid=1${search ? `&q=${encodeURIComponent(search)}` : ''}`, { cache: 'no-store' }).then((r) => {
        if (!live) return
        setFailed(!r.ok)
        if (r.ok && r.data.ready) setList(r.data)
      })
    }, search ? 250 : 0)
    return () => { live = false; clearTimeout(t) }
  }, [search, version, tries])
  if (failed) return <LoadFailed what="paid bills" onRetry={() => setTries((t) => t + 1)} />
  return (
    <section aria-label="Paid bills" data-testid="paid-bills" className="rounded-card border border-surface-line bg-surface px-3 shadow-card sm:px-4">
      {!list ? <p className="py-3 text-ui-base text-ink">Loading…</p>
        : list.bills.length ? <><Rows supplier bills={list.bills} today={today} onBill={onBill} />{list.more ? <p className="border-t border-surface-line py-3 text-ui-sm text-ink">These are the newest. Search to find an older one.</p> : null}</>
          : <p className="py-3 text-ui-base text-ink">{search ? `No paid bill matches “${search}”.` : 'No paid bills yet.'}</p>}
    </section>
  )
}

/** The job's own bill sheet, opened from here: OK to pay, hold, payment, files, waiver, void. */
function OneBill({ id, row, onChanged, onClose }: { id: string; row: BillRow | undefined; onChanged: () => void; onClose: () => void }) {
  const { view, failed, gone, load, act, isOurs, onScreen } = useBills(`/api/ops/bills/${id}`, { onChanged })
  useEffect(() => { onScreen.current = id; return () => { onScreen.current = null } }, [id, onScreen])
  const bill = view?.ready ? view.bills.find((b) => b.id === id) : undefined
  const wait = (text: React.ReactNode) => <Dialog open onOpenChange={(o) => { if (!o) onClose() }}><DialogContent title={row?.vendorName ?? 'Supplier bill'} showClose><div className="min-h-[6rem] text-ui-base text-ink">{text}</div></DialogContent></Dialog>
  if (failed) return wait(<p role="alert">{failed} <button type="button" className="min-h-tap font-semibold underline" onClick={() => void load()}>Try again</button></p>)
  if (gone || (view && !bill)) return wait('This bill is no longer here. It may have been voided.')
  if (!view?.ready || !bill) return wait('Loading…')
  const jobId = view.jobId ?? null
  return <BillSheet jobId={jobId} job={view.for ? { label: view.for, href: jobId ? `/ops/jobs/${jobId}?tab=money` : null } : undefined} bill={bill} view={view} startWithPayment={false} act={act} reload={load} isOurs={(v) => isOurs(id, v)} onClose={onClose} />
}
