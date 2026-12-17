'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { formatDate, formatMoney } from '@/lib/format'

type PayRecord = { id: string; user_id: string | null; payee_name: string | null; amount: number; paid_on: string; kind: 'commission' | 'bonus' | 'other'; note: string | null; voided_at: string | null; void_reason: string | null }
type Person = { id: string; name: string; active: boolean }

const KIND_LABEL: Record<PayRecord['kind'], string> = { commission: 'Commission', bonus: 'Bonus', other: 'Other' }
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)

/**
 * Owner only (the parent renders it only for `isSuperAdmin`, and the route refuses everyone else): the payments made outside the
 * CRM on this job, "Add a payment" and Void. Commission payments here are what the profit screens count as paid.
 * `onChanged` runs after a save so the page re-reads the job's commission; the sheet closes first (never refresh under a result).
 */
export default function ExternalPaymentsSection({ jobId, onChanged }: { jobId: string; onChanged?: () => void }) {
  const [records, setRecords] = useState<PayRecord[] | null>(null)
  const [people, setPeople] = useState<Person[]>([])
  const [ready, setReady] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [adding, setAdding] = useState(false)
  const [voiding, setVoiding] = useState<PayRecord | null>(null)

  const load = useCallback(async () => {
    setLoadError('')
    try {
      const r = await fetch(`/api/ops/jobs/${jobId}/external-payments`, { cache: 'no-store' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j?.error || 'Could not load the payments.')
      setRecords(j.records ?? [])
      setPeople(j.people ?? [])
      setReady(j.ready !== false)
    } catch (e) {
      setLoadError((e as Error).message)
    }
  }, [jobId])

  useEffect(() => { void load() }, [load])

  const nameOf = (r: PayRecord) => people.find((p) => p.id === r.user_id)?.name ?? r.payee_name ?? 'Unknown person'
  const live = (records ?? []).filter((r) => !r.voided_at)
  const totalCommission = live.filter((r) => r.kind === 'commission').reduce((t, r) => t + Math.round(r.amount * 100), 0)

  const saved = () => {
    void load()
    onChanged?.()
  }

  return (
    <section className="mt-3 border-t border-gray-300 pt-3" aria-label="Payments made outside the CRM">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">Payments made outside the CRM</p>
        {ready ? (
          <Button type="button" variant="secondary" onClick={() => setAdding(true)} disabled={records == null}>Add a payment</Button>
        ) : null}
      </div>
      {loadError ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-red-800">{loadError}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>Try again</Button>
        </div>
      ) : records == null ? (
        <p className="mt-2 text-sm text-ink">Loading…</p>
      ) : !ready ? (
        <p className="mt-2 text-sm text-ink">Recording these payments is not switched on yet.</p>
      ) : records.length === 0 ? (
        <p className="mt-2 text-sm text-ink">None recorded. Until they are, this job&apos;s profit has no commission figure.</p>
      ) : (
        <>
          <ul className="mt-2 divide-y divide-gray-300">
            {records.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className={r.voided_at ? 'text-sm text-ink line-through decoration-1' : 'text-sm text-ink'}>
                  <span className="font-semibold">{nameOf(r)}</span>{' '}
                  <span className="whitespace-nowrap tabular-nums">{formatMoney(r.amount)}</span>{' '}
                  <span>· {KIND_LABEL[r.kind]} · {formatDate(r.paid_on)}</span>
                  {r.note ? <span className="block">{r.note}</span> : null}
                </div>
                {r.voided_at ? (
                  <span className="text-sm text-ink">Voided{r.void_reason ? `: ${r.void_reason}` : ''}</span>
                ) : (
                  <Button type="button" variant="ghost" size="sm" className="underline underline-offset-2" onClick={() => setVoiding(r)}>Void</Button>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-sm font-semibold text-ink">Commission paid outside the CRM: <span className="whitespace-nowrap tabular-nums">{formatMoney(totalCommission / 100)}</span></p>
        </>
      )}

      {adding ? <AddPaymentSheet jobId={jobId} people={people} onClose={(didSave) => { setAdding(false); if (didSave) saved() }} /> : null}
      {voiding ? <VoidPaymentSheet jobId={jobId} record={voiding} name={nameOf(voiding)} onClose={(didSave) => { setVoiding(null); if (didSave) saved() }} /> : null}
    </section>
  )
}

function AddPaymentSheet({ jobId, people, onClose }: { jobId: string; people: Person[]; onClose: (saved: boolean) => void }) {
  // One key per opened sheet: a double tap or a retry after a lost answer saves one row.
  const keyRef = useRef(newKey())
  const busyRef = useRef(false)
  const [userId, setUserId] = useState('')
  const [amount, setAmount] = useState('')
  const [paidOn, setPaidOn] = useState('')
  const [kind, setKind] = useState<PayRecord['kind']>('commission')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const r = await fetch(`/api/ops/jobs/${jobId}/external-payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, amount, paidOn, kind, note, idempotencyKey: keyRef.current }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j?.error || 'Could not save')
      onClose(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const ok = userId && amount.trim() && paidOn
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busyRef.current) onClose(false) }}>
      <DialogContent title="Add a payment" description="Money paid to one person for this job outside the CRM. It counts in profit, never in a pay week.">
        <Field label="Who was paid">
          {(p) => (
            <Select {...p} value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Pick a person</option>
              {people.map((u) => <option key={u.id} value={u.id}>{u.name}{u.active ? '' : ' (inactive)'}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Amount">
          {(p) => <Input {...p} inputMode="decimal" placeholder="463.10" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label="Day it was paid">
          {(p) => <Input {...p} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />}
        </Field>
        <Field label="What it was for" hint="Only commission counts toward the job's commission cost.">
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as PayRecord['kind'])}>
              <option value="commission">Commission</option>
              <option value="bonus">Bonus</option>
              <option value="other">Other</option>
            </Select>
          )}
        </Field>
        <Field label="Note (optional)">
          {(p) => <Textarea {...p} maxLength={500} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onClose(false)} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={submit} disabled={!ok} loading={busy}>Save payment</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function VoidPaymentSheet({ jobId, record, name, onClose }: { jobId: string; record: PayRecord; name: string; onClose: (saved: boolean) => void }) {
  const busyRef = useRef(false)
  const [why, setWhy] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const r = await fetch(`/api/ops/jobs/${jobId}/external-payments/${record.id}/void`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: why }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j?.error || 'Could not save')
      onClose(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busyRef.current) onClose(false) }}>
      <DialogContent title="Void this payment?" description={`${name}, ${formatMoney(record.amount)} on ${formatDate(record.paid_on)}. It stays on record and stops counting in profit.`}>
        <Field label="Why?">
          {(p) => <Textarea {...p} maxLength={500} rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />}
        </Field>
        {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onClose(false)} disabled={busy}>Cancel</Button>
          <Button type="button" variant="danger" onClick={submit} disabled={!why.trim()} loading={busy}>Void payment</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
