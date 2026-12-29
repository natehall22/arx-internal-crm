'use client'

import { useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/field'
import InvoiceDetailModal from '@/components/ops/InvoiceDetailModal'
import { hasDrawRequest } from '@/lib/funding/draw-request'
import { heldFor, paymentPayerOf, type FundingLine, type FundingView } from '@/lib/funding/plan'
import { ymdLabel } from '@/lib/ymd-label'
import { Sheet } from '@/components/ui/form-sheet'
import { MoneyField, PayerSelect, StageSelect } from './FundingForms'
import { dollarsText, pillOf, typedCents, usd, type Act, type ReadyState } from './shared'

type Mode = 'look' | 'ask' | 'answer' | 'back' | 'edit' | 'invoice'

/** One line of the plan: what it is, where it stands, and the one next thing. The rest sits behind small buttons. */
export default function LineSheet({ jobId, line: l, view, stages, can, startAtStep, act, onClose, onSend, onPay }: {
  jobId: string
  line: FundingLine; view: FundingView; stages: ReadyState['stages']; can: boolean
  /** Opened from the line's own button: straight to the question. */
  startAtStep: boolean
  act: Act; onClose: () => void; onSend: () => void; onPay: (invoiceId: string) => void
}) {
  const [mode, setMode] = useState<Mode>(startAtStep && l.can.approve ? 'answer' : startAtStep && l.can.ask ? 'ask' : 'look')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const back = () => setMode('look')
  const does = async (action: string, input: Record<string, unknown>, done?: string, close = true) => {
    setBusy(true)
    const r = await act(action, { line_id: l.id, version: l.version, ...input }, done)
    setBusy(false)
    setError(r.ok ? null : r.error ?? null)
    if (r.ok && close) onClose()
  }

  if (can && mode === 'ask') return <AskForm jobId={jobId} line={l} act={act} onClose={startAtStep ? onClose : back} onDone={onClose} />
  if (can && mode === 'answer') return <AnswerForm line={l} view={view} act={act} onClose={startAtStep ? onClose : back} onDone={onClose} />
  if (can && mode === 'back') return <PullBackForm line={l} act={act} onClose={back} onDone={onClose} />
  if (can && mode === 'edit') return <EditForm line={l} view={view} stages={stages} act={act} onClose={back} onDone={onClose} />
  if (mode === 'invoice' && l.invoice) return <InvoiceDetailModal invoiceId={l.invoice.id} onClose={onClose} />

  const [tone, word] = pillOf(l)
  const facts: Array<[string, string]> = [
    ['Who pays', l.viaClient ? `${l.payerName}, through the client` : l.payerName],
    ['Planned', usd(l.amountCents)],
    ...(l.askedCents !== null ? [['Asked for', `${usd(l.askedCents)}${l.askedOn ? `, ${ymdLabel(l.askedOn)}` : ''}`]] as Array<[string, string]> : []),
    ...(l.approvedCents !== null ? [['Approved', `${usd(l.approvedCents)}${l.approvedOn ? `, ${ymdLabel(l.approvedOn)}` : ''}`]] as Array<[string, string]> : []),
    ...(l.heldCents > 0 ? [[l.invoice ? 'Held back' : 'Will be held back', `− ${usd(l.heldCents)}`]] as Array<[string, string]> : []),
    ...(l.invoice ? [['Billed', `${usd(l.invoice.billedCents)}, ${l.invoice.number}`]] as Array<[string, string]> : l.heldCents > 0 ? [['To bill', usd(l.netCents)]] as Array<[string, string]> : []),
    ...(l.invoice ? [['Received', usd(l.invoice.paidCents)]] as Array<[string, string]> : []),
    ...(l.stageName ? [['After', `${l.stageName}${l.stageDone ? ', done' : ', not done yet'}`]] as Array<[string, string]> : []),
    ...(l.state === 'part_paid' && l.invoice ? [['Still owed', usd(l.invoice.owedCents)]] as Array<[string, string]> : []),
  ]
  // A draw the client never sees until they are marked for the rest of it.
  const lenderDraw = (l.payerKind === 'bank' || l.payerKind === 'investor') && !l.viaClient
  const remove = async () => {
    const text = l.invoice ? 'The invoice stays as it is.' : 'You can add it again any time.'
    if (await confirmDialog({ title: `Take “${l.label}” off the plan?`, description: text, confirmLabel: 'Take off', destructive: true })) void does('remove_line', {}, 'Taken off')
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={l.label} showClose>
        <div><Badge tone={tone}>{word}</Badge></div>
        <dl data-testid="funding-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-ui-base text-ink">
          {facts.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="min-w-0 break-words text-right font-semibold tabular-nums">{v}</dd></div>)}
        </dl>

        {l.invoiceDiffCents !== 0 && l.invoice ? (
          <div className="rounded-box border border-amber-300 bg-amber-50 p-3 text-base text-gray-900">
            <p>The invoice bills {usd(l.invoice.billedCents)}. The plan says {usd(l.netCents)}.</p>
            {can ? <Button variant="secondary" size="sm" className="mt-2" disabled={busy} onClick={() => void does('match_invoice', {}, 'Plan updated')}>Use the invoice’s amount</Button> : null}
          </div>
        ) : null}
        {can && l.can.markShort ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-ui-base font-semibold text-ink">Who owes the other {usd(l.invoice?.owedCents ?? 0)}?</p>
            <div className="flex flex-wrap gap-2">
              {view.payers.filter((p) => p.kind !== 'own_money').map((p) => {
                const client = lenderDraw && paymentPayerOf(p) === 'homeowner'
                return (
                <Button key={p.id} variant="secondary" size="sm" aria-pressed={l.shortPayerId === p.id} disabled={busy} className={`max-w-full ${l.shortPayerId === p.id ? 'ring-2 ring-accent' : ''}`} onClick={() => void does('mark_short', { payer_id: l.shortPayerId === p.id ? null : p.id }, undefined, false)}><span className={client ? 'whitespace-normal text-left' : 'truncate'}>{p.name}{client ? ' (will see it and get the bill)' : ''}</span></Button>
                )
              })}
            </div>
            {l.checkWhoPaid ? <p className="rounded-box border border-amber-300 bg-amber-50 p-3 text-base font-semibold text-gray-900">Nobody else has paid on this draw. Check who paid.</p> : lenderDraw ? <p className="text-ui-base text-ink">The client is shown only “Rest of {l.label}, {usd(l.invoice?.owedCents ?? 0)}”: in their portal, in the email, and in late reminders.</p> : null}
          </div>
        ) : null}
        {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}

        <div className="mt-1 flex flex-col gap-2">
          {can && l.can.approve ? <Button onClick={() => setMode('answer')}>{l.payerKind === 'bank' ? 'Bank’s answer' : 'Investor’s answer'}</Button> : null}
          {can && l.can.ask ? <Button onClick={() => setMode('ask')}>Ask {l.payerName} for it</Button> : null}
          {can && l.can.bill ? <Button loading={busy} onClick={() => void does('bill', {}, 'Invoice made. Send it next.')}>Make the invoice for {usd(l.netCents)}</Button> : null}
          {can && l.state === 'invoice_draft' ? <Button onClick={onSend}>Send the invoice</Button> : null}
          {can && l.invoice && (l.state === 'billed' || l.state === 'part_paid') ? <Button onClick={() => onPay(l.invoice!.id)}>Record payment</Button> : null}
          {can && l.invoice && l.shortPayerId && l.paidBy === 'homeowner' ? <Button variant="secondary" onClick={onSend}>Email the {usd(l.invoice.owedCents)} to the client</Button>
            : can && l.invoice && !l.invoice.emailed && (l.state === 'billed' || l.state === 'part_paid') ? <Button variant="secondary" onClick={onSend}>Email the invoice</Button> : null}
          <div className="grid grid-cols-2 gap-2 empty:hidden">
            {hasDrawRequest(l) ? <DrawLink jobId={jobId} lineId={l.id} /> : null}
            {l.invoice ? <Button variant="secondary" onClick={() => setMode('invoice')}>Open invoice</Button> : null}
            {can && l.can.pullBack ? <Button variant="secondary" onClick={() => setMode('back')}>Pull it back</Button> : null}
            {can && l.can.edit ? <Button variant="secondary" onClick={() => setMode('edit')}>Change</Button> : null}
            {can && l.can.remove ? <Button variant="secondary" disabled={busy} onClick={() => void remove()}>Take off</Button> : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Sheet closes itself after a save; `finish` tells that apart from Close. */
function useFinish(onClose: () => void, onDone: () => void) {
  const [state] = useState({ saved: false })
  return { close: () => (state.saved ? onDone() : onClose()), saved: () => { state.saved = true; return null } }
}
type FormProps = { line: FundingLine; act: Act; onClose: () => void; onDone: () => void }

function DayField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <Field label={label} hint="Leave empty for today.">{(f) => <Input {...f} type="date" value={value} onChange={(e) => onChange(e.target.value)} />}</Field>
}

/** The page to print for the bank, in its own tab: the plan stays open to mark it as asked. */
function DrawLink({ jobId, lineId, className }: { jobId: string; lineId: string; className?: string }) {
  return <Button asChild variant="secondary" className={className}><a href={`/ops/jobs/${jobId}/draw/${lineId}`} target="_blank" rel="noreferrer">Draw request to print</a></Button>
}

function AskForm({ jobId, line: l, act, onClose, onDone }: FormProps & { jobId: string }) {
  const [on, setOn] = useState('')
  const fin = useFinish(onClose, onDone)
  const save = async () => {
    const r = await act('ask', { line_id: l.id, version: l.version, on: on || null }, 'Marked as asked')
    return r.ok ? fin.saved() : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title={`Ask for ${l.label}`} save={save} saveLabel="Mark as asked" onClose={fin.close}>
      <p className="text-ui-base text-ink">{l.payerName}: <strong className="tabular-nums">{usd(l.amountCents)}</strong>{l.heldCents > 0 ? <span className="tabular-nums">. They hold back {usd(l.heldCents)} and send {usd(l.netCents)}</span> : null}.</p>
      {l.stageName && !l.stageDone ? <p className="text-ui-base text-ink">{l.stageName} is not marked done yet.</p> : null}
      <DrawLink jobId={jobId} lineId={l.id} />
      <p className="text-ui-base text-ink">Nothing is sent from here. This records that you asked.</p>
      <DayField label="Day you asked" value={on} onChange={setOn} />
    </Sheet>
  )
}

function AnswerForm({ line: l, view, act, onClose, onDone }: FormProps & { view: FundingView }) {
  const payer = view.payers.find((p) => p.id === l.payerId)
  const [approved, setApproved] = useState(dollarsText(l.amountCents))
  const [typedHeld, setTypedHeld] = useState<string | null>(null)
  const [on, setOn] = useState('')
  const [rest, setRest] = useState(l.payerId)
  const fin = useFinish(onClose, onDone)
  const cents = typedCents(approved)
  const usual = cents === null ? null : cents === l.amountCents ? l.heldCents : heldFor(l.kind, cents, payer?.held_bps ?? 0)
  const held = typedHeld === null ? usual : typedHeld.trim() === '' ? 0 : typedCents(typedHeld)
  const left = cents !== null && cents < l.amountCents ? l.amountCents - cents : 0
  const save = async () => {
    if (!cents) return 'Enter what was approved. If the answer was no, close this and pull it back.'
    if (cents > l.amountCents) return `You asked for ${usd(l.amountCents)}. It can’t be more.`
    if (held === null || held >= cents) return 'Check the amount held.'
    const r = await act('approve', { line_id: l.id, version: l.version, approved_cents: cents, held_cents: typedHeld === null ? null : held, on: on || null, rest_payer_id: left > 0 ? rest : null }, 'Invoice made. Send it next.')
    return r.ok ? fin.saved() : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title={l.label} save={save} saveLabel="Make the invoice" onClose={fin.close}>
      <p className="text-ui-base text-ink">What {l.payerName} approved. Asked for <strong className="tabular-nums">{usd(l.askedCents ?? l.amountCents)}</strong>.</p>
      <div className="grid grid-cols-2 items-end gap-3">
        <MoneyField label={l.kind === 'release' ? 'Approved' : 'Approved, before held back'} value={approved} onChange={setApproved} />
        {l.kind === 'release' ? null : <MoneyField label="Held back" value={typedHeld ?? (usual === null ? '' : dollarsText(usual))} onChange={setTypedHeld} />}
      </div>
      {cents && held !== null && held < cents ? (
        <div data-testid="funding-will-bill" className="rounded-box bg-inset p-3 text-ui-base text-ink">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            {([['Approved', cents], ...(l.kind === 'release' ? [] : [['Held back', held]]), ['Invoice amount', cents - held], ['Not approved', left]] as Array<[string, number]>).map(([k, v]) => (
              <div key={k} className="contents"><dt>{k}</dt><dd className="text-right font-semibold tabular-nums">{usd(v)}</dd></div>
            ))}
          </dl>
          {l.viaClient ? <p className="mt-1">The invoice goes to the client, who gets the bank’s money.</p> : null}
        </div>
      ) : null}
      {left > 0 ? (
        <>
          <p className="text-ui-base text-ink">The other <strong className="tabular-nums">{usd(left)}</strong> becomes its own line, so nothing is lost.</p>
          <PayerSelect label="Who pays the rest" payers={view.payers} value={rest} onChange={setRest} />
        </>
      ) : null}
      <DayField label="Day it was approved" value={on} onChange={setOn} />
    </Sheet>
  )
}

function PullBackForm({ line: l, act, onClose, onDone }: FormProps) {
  const [reason, setReason] = useState('')
  const fin = useFinish(onClose, onDone)
  const save = async () => {
    const r = await act('pull_back', { line_id: l.id, version: l.version, reason: reason.trim() || null }, 'Pulled back')
    return r.ok ? fin.saved() : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title={`Pull back ${l.label}`} save={save} saveLabel="Pull it back" onClose={fin.close}>
      <p className="text-ui-base text-ink">It goes back to not ready. Then you can change it and ask again.</p>
      <Field label="Why (optional)">{(f) => <Input {...f} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}</Field>
    </Sheet>
  )
}

function EditForm({ line: l, view, stages, act, onClose, onDone }: FormProps & { view: FundingView; stages: ReadyState['stages'] }) {
  const [label, setLabel] = useState(l.label)
  const [amount, setAmount] = useState(dollarsText(l.amountCents))
  const [payerId, setPayerId] = useState(l.payerId)
  const [stage, setStage] = useState(l.stageKey ?? '')
  const fin = useFinish(onClose, onDone)
  const save = async () => {
    const cents = typedCents(amount)
    if (!label.trim()) return 'Give it a name.'
    if (!cents) return 'Enter an amount above zero.'
    const r = await act('edit_line', { line_id: l.id, version: l.version, label: label.trim(), amount_cents: cents, payer_id: payerId, stage_key: stage || null }, 'Saved')
    return r.ok ? fin.saved() : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title={`Change ${l.label}`} save={save} onClose={fin.close}>
      <Field label="Name">{(f) => <Input {...f} value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />}</Field>
      <MoneyField label="Amount" value={amount} onChange={setAmount} />
      <PayerSelect payers={view.payers} value={payerId} onChange={setPayerId} />
      {stages.length > 0 ? <StageSelect stages={stages} value={stage} onChange={setStage} /> : null}
    </Sheet>
  )
}
