'use client'

import { ChevronRight, MoreHorizontal } from 'lucide-react'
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
import { AddLinesForm, AdoptForm, PayerForm, ReleaseForm, StartForm } from './FundingForms'
import LineSheet from './LineSheet'
import { firstToDo, nextStep, pct, pillOf, usd, type Act, type ReadyState } from './shared'

type Open =
  | { what: 'start' } | { what: 'add' } | { what: 'payer'; payer: FundingPayer | null } | { what: 'release' }
  | { what: 'line'; id: string; step?: boolean } | { what: 'adopt'; invoiceId: string }
  | { what: 'send'; line: FundingLine } | { what: 'pay'; invoiceId: string }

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
  const emailFor = (l: FundingLine) => (l.viaClient || l.payerKind === 'buyer' ? view.payers.find((p) => p.id === l.payerId && p.kind === 'buyer')?.contact_email || customerEmail : view.payers.find((p) => p.id === l.payerId)?.contact_email) || ''
  const releasable = view.payers.filter((p) => p.releasableCents > 0)
  const step = (l: FundingLine) => {
    if (l.state === 'invoice_draft') setOpen({ what: 'send', line: l })
    else if ((l.state === 'billed' || l.state === 'part_paid') && l.invoice) setOpen({ what: 'pay', invoiceId: l.invoice.id })
    else setOpen({ what: 'line', id: l.id, step: true })
  }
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
                ...(releasable.length > 0 ? [{ key: 'release', label: 'Give back held money', onSelect: () => setOpen({ what: 'release' }) }] : []),
              ]}
            />
          </div>
        ) : null}
      </div>
      {locked ? <p className="mt-1 text-base text-ink">{locked}</p> : null}

      <dl data-testid="funding-totals" className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([['Contract', view.contractCents], ['In', view.inCents], ...(view.askedCents > 0 || view.billedUnpaidCents === 0 ? [['Asked for', view.askedCents]] : [['Billed, not paid', view.billedUnpaidCents]]), ['Held', view.heldCents]] as Array<[string, number]>).map(([label, cents]) => (
          <div key={label} className="min-w-0 rounded-box bg-inset px-3 py-2">
            <dt className="text-ui-sm text-ink">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums text-ink">{usd(cents)}</dd>
          </div>
        ))}
      </dl>

      <ul data-testid="funding-payers" className="mt-2 flex flex-wrap gap-2">
        {view.payers.map((p) => (
          <li key={p.id} className="max-w-full">
            <button type="button" disabled={!can} onClick={() => setOpen({ what: 'payer', payer: p })} className="flex min-h-tap max-w-full items-center gap-2 rounded-ui border border-surface-line px-3 text-left text-base text-ink enabled:hover:bg-inset">
              <span className="min-w-0 truncate">{p.name}{p.held_bps > 0 ? `, holds ${pct(p.held_bps)}` : ''}</span>
              <span className="shrink-0 font-semibold tabular-nums">{usd(p.placedCents)}</span>
            </button>
          </li>
        ))}
        {view.notPlacedCents === 0 ? <li className="flex min-h-tap items-center px-1 text-base text-ink">Adds up to the contract</li> : null}
      </ul>

      <Alerts view={view} can={can} act={act} onAdd={() => setOpen({ what: 'add' })} onAdopt={(id) => setOpen({ what: 'adopt', invoiceId: id })} />

      {view.lines.length === 0 ? <p className="mt-3 text-base text-ink">No payments on the plan yet. Add the deposit and the draws.</p> : (
        <ul data-testid="funding-lines" className="mt-3 divide-y divide-surface-line border-t border-surface-line">
          {view.lines.map((l) => {
            const [tone, word] = pillOf(l)
            const next = can ? nextStep(l) : null
            return (
              <li key={l.id} className="flex items-center gap-2 py-1">
                <button type="button" data-testid="funding-line" onClick={() => setOpen({ what: 'line', id: l.id })} className="flex min-h-[52px] min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5 rounded-ui py-1 text-left text-base text-ink hover:bg-inset sm:flex-nowrap sm:px-2">
                  <span className="min-w-0 flex-1 basis-40 truncate font-semibold">{l.label}</span>
                  <span className="order-2 shrink-0 font-semibold tabular-nums sm:order-3 sm:w-28 sm:text-right">{usd(l.amountCents)}</span>
                  <span className="order-3 min-w-0 flex-1 basis-32 truncate text-ui-sm sm:order-2 sm:w-52 sm:flex-none">{l.payerName}{l.heldCents > 0 ? `, ${usd(l.heldCents)} held` : ''}</span>
                  <span className="order-4 shrink-0 sm:w-40"><Badge tone={tone}>{word}</Badge></span>
                </button>
                {next && l.id === lead ? <Button size="sm" className="shrink-0 max-sm:hidden" onClick={() => step(l)}>{next}</Button> : null}
                <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-ink" strokeWidth={1.75} />
              </li>
            )
          })}
        </ul>
      )}
      {(() => {
        // Phone: the one next thing, full width under the list, so a row never has to share its line with a button.
        const l = view.lines.find((x) => x.id === lead)
        const next = l ? nextStep(l) : null
        return l && next ? <Button className="mt-3 w-full sm:hidden" onClick={() => step(l)}>{next}: {l.label}</Button> : null
      })()}

      {open?.what === 'add' ? <AddLinesForm state={state as ReadyState} act={act} onClose={close} onAddPayer={() => setOpen({ what: 'payer', payer: null })} /> : null}
      {open?.what === 'payer' ? <PayerForm payer={open.payer} view={view} act={act} onClose={close} /> : null}
      {open?.what === 'release' ? <ReleaseForm payers={releasable} act={act} onClose={close} /> : null}
      {invoice ? <AdoptForm invoice={invoice} payers={view.payers} act={act} onClose={close} /> : null}
      {line ? <LineSheet key={line.id} line={line} view={view} stages={state.stages} can={can} startAtStep={open?.what === 'line' && !!open.step} act={act} onClose={close} onSend={() => setOpen({ what: 'send', line })} onPay={(id) => setOpen({ what: 'pay', invoiceId: id })} /> : null}
      {open?.what === 'send' && open.line.invoice ? <SendInvoiceModal invoiceId={open.line.invoice.id} defaultEmail={emailFor(open.line)} onClose={close} onSent={afterInvoice} /> : null}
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
    // One key per change order and payer: a double tap adds it once.
    const r = await act('add_lines', { key: `co:${co.id}:${view.lines.length}`, lines: [{ payer_id: payerId, kind: 'change_order', label: `Change order ${co.number}`, amount_cents: co.placeCents, change_order_id: co.id }] })
    setError(r.ok ? null : r.error ?? null)
  }
  return (
    <div data-testid="funding-alerts">
      {view.changeOrdersToPlace.map((co) => (
        <div key={co.id} className={box}>
          <p><strong className="tabular-nums">Not placed {usd(co.placeCents)}.</strong> Change order {co.number}: who pays?</p>
          {can ? <div className="mt-1 flex flex-wrap gap-2">{buyersFirst.map((p) => <Button key={p.id} variant="secondary" size="sm" className={`max-w-full ${co.payerId === p.id ? 'ring-2 ring-accent' : ''}`} onClick={() => void place(co, p.id)}><span className="truncate">{p.name}</span></Button>)}</div> : null}
        </div>
      ))}
      {view.lines.length > 0 && left > 0 ? (
        <div className={`${box} flex flex-wrap items-center justify-between gap-2`}>
          <p><strong className="tabular-nums">Not placed {usd(left)}.</strong> Nobody is down to pay this part of the contract yet.</p>
          {can ? <Button variant="secondary" size="sm" onClick={onAdd}>Add it</Button> : null}
        </div>
      ) : null}
      {view.over ? (
        <p className={box}>
          <strong className="tabular-nums">The plan is {usd(view.over.cents)} more than the contract.</strong>{' '}
          {view.over.owedBackCents === 0 ? 'Lower a line that is not billed yet.'
            : view.over.canLowerCents > 0 ? `Lower a line that is not billed yet by ${usd(view.over.canLowerCents)}. The other ${usd(view.over.owedBackCents)} is already billed, so it is owed back.`
              : 'Everything is already billed, so it is owed back.'}
        </p>
      ) : null}
      {view.overReleasedCents > 0 ? <p className={box}><strong className="tabular-nums">{usd(view.overReleasedCents)} more was given back than is held.</strong> A draw it came from was voided. Bill that draw again.</p> : null}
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
