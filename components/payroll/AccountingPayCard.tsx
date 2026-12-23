'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import type { AccountingState, RecipientsView } from '@/lib/payroll-accounting-email'

const API = '/api/admin/payroll/pay-week/accounting'

/**
 * Pay this week: the "pay approved" email to accounting. An approved week shows where it stands ("Sent to Becky · 8:31 AM",
 * "Couldn't send" + Resend) or a "Send to accounting" button; every week shows who gets it, with Change (payroll admins: this
 * screen is payroll-admin only). `refreshKey` changes after Approve so the status reloads.
 */
export default function AccountingPayCard({ periodId, approved, refreshKey, className }: { periodId: string; approved: boolean; refreshKey: string; className?: string }) {
  const [state, setState] = React.useState<AccountingState | null>(null)
  const [loaded, setLoaded] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const sendingRef = React.useRef(false)
  const [editing, setEditing] = React.useState(false)

  const load = React.useCallback(async () => {
    try {
      const r = await fetch(`${API}?period=${encodeURIComponent(periodId)}`, { cache: 'no-store' })
      const body = await r.json().catch(() => null)
      if (r.ok) setState((body?.state as AccountingState | null) ?? null)
    } finally {
      setLoaded(true)
    }
  }, [periodId])
  React.useEffect(() => {
    void load()
  }, [load, refreshKey])
  // A send still going (the approve hook answered before the mail server did): look again shortly.
  React.useEffect(() => {
    if (state?.status !== 'sending') return
    const t = setTimeout(() => void load(), 5000)
    return () => clearTimeout(t)
  }, [state?.status, load])

  const sendNow = async () => {
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ periodId }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || "Couldn't send the approved pay email.")
      if (body.status === 'sent') toast.success('Sent')
      else if (body.status === 'already_sent') toast.success('Already sent')
      else if (body.status === 'no_recipients') toast.error('Choose who gets approved pay first.')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      sendingRef.current = false
      setSending(false)
      await load()
    }
  }

  if (!loaded) return null
  const who = state?.toWords || ''

  return (
    <section aria-labelledby="acct-h" className={cn('rounded-ui border border-surface-line bg-surface p-4 text-ink', className)}>
      <h2 id="acct-h" className="text-ui-base font-semibold text-ink">Approved pay email</h2>
      {approved && state ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {state.status === 'sent' ? (
            <p className="text-ui-base text-ink" role="status">Sent to {who || 'accounting'}{state.atWords ? ` · ${state.atWords}` : ''}</p>
          ) : state.status === 'sending' ? (
            <p className="text-ui-base text-ink" role="status">Sending to {who}…</p>
          ) : state.status === 'unconfirmed' ? (
            <>
              <p className="text-ui-base text-ink" role="status">Sending to {who}… not confirmed. Check with {who || 'them'} before resending.</p>
              <Button variant="secondary" size="sm" loading={sending} disabled={!state.configured} onClick={sendNow}>Resend</Button>
            </>
          ) : state.status === 'failed' ? (
            <>
              <p className="text-ui-base font-semibold text-danger" role="status">Couldn&apos;t send</p>
              <Button variant="secondary" size="sm" loading={sending} disabled={!state.configured} onClick={sendNow}>Resend</Button>
            </>
          ) : state.configured ? (
            <Button variant="secondary" size="sm" loading={sending} onClick={sendNow}>Send to accounting</Button>
          ) : null}
        </div>
      ) : null}
      <p className="mt-2 text-ui-sm text-ink">
        {who ? <>Goes to {who} when an owner approves.</> : <>No one gets it yet.</>}{' '}
        <button type="button" onClick={() => setEditing(true)} className="min-h-tap font-semibold text-brand-700 underline underline-offset-2">{who ? 'Change' : 'Choose who'}</button>
      </p>
      <RecipientsSheet open={editing} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load() }} />
    </section>
  )
}

/** "Send approved pay to": people in the company and/or typed addresses (one per line). */
function RecipientsSheet({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const [view, setView] = React.useState<RecipientsView | null>(null)
  const [picked, setPicked] = React.useState<string[]>([])
  const [emails, setEmails] = React.useState<string[]>([])
  const [draftEmail, setDraftEmail] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    setError(null)
    setView(null)
    setDraftEmail('')
    fetch(`${API}/recipients`, { cache: 'no-store' })
      .then(async (r) => {
        const body = await r.json().catch(() => null)
        if (!r.ok) throw new Error(body?.error || 'Could not load')
        const v = body as RecipientsView
        setView(v)
        setPicked(v.userIds)
        setEmails(v.emails)
      })
      .catch((e) => setError((e as Error).message))
  }, [open])

  const addEmail = () => {
    const e = draftEmail.trim().toLowerCase()
    if (!e) return
    // The server checks every address on Save (one validator, lib/company-mail.ts) and names a bad one.
    setError(null)
    setEmails((list) => (list.includes(e) ? list : [...list, e]))
    setDraftEmail('')
  }

  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      const pending = draftEmail.trim() ? [...emails, draftEmail.trim().toLowerCase()] : emails
      const r = await fetch(`${API}/recipients`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userIds: picked, emails: pending }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || 'Could not save')
      toast.success('Saved')
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent title="Send approved pay to" description="When an owner approves a pay week, up to 5 people get one email with the total, each person's pay and the pay sheets. Nobody else is emailed. Only an owner can add an outside address.">
        {!view ? (
          <p className="text-ui-base text-ink">{error ?? 'Loading…'}</p>
        ) : (
          <div className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-ui-sm font-semibold text-ink">People in your company</legend>
              <ul className="max-h-64 overflow-y-auto rounded-ui border border-surface-line">
                {view.people.map((p) => (
                  <li key={p.id} className="border-b border-surface-line last:border-b-0">
                    <label className="flex min-h-tap items-center gap-3 px-3 py-2 text-ui-base text-ink">
                      <Checkbox
                        checked={picked.includes(p.id)}
                        disabled={!p.email}
                        onChange={(e) => setPicked((list) => (e.target.checked ? [...list, p.id] : list.filter((x) => x !== p.id)))}
                      />
                      <span className="min-w-0 flex-1 text-ink">{p.name}{p.email ? null : <span className="text-ink"> · no email</span>}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="acct-email" className="text-ui-sm font-semibold text-ink">Other email addresses</label>
              <div className="flex gap-2">
                <Input id="acct-email" type="email" inputMode="email" autoComplete="off" value={draftEmail} onChange={(e) => setDraftEmail(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addEmail() } }} placeholder="e.g. books@yourcpa.com" />
                <Button variant="secondary" onClick={addEmail}>Add</Button>
              </div>
              {emails.length ? (
                <ul className="flex flex-col gap-1">
                  {emails.map((e) => (
                    <li key={e} className="flex min-h-tap items-center justify-between gap-2 text-ui-base text-ink">
                      <span className="min-w-0 break-all">{e}</span>
                      <Button variant="secondary" size="sm" onClick={() => setEmails((list) => list.filter((x) => x !== e))}>Remove</Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {error ? <p className="text-ui-base font-semibold text-danger" role="alert">{error}</p> : null}
          </div>
        )}
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button loading={busy} disabled={!view} onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
