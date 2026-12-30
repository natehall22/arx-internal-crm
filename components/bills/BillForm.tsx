'use client'

import { FileText } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { toast } from '@/components/ui/toast'
import { api } from '@/components/project-tools/ui'
import { usd } from '@/components/project-tools/VendorBillsCard'
import { dueFromTerms, nearlySameName, shortDay, termsText, whereBillGoes, type BillTerms, type CostChoice, type EntryAsk, type EntrySupplier } from '@/lib/bill-entry'
import type { Entered, EntryForm, JobPick } from '@/lib/bill-entry-db'
import { cn } from '@/lib/cn'
import { attachCostFile, sendCostFile, type SentCostFile } from '@/lib/cost-file-upload'
import { formatDate } from '@/lib/format'
import { JOB_COST_TYPE_LABELS } from '@/lib/job-cost-ledger'
import { dollarsToCents } from '@/lib/purchase-orders'
import { PickBox } from './PickBox'

/** After the form turns into a question, taps are ignored this long: the second half of a slow double tap is not an answer. */
const UNREAD_MS = 600
const COST_TYPES = ['material', 'subcontractor', 'labor', 'permit', 'other'] as const
const NO_TERMS: BillTerms = { days: null, day: null }
type Answer = { tie?: string; tie_cents?: number; /** Only part of that cost. */ part?: boolean; not?: string[]; over_billed_cents?: number }
type Reply = Partial<Entered> & { ask?: EntryAsk }

const jobTitle = (j: JobPick) => [j.number, j.customer].filter(Boolean).join(' · ') || j.address || 'Job'
const jobDetail = (j: JobPick) => [j.customer || j.number ? j.address : null, j.cancelled ? 'Cancelled job' : null].filter(Boolean).join(' · ') || null

/**
 * Type in one supplier bill, once. It asks before it saves (already entered? is this the bill for a cost that is there?), the file goes up before
 * the bill is saved, and it always says where the bill goes. One key per form: a double tap or a retry makes one bill.
 */
export default function BillForm({ jobId, onClose, onSaved, onOpen }: { jobId: string | null; onClose: () => void; onSaved: () => void; /** Show a bill that is already here. */ onOpen: (billId: string) => void }) {
  const [form, setForm] = useState<EntryForm | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [supplier, setSupplier] = useState<EntrySupplier | null>(null)
  const [newSupplier, setNewSupplier] = useState<string | null>(null)
  const [supplierTyped, setSupplierTyped] = useState('')
  const [number, setNumber] = useState('')
  const [date, setDate] = useState('')
  const [amount, setAmount] = useState('')
  const [due, setDue] = useState('')
  /** The person typed a due date: terms never write over it. */
  const [dueByHand, setDueByHand] = useState(false)
  const [costType, setCostType] = useState<string>('material')
  const [job, setJob] = useState<JobPick | null>(null)
  const [jobTyped, setJobTyped] = useState('')
  const [jobs, setJobs] = useState<JobPick[] | null>(null)
  const [jobsFailed, setJobsFailed] = useState(false)
  const [ask, setAsk] = useState<EntryAsk | null>(null)
  const [answer, setAnswer] = useState<Answer>({})
  const [error, setError] = useState<{ text: string; field?: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /** Saved, but its file is not on it yet. */
  const [fileLeft, setFileLeft] = useState<{ sent: SentCostFile; costLineId: string } | null>(null)
  const key = useRef(crypto.randomUUID())
  const sent = useRef<{ file: File; slot: SentCostFile } | null>(null)
  const going = useRef(false)
  const readyAt = useRef(0)
  const again = useRef(false)

  const load = () => {
    setLoadError(null)
    void api<EntryForm>(`/api/ops/bills/form${jobId ? `?job=${jobId}` : ''}`, { cache: 'no-store' }).then((r) => {
      if (!r.ok) return setLoadError(r.data.error ?? 'Could not load this. Try again.')
      setForm(r.data)
      setJob((j) => j ?? r.data.job)
    })
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per form
  useEffect(load, [])

  // Jobs as they type; only the newest answer counts.
  const asked = useRef(0)
  useEffect(() => {
    const q = jobTyped.trim()
    const mine = ++asked.current
    setJobs(null)
    setJobsFailed(false)
    if (q.length < 2) return
    const t = setTimeout(() => {
      void api<{ jobs: JobPick[] }>(`/api/ops/bills/form?q=${encodeURIComponent(q)}`, { cache: 'no-store' }).then((r) => {
        if (mine !== asked.current) return
        if (r.ok) setJobs(r.data.jobs)
        else setJobsFailed(true)
      })
    }, 250)
    return () => clearTimeout(t)
  }, [jobTyped])

  /** What was answered was about the bill as it was then. */
  const changed = () => { setAnswer({}); setError(null) }
  const fillDue = (billDate: string, terms: BillTerms) => { if (!dueByHand) setDue(billDate ? dueFromTerms(billDate, terms) ?? '' : '') }
  const pickSupplier = (s: EntrySupplier) => {
    setSupplier(s); setNewSupplier(null); setSupplierTyped(''); changed()
    setCostType(s.type === 'sub' ? 'subcontractor' : 'material')
    fillDue(date, s.terms)
  }
  const addSupplier = async (name: string) => {
    const near = form?.suppliers.find((s) => nearlySameName(s.name, name))
    if (near && !(await confirmDialog({ title: `Is it ${near.name}?`, description: `${near.name} is already on your list. A second name splits what you owe them.`, confirmLabel: `No, add “${name}”`, cancelLabel: `Use ${near.name}`, cancelIsMain: true }))) return pickSupplier(near)
    setNewSupplier(name); setSupplier(null); changed()
    setCostType('material')
  }

  const q = supplierTyped.trim().toLowerCase()
  const found = (form?.suppliers ?? []).filter((s) => s.name.toLowerCase().includes(q))
  const exact = found.some((s) => s.name.toLowerCase() === q.replace(/\s+/g, ' '))
  const goes = form ? whereBillGoes(form.goesTo, date || null) : null
  const cents = dollarsToCents(amount)
  const name = supplier?.name ?? newSupplier ?? ''
  const typedAnything = !!(supplier || newSupplier || supplierTyped || number || amount || file)

  const close = async () => {
    if (going.current) return
    if (!fileLeft && typedAnything && !(await confirmDialog({ title: 'Leave without saving?', description: 'This bill is not saved.', confirmLabel: 'Leave', cancelLabel: 'Keep going', destructive: true }))) return
    if (fileLeft) onSaved()
    onClose()
  }

  const missing = (): { text: string; field: string } | null =>
    !supplier && !newSupplier ? { field: 'supplier', text: supplierTyped ? 'Pick the supplier from the list, or add it.' : 'Pick the supplier.' }
      : !date ? { field: 'date', text: 'Pick the date on the bill.' }
        : cents === null || cents <= 0 ? { field: 'amount', text: 'Enter the total on the bill.' }
          : !job ? { field: 'job', text: jobTyped ? 'Pick the job from the list.' : 'Pick the job.' } : null

  const send = async (more: Answer) => {
    if (going.current || !form || Date.now() < readyAt.current) return
    const need = missing()
    if (need) { setAsk(null); setError(need); return }
    going.current = true
    setError(null)
    setAnswer(more)
    const body = { action: 'enter', key: key.current, ...(supplier ? { vendor_id: supplier.id } : { vendor_name: newSupplier }), bill_number: number, bill_date: date, due_date: due || null, amount, job_id: job!.id, cost_type: costType, ...more }
    const post = (b: unknown) => api<Reply>('/api/ops/bills', { method: 'POST', body: JSON.stringify(b) })
    const stop = (text: string) => { going.current = false; setBusy(null); setAsk(null); setError({ text }) }
    const asks = (r: { ok: boolean; status: number; data: Reply & { error?: string } }): boolean => {
      if (r.ok) return false
      going.current = false
      setBusy(null)
      if (r.data.ask) { readyAt.current = Date.now() + UNREAD_MS; setAsk(r.data.ask) } else {
        // No answer, or a server that stumbled: it may have saved. The same bill with the same answers goes again, and is one bill.
        if (r.status > 0 && r.status < 500) setAnswer({})
        setAsk(null)
        setError({ text: r.data.error ?? 'That did not save. Try again.' })
      }
      return true
    }

    // With a file: ask everything first, then send the file, then save. A file that fails leaves nothing behind.
    let slot: SentCostFile | null = null
    if (file) {
      if (sent.current?.file === file && sent.current.slot.jobId === job!.id) slot = sent.current.slot
      else {
        setBusy('Checking…')
        if (asks(await post({ ...body, check_only: true }))) return
        setBusy('Sending the file…')
        try { slot = await sendCostFile(job!.id, file) } catch (e) {
          console.error('bill file', e)
          return stop('The file did not go through, so nothing was saved. Save again, or take the file off.')
        }
        sent.current = { file, slot }
      }
    }
    setBusy('Saving…')
    const r = await post(body)
    if (asks(r)) return
    let attached = true
    if (slot && r.data.costLineId) {
      try { await attachCostFile(slot, r.data.costLineId) } catch { try { await attachCostFile(slot, r.data.costLineId) } catch (e) { console.error('bill file', e); attached = false } }
    }
    going.current = false
    setBusy(null)
    setAsk(null)
    if (!attached) return setFileLeft({ sent: slot!, costLineId: r.data.costLineId! })
    toast.success(goes?.sent ? `Bill saved. ${goes.text}` : 'Bill saved.')
    onSaved()
    if (!again.current) return onClose()
    // The next one: a fresh form, the same supplier list.
    key.current = crypto.randomUUID()
    sent.current = null
    setFile(null); setSupplier(null); setNewSupplier(null); setSupplierTyped(''); setNumber(''); setDate(''); setAmount(''); setDue(''); setDueByHand(false); setCostType('material'); setJob(null); setJobTyped(''); setAnswer({})
    load()
  }

  const retryFile = async () => {
    if (!fileLeft || going.current) return
    going.current = true
    setBusy('Adding the file…')
    const ok = await attachCostFile(fileLeft.sent, fileLeft.costLineId).then(() => true, () => false)
    going.current = false
    setBusy(null)
    if (!ok) return setError({ text: 'Still no luck. You can add the file later: open the bill and drop it there.' })
    toast.success('Bill saved, with its file.')
    onSaved()
    onClose()
  }

  const shell = (title: string, children: React.ReactNode, footer: React.ReactNode, testId: string) => (
    <Dialog open onOpenChange={(o) => { if (!o) void close() }}>
      <DialogContent title={title} showClose data-testid={testId} className="gap-4 pb-0 sm:max-w-xl sm:pb-0" onInteractOutside={(e) => e.preventDefault()}>
        {children}
        {/* Always in reach of a thumb. */}
        <div className="sticky bottom-0 -mx-5 mt-auto flex flex-col gap-2 border-t border-surface-line bg-surface px-5 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 sm:flex-row-reverse sm:flex-wrap sm:justify-start sm:rounded-b-ui">{footer}</div>
      </DialogContent>
    </Dialog>
  )
  const problem = error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error.text}</p> : null

  if (fileLeft) return shell('Bill saved', <><p className="text-ui-base text-ink">The bill is saved, but <strong className="break-all">{file?.name}</strong> is not on it yet.</p>{problem}</>, <><Button loading={!!busy} onClick={() => void retryFile()}>{busy ?? 'Try the file again'}</Button><Button variant="secondary" disabled={!!busy} onClick={() => void close()}>Done without it</Button></>, 'bill-file-left')
  if (ask) return <Question ask={ask} name={name} number={number.trim()} cents={cents ?? 0} due={due || null} busy={busy} shell={shell} onBack={() => { if (!going.current) { setAsk(null); setAnswer({}) } }} onOpen={(id) => { if (Date.now() >= readyAt.current) { onClose(); onOpen(id) } }}
    onAnswer={(a) => void send({ ...answer, ...a, not: a.not ? Array.from(new Set([...(answer.not ?? []), ...a.not])) : answer.not })} />

  return shell('Add a supplier bill',
    !form ? (loadError ? <p role="alert" className="text-ui-base text-ink">{loadError} <button type="button" className="min-h-tap font-semibold underline" onClick={load}>Try again</button></p> : <p className="min-h-[24rem] text-ui-base text-ink">Loading…</p>) : (
      <form id="bill-form" noValidate className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); again.current = false; void send(answer) }}>
        {file ? (
          <div className="flex min-h-tap items-center gap-2 rounded-ui border border-surface-line bg-inset pl-3 pr-1">
            <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-ink" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate text-ui-base font-semibold text-ink">{file.name}</span>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setFile(null)}>Take off</Button>
          </div>
        ) : <FileDropZone compact multiple={false} accept="application/pdf,image/*" label="Drop the bill here, or tap to pick it" onFiles={(f) => setFile(f[0] ?? null)} />}

        <PickBox label="Supplier" placeholder="Type a name" typed={supplierTyped} onType={(v) => { setSupplierTyped(v); changed() }} error={error?.field === 'supplier' ? error.text : null}
          picked={supplier ? { id: supplier.id, title: supplier.name } : newSupplier ? { id: 'new', title: newSupplier, detail: 'New supplier' } : null}
          options={found.slice(0, 30).map((s) => ({ id: s.id, title: s.name, detail: s.type === 'sub' ? 'Subcontractor' : null }))}
          note={!q && !found.length ? 'No suppliers yet. Type a name to add one.' : null}
          extra={q.length >= 2 && !exact ? { label: `Add “${supplierTyped.trim()}” as a new supplier`, onPick: () => void addSupplier(supplierTyped.replace(/\s+/g, ' ').trim()) } : null}
          onPick={(id) => { const s = form.suppliers.find((x) => x.id === id); if (s) pickSupplier(s) }} onClear={() => { setSupplier(null); setNewSupplier(null); changed() }} />

        <div className="grid grid-cols-1 gap-4 min-[380px]:grid-cols-2">
          <Field label="Their invoice number">{(f) => <Input {...f} autoComplete="off" maxLength={60} value={number} onChange={(e) => { setNumber(e.target.value); changed() }} />}</Field>
          <Field label="Total" error={error?.field === 'amount' ? error.text : null}>{(f) => <Input {...f} inputMode="decimal" autoComplete="off" placeholder="0.00" className="tabular-nums" value={amount} onChange={(e) => { setAmount(e.target.value); changed() }} />}</Field>
          <Field label="Date on the bill" error={error?.field === 'date' ? error.text : null}>{(f) => <Input {...f} type="date" value={date} onChange={(e) => { setDate(e.target.value); fillDue(e.target.value, supplier?.terms ?? NO_TERMS); changed() }} />}</Field>
          <Field label="Due">{(f) => <Input {...f} type="date" min={date || undefined} value={due} onChange={(e) => { setDue(e.target.value); setDueByHand(e.target.value !== ''); setError(null) }} />}</Field>
        </div>
        {supplier ? <Terms key={supplier.id} supplier={supplier} onSaved={(terms) => {
          const next = { ...supplier, terms }
          setSupplier(next)
          setForm({ ...form, suppliers: form.suppliers.map((s) => (s.id === next.id ? next : s)) })
          setDueByHand(false)
          if (date) setDue(dueFromTerms(date, terms) ?? '')
        }} /> : null}

        <PickBox label="Job" placeholder="Customer, address or job number" typed={jobTyped} onType={(v) => { setJobTyped(v); changed() }} error={error?.field === 'job' ? error.text : null}
          picked={job ? { id: job.id, title: jobTitle(job), detail: jobDetail(job) } : null}
          options={(jobs ?? []).map((j) => ({ id: j.id, title: jobTitle(j), detail: jobDetail(j) }))}
          note={jobTyped.trim().length < 2 ? null : jobsFailed ? 'Could not look. Type again.' : jobs === null ? 'Looking…' : jobs.length ? null : 'No job matches.'}
          onPick={(id) => { setJob(jobs?.find((j) => j.id === id) ?? null); setJobTyped(''); changed() }} onClear={() => { setJob(null); changed() }} />
        <Field label="Kind of cost">
          {(f) => <Select {...f} value={costType} onChange={(e) => setCostType(e.target.value)}>{COST_TYPES.map((t) => <option key={t} value={t}>{JOB_COST_TYPE_LABELS[t]}</option>)}</Select>}
        </Field>

        {goes ? <p data-testid="bill-goes" className="rounded-box bg-inset px-3 py-2.5 text-ui-base text-ink">{goes.text}</p> : null}
        {error && !error.field ? problem : null}
      </form>
    ),
    <>
      <Button type="submit" form="bill-form" loading={!!busy} disabled={!form}>{busy ?? 'Save bill'}</Button>
      <Button variant="secondary" disabled={!!busy || !form} onClick={() => { again.current = true; void send(answer) }}>Save and add another</Button>
    </>, 'bill-form')
}

/** When this supplier's bills are due: said in one line, set once, used for the next bills too. */
function Terms({ supplier: s, onSaved }: { supplier: EntrySupplier; onSaved: (t: BillTerms) => void }) {
  const [open, setOpen] = useState(false)
  const [how, setHow] = useState<'days' | 'day'>(s.terms.day !== null ? 'day' : 'days')
  const [n, setN] = useState(String(s.terms.days ?? s.terms.day ?? 30))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const said = termsText(s.terms)
  const save = async () => {
    setBusy(true)
    setError(null)
    const r = await api('/api/ops/bills', { method: 'POST', body: JSON.stringify({ action: 'terms', vendor_id: s.id, [how]: n }) })
    setBusy(false)
    if (!r.ok) return setError(r.data.error ?? 'That did not save. Try again.')
    onSaved({ days: how === 'days' ? Number(n) : null, day: how === 'day' ? Number(n) : null })
    setOpen(false)
  }
  if (!open) return <p className="-mt-3 flex flex-wrap items-center gap-x-2 text-ui-sm text-ink">{said ? `Usually ${said}.` : `Same due date rule every time for ${s.name}?`}<button type="button" className="min-h-tap font-semibold underline" onClick={() => setOpen(true)}>{said ? 'Change' : 'Set it'}</button></p>
  return (
    <div className="-mt-1 flex flex-col gap-2 rounded-box bg-inset p-3" data-testid="bill-terms">
      <p className="text-ui-base font-semibold text-ink">{s.name} bills are due</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={how === 'days' ? 'Days' : 'Day of the month'} inputMode="numeric" className="w-16 text-center tabular-nums" value={n} onChange={(e) => setN(e.target.value)} />
        <Select aria-label="How it is counted" className="w-auto min-w-0 flex-1" value={how} onChange={(e) => { const v = e.target.value as 'days' | 'day'; setHow(v); setN(v === 'day' ? '10' : '30') }}>
          <option value="days">days after the bill</option>
          <option value="day">is the day of the next month</option>
        </Select>
      </div>
      {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
      <div className="flex gap-2"><Button size="sm" loading={busy} onClick={() => void save()}>Save for {s.name.length > 18 ? 'this supplier' : s.name}</Button><Button size="sm" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button></div>
    </div>
  )
}

/** The one question at a time, in the same sheet. Nothing is saved until it is answered. */
function Question({ ask, name, number, cents, due, busy, shell, onAnswer, onBack, onOpen }: { ask: EntryAsk; name: string; number: string; cents: number; due: string | null; busy: string | null; shell: (title: string, children: React.ReactNode, footer: React.ReactNode, testId: string) => JSX.Element; onAnswer: (a: Answer) => void; onBack: () => void; onOpen: (billId: string) => void }) {
  const choices = ask.kind === 'cost' ? ask.choices : []
  const [picked, setPicked] = useState<string | null>(choices.length === 1 ? choices[0].id : null)
  const back = <Button variant="ghost" disabled={!!busy} onClick={onBack}>Back to the bill</Button>
  const stopped = (costCents: number) => (
    <div role="alert" data-testid="bill-payroll-stop" className="flex flex-col gap-1.5 rounded-box border border-danger bg-surface p-3 text-ui-base text-ink">
      <p className="font-semibold">Payroll already approved this cost at {usd(costCents)}.</p>
      <p>The bill says {usd(cents)}, and an approved cost can’t change. Ask whoever runs payroll to take the approval off, then save this bill again. Nothing was saved.</p>
    </div>
  )

  if (ask.kind === 'entered' || ask.kind === 'near') {
    const b = ask.bill
    const near = ask.kind === 'near'
    const what = b.credit ? 'credit' : 'bill'
    const other = near ? <Button variant={b.id ? 'secondary' : 'primary'} loading={!!busy} onClick={() => onAnswer({ not: [ask.notId] })}>{busy ?? 'No, it’s another bill'}</Button> : null
    // What is saved beside what was typed: a due date typed wrong once is seen here.
    const rows: Array<[string, string, string]> = [['Number', b.number ?? 'None', number || 'None'], ['Total', usd(b.amountCents), usd(cents)], ['Due', b.dueDate ? formatDate(b.dueDate) : 'No due date', due ? formatDate(due) : 'No due date']]
    return shell(near ? 'Is it this bill?' : 'Already entered', b.id ? (
      <div className="flex flex-col gap-3 text-ui-base text-ink">
        <p>{near ? `A ${name} ${what} with nearly the same number is already here` : `This ${name} ${what} is already here`}{b.job ? <>, for <strong>{b.job}</strong></> : null}.</p>
        <table data-testid="bill-compare" className="w-full border-collapse text-left tabular-nums">
          <thead><tr className="text-ui-sm"><th scope="col" className="py-1 pr-2 font-normal"><span className="sr-only left-0">What</span></th><th scope="col" className="py-1 pr-2 font-semibold">Already here</th><th scope="col" className="py-1 font-semibold">You typed</th></tr></thead>
          <tbody>{rows.map(([k, was, now]) => <tr key={k} className="border-t border-surface-line align-top"><th scope="row" className="py-2 pr-2 text-ui-sm font-normal">{k}</th><td className={cn('break-words py-2 pr-2', was !== now && 'font-semibold')}>{was}</td><td className={cn('break-words py-2', was !== now && 'font-semibold')}>{now}</td></tr>)}</tbody>
        </table>
        <p>Nothing was added.</p>
      </div>
    ) : <p className="text-ui-base text-ink">A {name} {what} with {near ? 'nearly the same' : 'this'} number is already entered, on a job you can’t open. Nothing was added.</p>, <>{b.id ? <Button onClick={() => onOpen(b.id!)}>Open that {what}</Button> : null}{other}{back}</>, near ? 'bill-near' : 'bill-entered')
  }
  if (ask.kind === 'over') return shell('More than the order', <p className="text-ui-base text-ink">{ask.message}</p>, <><Button loading={!!busy} onClick={() => onAnswer({ over_billed_cents: ask.billedCents })}>{busy ?? 'Yes, save it'}</Button>{back}</>, 'bill-over')
  if (ask.kind === 'approved') return shell('This cost is approved', stopped(ask.costCents), back, 'bill-approved')

  const c: CostChoice | undefined = choices.find((x) => x.id === picked)
  const differs = !!c && c.kind === 'cost' && c.amountCents !== cents
  const stop = differs && c.approved
  const less = differs && !c.approved && cents < c.amountCents
  const line = (x: CostChoice) => (
    <span className="flex min-w-0 flex-1 flex-col text-ui-base text-ink">
      <span className="flex items-baseline justify-between gap-3"><strong className="min-w-0 break-words">{x.supplier ?? 'No supplier on it'}</strong><strong className="shrink-0 tabular-nums">{usd(x.amountCents)}</strong></span>
      <span className="break-words text-ui-sm">{[x.order ? `Order ${x.order}` : null, x.label, x.day ? `${x.kind === 'cost' ? 'added' : 'dated'} ${shortDay(x.day)}` : null].filter(Boolean).join(' · ')}</span>
    </span>
  )
  return shell('Is this bill for a cost already on the job?', (
    <div className="flex flex-col gap-3">
      <p className="text-ui-base text-ink">{choices.length === 1 ? 'This is already on the job:' : 'These are already on the job. Pick the one this bill is for:'}</p>
      {choices.length === 1 ? <div className="flex rounded-box bg-inset p-3">{line(choices[0])}</div> : (
        <ul className="flex flex-col gap-2">
          {choices.map((x) => (
            <li key={x.id}>
              <label className={cn('flex min-h-tap cursor-pointer items-start gap-3 rounded-box border p-3', picked === x.id ? 'border-accent bg-accent-soft' : 'border-surface-line bg-surface hover:bg-inset')}>
                <input type="radio" name="cost" className="mt-0.5 h-5 w-5 shrink-0" checked={picked === x.id} disabled={!!busy} onChange={() => setPicked(x.id)} />
                {line(x)}
              </label>
            </li>
          ))}
        </ul>
      )}
      {stop ? stopped(c.amountCents)
        : differs ? (
          <div data-testid="bill-differs" className="flex flex-col gap-1.5 rounded-box border border-surface-line p-3 text-ui-base text-ink">
            <p>Yes: the cost goes from <strong className="tabular-nums">{usd(c.amountCents)}</strong> to <strong className="tabular-nums">{usd(cents)}</strong> (<span className="whitespace-nowrap tabular-nums">{cents > c.amountCents ? '+' : '−'}{usd(Math.abs(cents - c.amountCents))}</span>).</p>
            {less ? <p>Only part of it: <strong className="tabular-nums">{usd(cents)}</strong> billed, <strong className="tabular-nums">{usd(c.amountCents - cents)}</strong> still to come. The job’s total stays the same.</p> : null}
            <p>No: this bill is added as a new cost.</p>
          </div>
        ) : <p className="text-ui-base text-ink">{c?.kind === 'bill' ? 'Yes: opens that bill, nothing is added.' : 'Yes: the bill is saved and the job’s cost stays the same.'} No: this bill is added as a new cost.</p>}
    </div>
  ), (
    <>
      {/* Less than the cost: both answers are likely, so neither is the gold one. */}
      {stop ? null : <Button variant={less ? 'secondary' : 'primary'} loading={!!busy} disabled={!c} onClick={() => c && (c.kind === 'bill' ? onOpen(c.id) : onAnswer({ tie: c.id, tie_cents: c.amountCents, part: undefined }))}>{busy ?? (differs ? `Yes, change it to ${usd(cents)}` : 'Yes, this is the bill for it')}</Button>}
      {less ? <Button variant="secondary" disabled={!!busy} onClick={() => onAnswer({ tie: c.id, tie_cents: c.amountCents, part: true })}>Only part of it, more bills are coming</Button> : null}
      <Button variant="secondary" disabled={!!busy} onClick={() => onAnswer({ tie: undefined, tie_cents: undefined, part: undefined, not: choices.map((x) => x.id) })}>{stop ? 'It’s not for this cost' : 'No, it’s a new cost'}</Button>
      {back}
    </>
  ), 'bill-question')
}
