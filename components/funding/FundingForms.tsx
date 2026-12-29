'use client'

import { useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/field'
import { LINE_KIND_LABELS, PAYER_KIND_LABELS, splitEvenly, type FundingLine, type FundingPayer, type FundingView, type LineKind, type PayerKind } from '@/lib/funding/plan'
import { paymentPayerLabel } from '@/lib/payment-options'
import { dollarsText, newKey, pct, typedCents, usd, type Act, type ReadyState } from './shared'

/** One sheet with one Save. A double tap saves once; an error stays on the sheet with what was typed. */
export function Sheet({ title, save, saveLabel = 'Save', onClose, extra, children }: { title: string; /** null = saved; text = why not. */ save: () => Promise<string | null>; saveLabel?: string; onClose: () => void; extra?: ReactNode; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const going = useRef(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (going.current) return
    going.current = true
    setBusy(true)
    setError(null)
    const problem = await save()
    going.current = false
    setBusy(false)
    if (problem === null) onClose()
    else setError(problem)
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={title} showClose>
        <form noValidate onSubmit={submit} className="flex flex-col gap-3">
          {children}
          {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
          <DialogFooter>
            {extra}
            <Button type="submit" loading={busy}>{saveLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function MoneyField({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return <Field label={label} hint={hint}>{(f) => <Input {...f} inputMode="decimal" autoComplete="off" placeholder="0.00" value={value} onChange={(e) => onChange(e.target.value)} className="tabular-nums" />}</Field>
}

export function PayerSelect({ label = 'Who pays', payers, value, onChange }: { label?: string; payers: ReadonlyArray<Pick<FundingPayer, 'id' | 'name' | 'kind'>>; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label}>
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          {payers.map((p) => <option key={p.id} value={p.id}>{p.name} ({PAYER_KIND_LABELS[p.kind].toLowerCase()})</option>)}
        </Select>
      )}
    </Field>
  )
}

/** Percent typed as text → what the API takes, or a sentence. */
const badPercent = (v: string) => (v.trim() === '' || (/^\d{1,2}(\.\d{1,2})?$/.test(v.trim()) && Number(v) <= 50) ? null : 'The percent held is 0 to 50.')

function BankFields({ loan, setLoan, held, setHeld, pays, setPays, more }: { loan: string; setLoan: (v: string) => void; held: string; setHeld: (v: string) => void; pays: string; setPays: (v: string) => void; more?: boolean }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Loan number">{(f) => <Input {...f} value={loan} maxLength={60} onChange={(e) => setLoan(e.target.value)} />}</Field>
        <Field label="Percent held back" hint="Also called retainage.">{(f) => <Input {...f} inputMode="decimal" value={held} onChange={(e) => setHeld(e.target.value)} placeholder="0" />}</Field>
      </div>
      {more ? <p className="text-ui-sm text-ink">A new percent counts for draws not asked for yet.</p> : null}
      <Field label="The money goes to">
        {(f) => <Select {...f} value={pays} onChange={(e) => setPays(e.target.value)}><option value="us">Us</option><option value="client">The client, who pays us</option></Select>}
      </Field>
    </>
  )
}

/** The first plan: the buyer, the bank if there is one, and who paid for the invoices already on the job. */
export function StartForm({ start, act, onClose }: { start: NonNullable<ReadyState['start']>; act: Act; onClose: () => void }) {
  const [buyer, setBuyer] = useState(start.customerName ?? '')
  const [loan, setLoan] = useState(true)
  const [bank, setBank] = useState('')
  const [loanNumber, setLoanNumber] = useState('')
  const [held, setHeld] = useState('')
  const [pays, setPays] = useState('us')
  const [rows, setRows] = useState(() => start.invoices.map((i) => ({ id: i.id, by: 'buyer', held: '', label: (i.description || `Invoice ${i.number}`).slice(0, 120) })))
  const set = (id: string, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)))

  const save = async () => {
    if (!buyer.trim()) return 'Enter the buyer’s name.'
    if (loan && !bank.trim()) return 'Enter the bank’s name, or turn the loan off.'
    if (loan && badPercent(held)) return badPercent(held)
    const adopt = []
    for (const r of rows) {
      const byBank = loan && r.by === 'bank'
      const heldCents = byBank && r.held.trim() ? typedCents(r.held) : 0
      if (heldCents === null) return `Check the amount held on “${r.label}”.`
      if (!r.label.trim()) return 'Give each invoice a name.'
      adopt.push({ invoice_id: r.id, payer: byBank ? 1 : 0, kind: byBank ? 'draw' : 'deposit', label: r.label.trim(), held_cents: heldCents })
    }
    const r = await act('start', {
      payers: [{ kind: 'buyer', name: buyer.trim() }, ...(loan ? [{ kind: 'bank', name: bank.trim(), loan_number: loanNumber, held_percent: held.trim() || 0, pays }] : [])],
      adopt,
    }, 'Funding plan started')
    return r.ok ? null : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title="Set up funding" save={save} saveLabel="Start the plan" onClose={onClose}>
      <p className="text-ui-base text-ink">Contract <strong className="tabular-nums">{usd(start.contractCents)}</strong></p>
      <Field label="Buyer">{(f) => <Input {...f} value={buyer} maxLength={120} onChange={(e) => setBuyer(e.target.value)} />}</Field>
      <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink"><input type="checkbox" className="h-5 w-5" checked={loan} onChange={(e) => setLoan(e.target.checked)} /> A bank loan pays part of it</label>
      {loan ? (
        <>
          <Field label="Bank">{(f) => <Input {...f} value={bank} maxLength={120} onChange={(e) => setBank(e.target.value)} />}</Field>
          <BankFields loan={loanNumber} setLoan={setLoanNumber} held={held} setHeld={setHeld} pays={pays} setPays={setPays} />
        </>
      ) : null}
      {rows.length > 0 ? (
        <div className="flex flex-col gap-3" data-testid="funding-start-invoices">
          <p className="text-ui-base font-semibold text-ink">Invoices already on this job</p>
          {rows.map((r, i) => (
            <div key={r.id} className="flex flex-col gap-2 rounded-box bg-inset p-3">
              <p className="text-ui-base text-ink">{start.invoices[i].number}, <strong className="tabular-nums">{usd(start.invoices[i].cents)}</strong></p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="Name on the plan">{(f) => <Input {...f} value={r.label} maxLength={120} onChange={(e) => set(r.id, { label: e.target.value })} />}</Field>
                {loan ? <Field label="Who pays it">{(f) => <Select {...f} value={r.by} onChange={(e) => set(r.id, { by: e.target.value })}><option value="buyer">Buyer</option><option value="bank">Bank</option></Select>}</Field> : null}
              </div>
              {loan && r.by === 'bank' ? <MoneyField label="Held back on top of this invoice" value={r.held} onChange={(v) => set(r.id, { held: v })} /> : null}
            </div>
          ))}
        </div>
      ) : null}
    </Sheet>
  )
}

export function PayerForm({ payer, view, act, onClose }: { payer: FundingPayer | null; view: FundingView; act: Act; onClose: () => void }) {
  const key = useRef(newKey())
  const [kind, setKind] = useState<PayerKind>(payer?.kind ?? 'bank')
  const [name, setName] = useState(payer?.name ?? '')
  const [contact, setContact] = useState(payer?.contact_name ?? '')
  const [email, setEmail] = useState(payer?.contact_email ?? '')
  const [phone, setPhone] = useState(payer?.contact_phone ?? '')
  const [loan, setLoan] = useState(payer?.loan_number ?? '')
  const [held, setHeld] = useState(payer && payer.held_bps ? String(payer.held_bps / 100) : '')
  const [pays, setPays] = useState<string>(payer?.pays ?? 'us')
  const lender = kind === 'bank' || kind === 'investor'
  const inUse = payer ? view.lines.some((l) => l.payerId === payer.id) : false
  const totals = payer ? view.payers.find((p) => p.id === payer.id) : undefined

  const save = async () => {
    if (!name.trim()) return 'Enter a name.'
    if (lender && badPercent(held)) return badPercent(held)
    const r = await act('save_payer', {
      ...(payer ? { payer_id: payer.id, version: payer.version } : { key: key.current }),
      kind, name: name.trim(), contact_name: contact, contact_email: email, contact_phone: phone,
      ...(lender ? { loan_number: loan, held_percent: held.trim() || 0, pays } : { loan_number: '', held_percent: 0, pays: 'us' }),
    }, 'Saved')
    return r.ok ? null : r.error ?? 'Could not save. Try again.'
  }
  const [removeError, setRemoveError] = useState<string | null>(null)
  const remove = async () => {
    if (!payer || !(await confirmDialog({ title: `Take ${payer.name} off the plan?`, confirmLabel: 'Take off', destructive: true }))) return
    const r = await act('remove_payer', { payer_id: payer.id }, 'Taken off')
    if (r.ok) onClose()
    else setRemoveError(r.error ?? null)
  }
  return (
    <Sheet title={payer ? payer.name : 'Add who pays'} save={save} onClose={onClose} extra={payer && !inUse ? <Button type="button" variant="secondary" onClick={() => void remove()}>Take off</Button> : null}>
      {totals ? <p className="text-ui-base tabular-nums text-ink">{usd(totals.placedCents)} on the plan, {usd(totals.paidCents)} paid{totals.heldCents > 0 ? `, ${usd(totals.heldCents)} held` : ''}</p> : null}
      <Field label="This is">
        {(f) => <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as PayerKind)}>{Object.entries(PAYER_KIND_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</Select>}
      </Field>
      <Field label="Name">{(f) => <Input {...f} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
      {lender ? <BankFields loan={loan} setLoan={setLoan} held={held} setHeld={setHeld} pays={pays} setPays={setPays} more={!!payer} /> : null}
      {kind !== 'own_money' ? (
        <>
          <Field label="Contact">{(f) => <Input {...f} value={contact} maxLength={120} onChange={(e) => setContact(e.target.value)} />}</Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Email">{(f) => <Input {...f} type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />}</Field>
            <Field label="Phone">{(f) => <Input {...f} type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />}</Field>
          </div>
        </>
      ) : null}
      {removeError ? <p role="alert" className="text-ui-base font-semibold text-danger">{removeError}</p> : null}
    </Sheet>
  )
}

const MAX_DRAWS = 20

export function AddLinesForm({ state, act, onClose, onAddPayer }: { state: ReadyState; act: Act; onClose: () => void; onAddPayer: () => void }) {
  const view = state.view as FundingView
  const key = useRef(newKey())
  const bank = view.payers.find((p) => p.kind === 'bank' || p.kind === 'investor')
  const buyer = view.payers.find((p) => p.kind === 'buyer') ?? view.payers[0]
  const hasDeposit = view.lines.some((l) => l.kind === 'deposit')
  const [kind, setKind] = useState<Exclude<LineKind, 'release'>>(!hasDeposit ? 'deposit' : bank ? 'draw' : 'other')
  const [payerId, setPayerId] = useState((!hasDeposit ? buyer : bank ?? buyer)?.id ?? '')
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const [count, setCount] = useState('1')
  const [stage, setStage] = useState('')
  const drawsNow = view.lines.filter((l) => l.kind === 'draw' && !l.label.endsWith('(rest)')).length
  const n = kind === 'draw' ? Math.min(MAX_DRAWS, Math.max(1, Math.floor(Number(count)) || 1)) : 1
  const cents = typedCents(amount)
  const named = kind === 'draw' ? `Draw ${drawsNow + 1}` : LINE_KIND_LABELS[kind]
  const pieces = cents && n > 1 ? splitEvenly(cents, n) : null
  const pickKind = (k: Exclude<LineKind, 'release'>) => {
    setKind(k)
    const p = k === 'draw' ? bank ?? buyer : k === 'other' ? null : buyer
    if (p) setPayerId(p.id)
  }
  const save = async () => {
    if (!cents) return 'Enter an amount above zero.'
    if (pieces && pieces[0] <= 0) return 'That is too small to split into that many draws.'
    const lines = n > 1
      ? (pieces ?? []).map((c, i) => ({ payer_id: payerId, kind, label: `Draw ${drawsNow + i + 1}`, amount_cents: c }))
      : [{ payer_id: payerId, kind, label: label.trim() || named, amount_cents: cents, stage_key: stage || null }]
    const r = await act('add_lines', { key: key.current, lines }, n > 1 ? `${n} draws added` : 'Added')
    return r.ok ? null : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title="Add to the plan" save={save} saveLabel={n > 1 ? `Add ${n} draws` : 'Add'} onClose={onClose} extra={<Button type="button" variant="ghost" onClick={onAddPayer}>Add who pays</Button>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="What">{(f) => <Select {...f} value={kind} onChange={(e) => pickKind(e.target.value as Exclude<LineKind, 'release'>)}>{Object.entries(LINE_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field>
        {kind === 'draw' ? <Field label="How many draws">{(f) => <Input {...f} type="number" min={1} max={MAX_DRAWS} inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />}</Field> : null}
      </div>
      <PayerSelect payers={view.payers} value={payerId} onChange={setPayerId} />
      <MoneyField label={n > 1 ? 'Amount for all of them' : 'Amount'} value={amount} onChange={setAmount} hint={pieces ? `${usd(pieces[0])} each${pieces[n - 1] !== pieces[0] ? `, the last ${usd(pieces[n - 1])}` : ''}. Change any of them after.` : undefined} />
      {view.notPlacedCents > 0 && cents !== view.notPlacedCents ? <button type="button" onClick={() => setAmount(dollarsText(view.notPlacedCents))} className="min-h-tap self-start text-left text-ui-base font-semibold text-ink underline">Use what has no payer yet, {usd(view.notPlacedCents)}</button> : null}
      {n === 1 ? <Field label="Name">{(f) => <Input {...f} value={label} maxLength={120} placeholder={named} onChange={(e) => setLabel(e.target.value)} />}</Field> : null}
      {n === 1 && state.stages.length > 0 ? <StageSelect stages={state.stages} value={stage} onChange={setStage} /> : null}
    </Sheet>
  )
}

export function StageSelect({ stages, value, onChange }: { stages: ReadyState['stages']; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="When this step is done" hint="The plan tells you when it is time to ask.">
      {(f) => <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}><option value="">No step</option>{stages.map((s) => <option key={s.key} value={s.key}>{s.name}{s.done ? ' (done)' : ''}</option>)}</Select>}
    </Field>
  )
}

export function ReleaseForm({ payers, act, onClose }: { payers: FundingView['payers']; act: Act; onClose: () => void }) {
  const key = useRef(newKey())
  const [payerId, setPayerId] = useState(payers[0]?.id ?? '')
  const p = payers.find((x) => x.id === payerId)
  const [amount, setAmount] = useState(p ? dollarsText(p.releasableCents) : '')
  const save = async () => {
    const cents = typedCents(amount)
    if (!cents) return 'Enter an amount above zero.'
    if (p && cents > p.releasableCents) return `${p.name} holds ${usd(p.releasableCents)}.`
    const r = await act('release_held', { payer_id: payerId, amount_cents: cents, label: 'Held money', key: key.current }, 'Added to the plan')
    return r.ok ? null : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title="Release held money" save={save} saveLabel="Add to the plan" onClose={onClose}>
      {payers.length > 1 ? <PayerSelect label="Held by" payers={payers} value={payerId} onChange={(v) => { setPayerId(v); const q = payers.find((x) => x.id === v); if (q) setAmount(dollarsText(q.releasableCents)) }} /> : null}
      {p ? <p className="text-ui-base text-ink">{p.name} holds <strong className="tabular-nums">{usd(p.releasableCents)}</strong>.</p> : null}
      <MoneyField label="Amount" value={amount} onChange={setAmount} hint="Paid in two parts? Enter the first part now." />
    </Sheet>
  )
}

export function AdoptForm({ invoice, payers, act, onClose }: { invoice: FundingView['otherInvoices'][number]; payers: FundingView['payers']; act: Act; onClose: () => void }) {
  const choices = payers.filter((p) => p.kind !== 'own_money')
  const [payerId, setPayerId] = useState(choices[0]?.id ?? '')
  const [label, setLabel] = useState((invoice.description || `Invoice ${invoice.number}`).slice(0, 120))
  const [held, setHeld] = useState('')
  const p = choices.find((x) => x.id === payerId)
  const lender = p?.kind === 'bank' || p?.kind === 'investor'
  const save = async () => {
    const heldCents = lender && held.trim() ? typedCents(held) : 0
    if (heldCents === null) return 'Check the amount held.'
    if (!label.trim()) return 'Give it a name.'
    const r = await act('adopt_invoice', { invoice_id: invoice.id, payer_id: payerId, kind: lender ? 'draw' : 'other', label: label.trim(), held_cents: heldCents }, 'On the plan')
    return r.ok ? null : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title={`Invoice ${invoice.number}`} save={save} saveLabel="Put it on the plan" onClose={onClose}>
      <p className="text-ui-base text-ink">Bills <strong className="tabular-nums">{usd(invoice.cents)}</strong>. The invoice does not change.</p>
      <PayerSelect payers={choices} value={payerId} onChange={setPayerId} />
      <Field label="Name on the plan">{(f) => <Input {...f} value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />}</Field>
      {lender ? <MoneyField label={`Held back on top of this invoice${p && p.held_bps ? ` (${pct(p.held_bps)})` : ''}`} value={held} onChange={setHeld} /> : null}
    </Sheet>
  )
}

/** "$25,000 is already on this job. Use it for this invoice?" Two answers; nothing happens without one. */
export function JobMoneyForm({ line, money, act, onClose, onSend }: { line: FundingLine; money: NonNullable<ReadyState['jobMoney']>; act: Act; onClose: () => void; onSend: () => void }) {
  const bills = line.invoice?.owedCents ?? line.netCents
  const from = money.payers.length === 1 ? ` from the ${paymentPayerLabel('home_builder', money.payers[0]).toLowerCase()}` : ''
  const left = bills - money.cents
  const save = async () => {
    const r = await act('use_job_money', { line_id: line.id, cents: money.cents }, left > 0 ? 'Used. Send the invoice for the rest.' : 'Used for this invoice')
    return r.ok ? null : r.error ?? 'Could not save. Try again.'
  }
  return (
    <Sheet title={line.label} save={save} saveLabel="Use it" onClose={onClose} extra={<Button type="button" variant="secondary" onClick={onSend}>No, send the invoice</Button>}>
      <p className="text-ui-base text-ink"><strong className="tabular-nums">{usd(money.cents)}</strong>{from} is already on this job and not on an invoice. Use it for this invoice of <strong className="tabular-nums">{usd(bills)}</strong>?</p>
      <p className="text-ui-base text-ink">{left > 0 ? `The other ${usd(left)} stays to be paid.` : left < 0 ? `The other ${usd(-left)} stays on the job.` : 'It pays the invoice in full.'} Nothing is emailed.</p>
    </Sheet>
  )
}
