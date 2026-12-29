'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'

import PapersWarning from '@/components/subs/PapersWarning'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { formatDate, formatDateShort } from '@/lib/format'
import { shrinkFileForUpload } from '@/lib/photo-shrink'
import { dollarsToCents } from '@/lib/purchase-orders'
import { BILL_IN_BOOKS, BILL_PAY_METHOD_LABEL, BILL_PAY_METHODS, billPill, creditLeftCents, owedCents, payableCents, type BillPayMethod, type TradeBill } from '@/lib/trade-bills'
import type { BillsView } from '@/lib/trade-bills-db'
import { billTone, usd, type BillAct } from './VendorBillsCard'

type Ready = Extract<BillsView, { ready: true }>
const typed = (cents: number) => (cents / 100).toFixed(2)

/** One bill: what it is and where it stands, then each fact on its own. Every change saves by itself. */
export default function BillSheet({ jobId, job, bill: b, view, startWithPayment, act, reload, isOurs, onClose }: { /** Null = a bill on a visit's order: no job, so no files. */ jobId: string | null; /** Said on the sheet, with a link, when it is opened away from the job. */ job?: { label: string; href: string | null }; bill: TradeBill; view: Ready; startWithPayment: boolean; act: BillAct; reload: () => Promise<void>; /** Did one of this person's own saves make this version? */ isOurs: (version: number) => boolean; onClose: () => void }) {
  const [paying, setPaying] = useState(startWithPayment)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [due, setDue] = useState(b.dueDate ?? '')
  const [held, setHeld] = useState(b.heldCents ? typed(b.heldCents) : '')
  const [askOk, setAskOk] = useState(false)
  const can = view.canEdit
  const canAttach = can && view.files.attach && !!b.costLineId
  // The boxes follow the bill. Someone else changed it: both show what is there now, so an old date is never saved over a newer one.
  // Our own save of one thing keeps what is being typed in the other.
  const [seen, setSeen] = useState({ version: b.version, due: b.dueDate, held: b.heldCents })
  if (seen.version !== b.version) {
    const other = !isOurs(b.version)
    setSeen({ version: b.version, due: b.dueDate, held: b.heldCents })
    if (other || seen.due !== b.dueDate) setDue(b.dueDate ?? '')
    if (other || seen.held !== b.heldCents) setHeld(b.heldCents ? typed(b.heldCents) : '')
  }

  const save = async (action: string, input: Record<string, unknown>, done?: string, quiet = false) => {
    // Leaving the date box saves it; the button tapped to leave must stay tappable (it waits its turn).
    if (!quiet) setBusy(true)
    setError(null)
    const r = await act(action, { bill_id: b.id, version: b.version, ...input }, done)
    if (!quiet) setBusy(false)
    if (!r.ok) setError(r.error ?? null)
    return r.ok
  }
  // Leaving the box saves it, and so does closing the sheet another way (Escape, a tap beside it). Once per change.
  const dueBox = useRef<HTMLInputElement>(null)
  const savingDue = useRef<string | null>(null)
  const saveDue = () => {
    if (!dueBox.current || dueBox.current.validity.badInput || due === (b.dueDate ?? '') || savingDue.current === due) return
    savingDue.current = due
    void save('set_due', { due_date: due || null }, 'Due date saved', true).then(() => { savingDue.current = null })
  }
  const upload = async (files: File[], waiver: boolean) => {
    if (!files[0] || !b.costLineId || busy) return
    setBusy(true)
    setError(null)
    const fd = new FormData()
    fd.append('file', await shrinkFileForUpload(files[0]))
    fd.append('job_cost_line_id', b.costLineId)
    // Another copy of the waiver is a new version of that file: the mark and the bank's draw request follow it.
    const again = waiver && b.waiver ? `/documents/${b.waiver.documentId}/replace` : null
    const res = await fetch(`/api/ops/jobs/${jobId}${again ?? '/cost-attachments'}`, { method: 'POST', body: fd }).catch(() => null)
    const json = (await res?.json().catch(() => null)) as { error?: string; document?: { id: string } } | null
    setBusy(false)
    if (!res?.ok || !json?.document) {
      // Someone else may have replaced or removed it first: show the bill as it is now behind the message.
      if (again) await reload()
      return setError(json?.error ?? 'The file did not upload. Try again.')
    }
    if (waiver && !again) await save('set_waiver', { document_id: json.document.id }, 'Waiver added')
    else await reload()
  }
  const voidIt = async () => {
    if (b.payments.length) return setError('A payment is recorded on this bill. Take the payment off first.')
    const cost = !b.costLineId ? '' : b.tiedCostCents == null ? 'Its cost comes off the job.' : b.partOfCost ? `Its ${usd(b.amountCents)} goes back to the cost it was part of.` : `The cost it was matched to stays on the job${b.tiedCostCents === b.amountCents ? '.' : `, back at ${usd(b.tiedCostCents)}.`}`
    if (!(await confirmDialog({ title: 'Void this bill?', description: `Do this only if it was entered by mistake. ${cost}`, confirmLabel: 'Void bill', destructive: true }))) return
    if (await save('void', {}, 'Bill voided')) onClose()
  }
  const link = (d: { documentId: string; filename: string }) => <a key={d.documentId} href={`/api/ops/jobs/${jobId}/documents/${d.documentId}/download`} target="_blank" rel="noreferrer" className="flex min-h-tap items-center break-all text-ui-base font-semibold text-ink underline">{d.filename}</a>

  if (paying && can) return <PaymentForm bill={b} view={view} act={act} onBack={startWithPayment ? onClose : () => setPaying(false)} onDone={onClose} />

  const rows: Array<[string, string]> = [
    [b.isCredit ? 'Credit' : 'Bill', usd(b.amountCents)],
    ...(b.settledCents > 0 ? [[b.isCredit ? 'Used' : 'Paid', usd(b.settledCents)] as [string, string]] : []),
    ...(b.isCredit ? [['Left to use', usd(creditLeftCents(b))] as [string, string]] : [['Still owed', usd(owedCents(b))] as [string, string]]),
    ...(b.billNumber ? [['Their invoice number', b.billNumber] as [string, string]] : []),
    ...(b.billDate ? [['Bill date', formatDate(b.billDate)] as [string, string]] : []),
    ...(b.quickBooks ? [['QuickBooks', b.quickBooks === 'needs_you' ? 'Needs you: an owner looks in Settings, QuickBooks' : BILL_IN_BOOKS[b.quickBooks]] as [string, string]] : []),
    ...(b.poLabel ? [['Purchase order', b.poLabel] as [string, string]] : []),
  ]
  const heldChanged = held.trim() !== (b.heldCents ? typed(b.heldCents) : '')
  const open = !b.isCredit && owedCents(b) > 0
  return (
    <Dialog open onOpenChange={(o) => { if (!o) { saveDue(); onClose() } }}>
      <DialogContent title={b.vendorName} showClose>
        <div className="flex flex-wrap gap-2"><Badge tone={billTone(b, view.today)}>{billPill(b, view.today)}</Badge>{b.okToPay ? <Badge tone="success">OK to pay</Badge> : null}{b.waitsOn && b.waitsOn.over !== 'removed' ? <Badge tone={b.waitsOn.over ? 'success' : 'warning'}>{b.waitsOn.over ? `${b.waitsOn.label} is paid` : `Waits on ${b.waitsOn.label}`}</Badge> : null}</div>
        <dl data-testid="bill-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-ui-base text-ink">
          {job ? <div className="contents"><dt className="self-center">For</dt><dd className="min-w-0 break-words text-right font-semibold">{job.href ? <Link href={job.href} className="inline-flex min-h-tap items-center underline">{job.label}</Link> : job.label}</dd></div> : null}
          {rows.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="min-w-0 break-words text-right font-semibold tabular-nums">{v}</dd></div>)}
        </dl>
        {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}

        {open && can ? (
          <div className="flex flex-col gap-2 rounded-box bg-inset p-3">
            {b.okToPay ? (
              <div className="flex items-center justify-between gap-3">
                <p className="text-ui-base text-ink">OK to pay{b.okToPay.by ? `, ${b.okToPay.by}` : ''}, {formatDateShort(b.okToPay.day)}</p>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save('ok_to_pay', { ok: false })}>Undo</Button>
              </div>
            ) : askOk ? (
              <>
                <PapersWarning note={b.papers} />
                <div className="flex gap-2">
                  <Button variant="secondary" className="flex-1" loading={busy} onClick={() => void save('ok_to_pay', { ok: true }, 'Marked OK to pay').then((ok) => ok && setAskOk(false))}>OK to pay anyway</Button>
                  <Button variant="secondary" onClick={() => setAskOk(false)}>Not yet</Button>
                </div>
              </>
            ) : <Button loading={busy} onClick={() => (b.papers ? setAskOk(true) : void save('ok_to_pay', { ok: true }, 'Marked OK to pay'))}>Mark OK to pay</Button>}
            {askOk ? null : payableCents(b) > 0 ? <Button variant={b.okToPay ? 'primary' : 'secondary'} onClick={() => setPaying(true)}>Record payment</Button> : <p className="text-ui-base text-ink">All that is left is held back. Lower the held amount to pay it.</p>}
          </div>
        ) : null}

        {b.payments.length ? (
          <div>
            <h3 className="text-ui-base font-semibold text-ink">Payments</h3>
            <ul data-testid="bill-payments" className="divide-y divide-surface-line">
              {b.payments.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-1 text-ui-base text-ink">
                  <span className="min-w-0 break-words"><strong className="tabular-nums">{usd(p.amountCents)}</strong> {formatDateShort(p.paidOn)}, {BILL_PAY_METHOD_LABEL[p.method].toLowerCase()}{p.checkNumber ? ` ${p.checkNumber}` : ''}{p.note ? `. ${p.note}` : ''}</span>
                  {can ? <Button size="sm" variant="secondary" disabled={busy} onClick={async () => { if (await confirmDialog({ title: `Take off this ${usd(p.amountCents)} payment?`, description: 'Do this only if it was recorded by mistake. It does not get money back.', confirmLabel: 'Take off', destructive: true })) void save('remove_payment', { payment_id: p.id }, 'Payment taken off') }}>Take off</Button> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {can ? (
          <div className="flex flex-col gap-3">
            {open ? (
              <>
                <Field label="Due date">{(f) => <Input {...f} type="date" value={due} onChange={(e) => setDue(e.target.value)} ref={dueBox} onBlur={saveDue} />}</Field>
                {view.draws.length || b.waitsOn ? (
                  <Field label="Waits on" hint="The draw that pays for it. You can still record a payment.">
                    {(f) => (
                      <Select {...f} value={b.waitsOn?.id ?? ''} disabled={busy} onChange={(e) => void save('waits_on', { line_id: e.target.value || null }, 'Saved')}>
                        <option value="">Nothing</option>
                        {b.waitsOn && !view.draws.some((d) => d.id === b.waitsOn?.id) ? <option value={b.waitsOn.id}>{b.waitsOn.label}{b.waitsOn.over === 'paid' ? ' (paid)' : ' (off the plan)'}</option> : null}
                        {view.draws.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </Select>
                    )}
                  </Field>
                ) : null}
                <Field label="Held back" hint="Money you keep until the work is right.">
                  {(f) => (
                    <div className="flex gap-2">
                      <Input {...f} inputMode="decimal" autoComplete="off" placeholder="0.00" className="tabular-nums" value={held} onChange={(e) => setHeld(e.target.value)} />
                      {heldChanged ? <Button variant="secondary" loading={busy} onClick={() => void save('set_held', { amount: held }, 'Saved')}>Save</Button> : null}
                    </div>
                  )}
                </Field>
              </>
            ) : null}
            {b.costLineId && view.codes.length ? (
              <Field label="Cost code" hint="Moves this bill in the budget. The amount stays the same.">
                {(f) => (
                  <Select {...f} value={b.costCode ?? ''} disabled={busy} onChange={(e) => e.target.value && void save('set_code', { cost_code: e.target.value }, 'Cost code saved')}>
                    {b.costCode ? null : <option value="">By its type</option>}
                    {view.codes.filter((c) => c.active || c.code === b.costCode).map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                  </Select>
                )}
              </Field>
            ) : null}
          </div>
        ) : null}

        {view.files.see ? <div>
          <h3 className="text-ui-base font-semibold text-ink">Their invoice</h3>
          {b.files.map(link)}
          {canAttach ? <FileDropZone compact multiple={false} disabled={busy} accept="application/pdf,image/*" label={b.files.length ? 'Add another file' : 'Drop their invoice here or tap to choose'} onFiles={(f) => void upload(f, false)} /> : b.files.length ? null : <p className="text-ui-base text-ink">No file yet.</p>}
        </div> : null}
        {b.isCredit || !view.files.see ? null : (
          <div>
            <h3 className="text-ui-base font-semibold text-ink">Signed lien waiver</h3>
            {b.waiver ? link(b.waiver) : null}
            {canAttach ? <FileDropZone compact multiple={false} disabled={busy} accept="application/pdf,image/*" label={b.waiver ? 'Replace the waiver' : 'Drop the waiver here or tap to choose'} onFiles={(f) => void upload(f, true)} /> : b.waiver ? null : <p className="text-ui-base text-ink">No waiver yet.</p>}
          </div>
        )}
        {can ? <Button variant="secondary" className="self-start" disabled={busy} onClick={() => void voidIt()}>Void this bill</Button> : null}
      </DialogContent>
    </Dialog>
  )
}

/** Writes down a payment a person already made. Part of a bill is fine. A credit from the same vendor can settle it too. */
function PaymentForm({ bill: b, view, act, onBack, onDone }: { bill: TradeBill; view: Ready; act: BillAct; onBack: () => void; onDone: () => void }) {
  const credits = view.bills.filter((c) => c.isCredit && c.vendorId === b.vendorId && creditLeftCents(c) > 0)
  const [how, setHow] = useState<BillPayMethod | `credit:${string}`>('check')
  const [amount, setAmount] = useState(typed(payableCents(b)))
  const [day, setDay] = useState(view.today)
  const [check, setCheck] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const key = useRef(crypto.randomUUID()) // one per open form: a double tap or a retry records once
  const going = useRef(false)
  const credit = how.startsWith('credit:') ? how.slice(7) : null
  // Where the bill stands once this is saved. Nothing shows for an amount that would be refused.
  const paying = dollarsToCents(amount)
  const most = credit ? Math.min(payableCents(b), creditLeftCents(credits.find((c) => c.id === credit) ?? b)) : payableCents(b)
  const after = paying !== null && paying > 0 && paying <= most ? { ...b, settledCents: b.settledCents + paying } : null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (going.current) return
    going.current = true
    setBusy(true)
    setError(null)
    const body = { bill_id: b.id, amount, paid_on: day, note, key: key.current, ...(credit ? { credit_bill_id: credit } : { method: how, check_number: how === 'check' ? check : '' }) }
    const done = credit ? 'Credit used' : 'Payment recorded'
    let r = await act('record_payment', body, done)
    if (r.needsConfirm) {
      if (await confirmDialog({ title: r.error ?? 'Record it again?', description: `Check ${check.trim()} is on another payment on this bill.`, confirmLabel: 'Record it again' })) r = await act('record_payment', { ...body, confirm_check: true }, done)
      else r = { ok: false, error: 'Not recorded. Check the check number.' }
    }
    going.current = false
    setBusy(false)
    if (r.ok) onDone()
    else setError(r.openCents !== undefined ? `${r.error} You can record up to ${usd(r.openCents)}.` : r.error ?? 'That did not save. Try again.')
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onBack() }}>
      <DialogContent title="Record payment" description={`${b.vendorName}${b.billNumber ? ` #${b.billNumber}` : ''}. This writes down what you paid. It does not send money${view.quickBooks ? ' or mark it paid in QuickBooks' : ''}.`} showClose>
        <form noValidate onSubmit={submit} className="flex flex-col gap-3">
          {b.okToPay ? null : <p className="text-ui-base font-semibold text-ink">This bill is not marked OK to pay.</p>}
          {b.waitsOn && !b.waitsOn.over ? <p className="text-ui-base font-semibold text-ink">It waits on {b.waitsOn.label}.</p> : null}
          <Field label="Amount" hint={b.heldCents ? `${usd(payableCents(b))} can be paid now. ${usd(b.heldCents)} is held back.` : `${usd(owedCents(b))} is owed. Part of it is fine.`}>
            {(f) => <Input {...f} inputMode="decimal" autoComplete="off" className="tabular-nums" value={amount} onChange={(e) => setAmount(e.target.value)} />}
          </Field>
          <Field label={credit ? 'Day used' : 'Day paid'}>{(f) => <Input {...f} type="date" max={view.today} value={day} onChange={(e) => setDay(e.target.value)} />}</Field>
          <Field label="How">
            {(f) => (
              <Select {...f} value={how} onChange={(e) => {
                const v = e.target.value as typeof how
                setHow(v)
                const c = v.startsWith('credit:') ? credits.find((x) => x.id === v.slice(7)) : null
                if (c) setAmount(typed(Math.min(payableCents(b), creditLeftCents(c))))
              }}>
                {BILL_PAY_METHODS.map((m) => <option key={m} value={m}>{BILL_PAY_METHOD_LABEL[m]}</option>)}
                {credits.map((c) => <option key={c.id} value={`credit:${c.id}`}>Vendor credit{c.billNumber ? ` #${c.billNumber}` : ''}, {usd(creditLeftCents(c))} left</option>)}
              </Select>
            )}
          </Field>
          {how === 'check' ? <Field label="Check number">{(f) => <Input {...f} inputMode="numeric" maxLength={40} value={check} onChange={(e) => setCheck(e.target.value)} />}</Field> : null}
          <Field label="Note (optional)">{(f) => <Input {...f} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
          {after ? <p data-testid="bill-after" className="text-ui-base font-semibold tabular-nums text-ink">After this: {usd(payableCents(after))} due now{owedCents(after) > payableCents(after) ? `, ${usd(owedCents(after) - payableCents(after))} held` : ''}</p> : null}
          <DialogFooter><Button type="submit" loading={busy}>{credit ? 'Use the credit' : 'Record payment'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
