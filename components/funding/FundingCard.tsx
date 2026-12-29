'use client'

import { MoreHorizontal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import ApplyPaymentModal from '@/components/ops/ApplyPaymentModal'
import SendInvoiceModal from '@/components/ops/SendInvoiceModal'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MoreMenu } from '@/components/ui/more-menu'
import { toast } from '@/components/ui/toast'
import { useInvoicesChanged } from '@/lib/customer-file/quick-events'
import type { FundingLine, FundingPayer } from '@/lib/funding/plan'
import type { FundingState } from '@/lib/funding/plan-db'
import { AddLinesForm, AdoptForm, JobMoneyForm, PayerForm, ReleaseForm, StartForm } from './FundingForms'
import LineSheet from './LineSheet'
import { firstToDo, newKey, nextStep, noteOf, pct, pillOf, usd, waitingOn, type Act, type ReadyState } from './shared'

type Open =
  | { what: 'start' } | { what: 'add' } | { what: 'payer'; payer: FundingPayer | null } | { what: 'release' }
  | { what: 'line'; id: string; step?: boolean } | { what: 'adopt'; invoiceId: string }
  | { what: 'send'; line: FundingLine } | { what: 'money'; line: FundingLine } | { what: 'pay'; invoiceId: string }

/** One grid for the heading and every row (computer). Under that width the same cells stack: name and amount, payer and status, next step. */
const COLS = 'xl:grid-cols-[minmax(8rem,1.1fr)_minmax(6rem,1fr)_5.75rem_5.75rem_5.25rem_5.75rem_8.75rem_9.25rem]'

/**
 * Funding: who pays for this job, in what pieces, and where each piece stands (home builders; feature `fundingPlan`). One row per
 * piece, one button per row, everything else on tap. Every change is one action of /api/ops/jobs/[id]/funding, which answers with
 * the plan as it now is. Billed and paid come from the invoices: there is nothing to type for them here.
 */
export default function FundingCard({ jobId, customerEmail, refreshKey, onChanged }: { jobId: string; customerEmail?: string | null; /** Changes when a payment or invoice changed elsewhere on the page. */ refreshKey?: number; onChanged?: () => void }) {
  const [state, setState] = useState<FundingState | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  const busy = useRef(false)
  const reads = useRef(0)
  const url = `/api/ops/jobs/${jobId}/funding`

  const load = useCallback(async () => {
    const mine = ++reads.current
    const res = await fetch(url, { cache: 'no-store' }).catch(() => null)
    const body = res ? await res.json().catch(() => null) : null
    if (mine !== reads.current) return // a newer answer is already on screen
    if (res?.ok && body) { setState(body as FundingState); setFailed(null) }
    else setFailed(res?.status === 403 ? null : body?.error ?? 'Could not load the funding plan. Try again.')
  }, [url])
  useEffect(() => void load(), [load, refreshKey])
  useInvoicesChanged(() => void load())

  const act: Act = async (action, input, done) => {
    if (busy.current) return { ok: false }
    busy.current = true
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...input }) }).catch(() => null)
      const body = res ? await res.json().catch(() => ({})) : {}
      if (!res?.ok) {
        // Someone else changed it: show how it is now behind the message.
        if (res && res.status !== 400) void load()
        return { ok: false, error: body.error ?? 'No connection. Nothing was saved. Try again.' }
      }
      if (body.plan) { reads.current++; setState(body.plan as FundingState); setFailed(null) } else void load()
      if (done) toast.success(done)
      onChanged?.()
      return { ok: true, invoiceId: body.invoiceId }
    } finally {
      busy.current = false
    }
  }

  if (failed) {
    return (
      <section data-testid="funding-card" className="bg-white">
        <h2 className="text-ink">Funding</h2>
        <p role="alert" className="mt-1 text-base text-ink">{failed} <button type="button" onClick={() => void load()} className="min-h-tap font-semibold underline">Try again</button></p>
      </section>
    )
  }
  if (!state || !state.ready) return null
  const close = () => setOpen(null)
  const { view, locked } = state

  if (!view) {
    if (locked || !state.start) return null
    return (
      <section data-testid="funding-card" className="bg-white">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-ink">Funding</h2>
            <p className="text-base text-ink">Who pays for this job, and when: deposit, bank draws, held money.</p>
          </div>
          <Button variant="secondary" className="shrink-0" onClick={() => setOpen({ what: 'start' })}>Set up</Button>
        </div>
        {open?.what === 'start' ? <StartForm start={state.start} act={act} onClose={close} /> : null}
      </section>
    )
  }

  const can = !locked
  const lead = can ? firstToDo(view) : null
  const line = open?.what === 'line' ? view.lines.find((l) => l.id === open.id) : undefined
  const invoice = open?.what === 'adopt' ? view.otherInvoices.find((i) => i.id === open.invoiceId) : undefined
  // Who owes it now: the client for the rest of a short draw, else the line's own payer.
  const owes = (l: FundingLine) => view.payers.find((p) => p.id === l.owesPayerId)
  const emailFor = (l: FundingLine) => { const p = owes(l); return (l.paidBy !== 'homeowner' ? p?.contact_email : (p?.kind === 'buyer' && p.contact_email) || customerEmail) || '' }
  const releasable = view.payers.filter((p) => p.releasableCents > 0)
  const step = (l: FundingLine) => {
    if (l.state === 'invoice_draft') send(l)
    else if ((l.state === 'billed' || l.state === 'part_paid') && l.invoice) setOpen({ what: 'pay', invoiceId: l.invoice.id })
    else setOpen({ what: 'line', id: l.id, step: true })
  }
  const tiles: Array<[string, number]> = [
    ['Contract', view.contractCents], ['Received', view.inCents],
    ...(view.askedCents > 0 || view.billedUnpaidCents === 0 ? [['Asked for', view.askedCents] as [string, number]] : []),
    ...(view.billedUnpaidCents > 0 ? [['Billed, not paid', view.billedUnpaidCents] as [string, number]] : []),
    ['Held back', view.heldCents],
  ]
  // Money already on the job is offered before the invoice goes out, so nobody is billed for what they paid. Only this line's own
  // payer's money: the buyer's never pays the bank's draw.
  const moneyFor = (l: FundingLine) => state.jobMoney.find((m) => m.payer === l.paidBy && m.cents > 0)
  const send = (l: FundingLine) => setOpen({ what: moneyFor(l) ? 'money' : 'send', line: l })
  const afterInvoice = () => { close(); void load(); onChanged?.() }

  return (
    <section data-testid="funding-card" className="bg-white">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-ink">Funding</h2>
        {can ? (
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setOpen({ what: 'add' })}>+ Add</Button>
            <MoreMenu
              label="More for funding"
              icon={<MoreHorizontal className="h-5 w-5" strokeWidth={1.75} />}
              items={[
                { key: 'payer', label: 'Add who pays', onSelect: () => setOpen({ what: 'payer', payer: null }) },
                ...(releasable.length > 0 ? [{ key: 'release', label: 'Release held money', onSelect: () => setOpen({ what: 'release' }) }] : []),
              ]}
            />
          </div>
        ) : null}
      </div>
      {locked ? <p className="mt-1 text-base text-ink">{locked}</p> : null}

      <dl data-testid="funding-totals" className={`mt-2 grid grid-cols-2 gap-2 ${tiles.length > 4 ? 'sm:grid-cols-5 max-sm:[&>:last-child]:col-span-2' : 'sm:grid-cols-4'}`}>
        {tiles.map(([label, cents]) => (
          <div key={label} className="min-w-0 rounded-box bg-inset px-3 py-2">
            <dt className="text-ui-sm text-ink">{label}{label === 'Held back' ? <span className="max-sm:sr-only"> (retainage)</span> : null}</dt>
            <dd className="text-lg font-semibold tabular-nums text-ink">{usd(cents)}</dd>
          </div>
        ))}
      </dl>

      <ul data-testid="funding-payers" className="mt-2 flex flex-wrap gap-2">
        {view.payers.map((p) => (
          <li key={p.id} className="max-w-full max-sm:w-full">
            <button type="button" disabled={!can} onClick={() => setOpen({ what: 'payer', payer: p })} className="flex min-h-tap w-full max-w-full items-center gap-2 rounded-ui border border-surface-line px-3 text-left text-base text-ink enabled:hover:bg-inset">
              <span className="min-w-0 truncate">{p.name}</span>
              {p.held_bps > 0 ? <span className="shrink-0 text-ui-sm">holds {pct(p.held_bps)}</span> : null}
              <span className="ml-auto shrink-0 font-semibold tabular-nums">{usd(p.placedCents)}</span>
            </button>
          </li>
        ))}
        {view.notPlacedCents === 0 ? <li className="flex min-h-tap items-center px-1 text-base text-ink">Adds up to the contract</li> : null}
      </ul>

      <Alerts view={view} can={can} act={act} onAdd={() => setOpen({ what: 'add' })} onAdopt={(id) => setOpen({ what: 'adopt', invoiceId: id })} />

      {view.lines.length === 0 ? <p className="mt-3 text-base text-ink">No payments on the plan yet. Add the deposit and the draws.</p> : (
        <div className="mt-3">
          <div aria-hidden="true" className={`hidden border-b border-surface-line gap-x-2 px-2 pb-1 text-ui-sm text-ink xl:grid ${COLS}`}>
            <span>Draw</span><span>Who pays</span><span className="text-right">Planned</span><span className="text-right">Approved</span><span className="text-right">Held back</span><span className="text-right">Received</span><span>Status</span><span>Next step</span>
          </div>
          <ul data-testid="funding-lines" className="divide-y divide-surface-line max-xl:border-t max-xl:border-surface-line">
            {view.lines.map((l) => {
              const [tone, word] = pillOf(l)
              const next = can ? nextStep(l) : null
              const wait = waitingOn(l)
              const note = noteOf(l)
              const num = 'hidden text-right tabular-nums xl:block'
              return (
                <li key={l.id} data-testid="funding-line" className={`relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 text-base text-ink hover:bg-inset xl:gap-x-2 xl:gap-y-0 xl:px-2 xl:py-1 ${COLS}`}>
                  {/* The name opens the row; its tap area is the whole row (the next step's button sits above it). */}
                  <button type="button" onClick={() => setOpen({ what: 'line', id: l.id })} className="min-h-tap truncate text-left font-semibold after:absolute after:inset-0 max-xl:-my-2">{l.label}</button>
                  <span className="hidden min-w-0 truncate xl:block">{l.payerName}</span>
                  <span className="text-right font-semibold tabular-nums">{usd(l.amountCents)}</span>
                  <span className={num}>{l.approvedCents === null ? '' : usd(l.approvedCents)}</span>
                  <span className={num}>{l.invoice && l.heldCents > 0 ? usd(l.heldCents) : ''}</span>
                  <span className={num}>{l.invoice && l.invoice.paidCents > 0 ? usd(l.invoice.paidCents) : ''}</span>
                  <span className="min-w-0 truncate text-ui-sm xl:hidden">{l.payerName}</span>
                  <span className="flex flex-col items-end gap-0.5 xl:items-start"><Badge tone={tone}>{word}</Badge>{note ? <span className="text-ui-sm tabular-nums">{note}</span> : null}</span>
                  <span className="min-w-0 max-xl:col-span-2 max-xl:empty:hidden">
                    {next && !wait ? <Button size="sm" variant={l.id === lead ? 'primary' : 'secondary'} className="relative z-10 w-full" onClick={() => step(l)}>{next}</Button> : wait ? <span className="block text-ui-sm">{wait}</span> : null}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {open?.what === 'add' ? <AddLinesForm state={state as ReadyState} act={act} onClose={close} onAddPayer={() => setOpen({ what: 'payer', payer: null })} /> : null}
      {open?.what === 'payer' ? <PayerForm payer={open.payer} view={view} act={act} onClose={close} /> : null}
      {open?.what === 'release' ? <ReleaseForm payers={releasable} act={act} onClose={close} /> : null}
      {invoice ? <AdoptForm invoice={invoice} payers={view.payers} act={act} onClose={close} /> : null}
      {line ? <LineSheet key={line.id} jobId={jobId} line={line} view={view} stages={state.stages} can={can} startAtStep={open?.what === 'line' && !!open.step} act={act} onClose={close} onSend={() => send(line)} onPay={(id) => setOpen({ what: 'pay', invoiceId: id })} /> : null}
      {open?.what === 'money' && moneyFor(open.line) ? <JobMoneyForm line={open.line} money={moneyFor(open.line)!} act={act} onClose={close} onSend={() => setOpen({ what: 'send', line: open.line })} /> : null}
      {open?.what === 'send' && open.line.invoice ? <SendInvoiceModal invoiceId={open.line.invoice.id} defaultEmail={emailFor(open.line)} billedTo={open.line.paidBy !== 'homeowner' ? owes(open.line)?.name : undefined} onClose={close} onSent={afterInvoice} /> : null}
      {open?.what === 'pay' ? <ApplyPaymentModal invoiceId={open.invoiceId} onClose={close} onApplied={afterInvoice} /> : null}
    </section>
  )
}

/** What needs a person: money nobody is down for, too much on the plan, invoices the plan does not know. Each with its fix. */
function Alerts({ view, can, act, onAdd, onAdopt }: { view: NonNullable<ReadyState['view']>; can: boolean; act: Act; onAdd: () => void; onAdopt: (invoiceId: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const box = 'mt-2 rounded-box border border-amber-300 bg-amber-50 px-3 py-2 text-base text-gray-900'
  const buyersFirst = [...view.payers].sort((a, b) => Number(b.kind === 'buyer') - Number(a.kind === 'buyer'))
  const left = view.notPlacedCents - view.changeOrdersToPlace.reduce((t, c) => t + c.placeCents, 0)
  const place = async (co: (typeof view.changeOrdersToPlace)[number], payerId: string) => {
    // A fresh key each time, so one taken off can be put back. A double tap or two people: the server adds a change order once.
    const r = await act('add_lines', { key: newKey(), lines: [{ payer_id: payerId, kind: 'change_order', label: `Change order ${co.number}`, amount_cents: co.placeCents, change_order_id: co.id }] })
    setError(r.ok ? null : r.error ?? null)
  }
  return (
    <div data-testid="funding-alerts">
      {view.changeOrdersToPlace.map((co) => (
        <div key={co.id} className={box}>
          <p><strong className="tabular-nums">{usd(co.placeCents)} has no payer yet.</strong> Change order {co.number}: who pays?</p>
          {can ? <div className="mt-1 flex flex-wrap gap-2">{buyersFirst.map((p) => <Button key={p.id} variant="secondary" size="sm" className={`max-w-full ${co.payerId === p.id ? 'ring-2 ring-accent' : ''}`} onClick={() => void place(co, p.id)}><span className="truncate">{p.name}</span></Button>)}</div> : null}
        </div>
      ))}
      {view.lines.length > 0 && left > 0 ? (
        <div className={`${box} flex flex-wrap items-center justify-between gap-2`}>
          <p><strong className="tabular-nums">{usd(left)} of the contract has no payer yet.</strong></p>
          {can ? <Button variant="secondary" size="sm" onClick={onAdd}>Add it</Button> : null}
        </div>
      ) : null}
      {view.over ? (
        <div className={box}>
          <p><strong className="tabular-nums">The plan is {usd(view.over.cents)} more than the contract.</strong></p>
          <ul className="mt-1 flex flex-col gap-1">
            {view.over.lowerCents > 0 ? <li>Take {usd(view.over.lowerCents)} off a line nobody was asked for yet.</li> : null}
            {view.over.pullBackCents > 0 ? <li>Pull back {view.over.pullBack.map((l) => l.label).join(' and ')} and lower {view.over.pullBack.length > 1 ? 'them' : 'it'} by {usd(view.over.pullBackCents)}.</li> : null}
            {view.over.held.map((h) => (
              <li key={h.payerId} className="flex flex-wrap items-center justify-between gap-2">
                <span>Release {usd(h.cents)} less of what {h.name} holds.</span>
                {can ? <Button variant="secondary" size="sm" onClick={() => void act('lower_held', { payer_id: h.payerId, amount_cents: h.cents, over_cents: view.over!.cents }, 'Held money lowered').then((r) => setError(r.ok ? null : r.error ?? null))}>Lower it</Button> : null}
              </li>
            ))}
            {view.over.heldLines.map((h) => <li key={h.id}>{h.asked ? `Pull back ${h.label} and lower it by ${usd(h.cents)}.` : `Lower the held money line by ${usd(h.cents)}.`}</li>)}
            {view.over.owedBackCents > 0 ? <li>{usd(view.over.owedBackCents)} is already billed, so it is owed back.</li> : null}
          </ul>
        </div>
      ) : null}
      {view.overReleasedCents > 0 ? <p className={box}><strong className="tabular-nums">{usd(view.overReleasedCents)} more was released than is held.</strong> A draw it came from was voided. Bill that draw again.</p> : null}
      {view.otherInvoices.map((i) => (
        <div key={i.id} className={`${box} flex flex-wrap items-center justify-between gap-2`}>
          <p className="min-w-0"><strong>Invoice {i.number}, {usd(i.cents)},</strong> is not on the plan.</p>
          {can ? <Button variant="secondary" size="sm" onClick={() => onAdopt(i.id)}>Put it on</Button> : null}
        </div>
      ))}
      {error ? <p role="alert" className="mt-2 text-base font-semibold text-danger">{error}</p> : null}
    </div>
  )
}
