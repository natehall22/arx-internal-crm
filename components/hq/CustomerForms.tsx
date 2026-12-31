'use client'

import { useState } from 'react'

import { useHqSend } from '@/components/hq/send'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { dayLabel, SETUP_STEPS, type SetupDays, type SetupKey } from '@/lib/hq/rules'

const Wrong = ({ text }: { text: string | null }) => (text ? <p role="alert" className="text-ui-base font-semibold text-danger">{text}</p> : null)
const api = (key: string) => `/api/hq/customers/${key}`

/** The four setup steps: tick with today's day, or take the tick back. */
export function SetupSteps({ customerKey, steps, today, locked }: { customerKey: string; steps: SetupDays; today: string; locked: boolean }) {
  const { send, busy, errorAt } = useHqSend()
  const mark = (k: SetupKey, day: string | null) => void send('steps', api(customerKey), 'PATCH', { [k]: day })
  return (
    <div className="flex flex-col gap-2">
      <ol className="divide-y divide-surface-line">
        {SETUP_STEPS.map((s) => {
          const on = steps[s.key]
          return (
            <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="text-ui-base text-ink">
                <span className="font-semibold">{on ? '✓ ' : ''}{s.label}</span>
                {on ? <span className="block text-ui-sm">Done {dayLabel(on)}</span> : null}
              </span>
              <Button variant={on ? 'ghost' : 'secondary'} size="sm" disabled={locked || busy !== null} aria-label={on ? `${s.label}: not done after all` : `${s.label}: done`} onClick={() => mark(s.key, on ? null : today)}>
                {on ? 'Undo' : 'Done'}
              </Button>
            </li>
          )
        })}
      </ol>
      <Wrong text={errorAt('steps')} />
    </div>
  )
}

export type Details = { price: string; start_date: string; contact_name: string; contact_email: string; contact_phone: string }

/** Price, start date and their contact. Sends only what was changed, so the other owner's change to another box stays. */
export function DetailsForm({ customerKey, saved, locked, crms }: { customerKey: string; saved: Details; locked: boolean; /** Companies with no HQ card yet, to tie this customer to its CRM. null = it already has one. */ crms: Array<{ orgId: string; name: string }> | null }) {
  const { send, busy, errorAt } = useHqSend()
  const [typed, setTyped] = useState<Partial<Details>>({})
  const [crm, setCrm] = useState('')
  const box = (k: keyof Details) => ({ value: typed[k] ?? saved[k], disabled: locked, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTyped((t) => ({ ...t, [k]: e.target.value })) })
  const changed = Object.fromEntries(Object.entries(typed).filter(([k, v]) => v !== saved[k as keyof Details]))
  async function save(e: React.FormEvent) {
    e.preventDefault()
    const sent = { ...changed }
    if (await send('details', api(customerKey), 'PATCH', sent)) setTyped((t) => Object.fromEntries(Object.entries(t).filter(([k, v]) => sent[k] !== v)))
  }
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={(e) => void save(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Price a month ($)">{(p) => <Input {...p} {...box('price')} inputMode="decimal" />}</Field>
        <Field label="Start date">{(p) => <Input {...p} {...box('start_date')} type="date" />}</Field>
        <Field label="Contact">{(p) => <Input {...p} {...box('contact_name')} />}</Field>
        <Field label="Phone">{(p) => <Input {...p} {...box('contact_phone')} type="tel" />}</Field>
        <Field label="Email" className="sm:col-span-2">{(p) => <Input {...p} {...box('contact_email')} type="email" />}</Field>
        <div className="flex flex-col gap-2 sm:col-span-2">
          <Wrong text={errorAt('details')} />
          <Button type="submit" className="sm:self-start" loading={busy === 'details'} disabled={locked || busy !== null || Object.keys(changed).length === 0}>Save</Button>
        </div>
      </form>
      {crms ? (
        <div className="flex flex-col gap-2 border-t border-surface-line pt-4">
          <Field label="Tie to their CRM" hint="Once their CRM is made, pick it here.">
            {(p) => (
              <Select {...p} value={crm} disabled={locked} onChange={(e) => setCrm(e.target.value)}>
                <option value="">{crms.length ? 'Pick a company' : 'No new company yet'}</option>
                {crms.map((c) => <option key={c.orgId} value={c.orgId}>{c.name}</option>)}
              </Select>
            )}
          </Field>
          <Wrong text={errorAt('crm')} />
          <Button variant="secondary" className="sm:self-start" disabled={locked || busy !== null || !crm} onClick={() => void send('crm', api(customerKey), 'PATCH', { orgId: crm })}>Tie them together</Button>
        </div>
      ) : null}
    </div>
  )
}

/** Write down a call, a note, or something they asked for. */
export function NoteForm({ customerKey, today, locked }: { customerKey: string; today: string; locked: boolean }) {
  const { send, busy, errorAt } = useHqSend()
  const [kind, setKind] = useState('call')
  const [day, setDay] = useState(today)
  const [body, setBody] = useState('')
  // One id per note, kept until it is saved: a second try finds the first one instead of adding another.
  const [id, setId] = useState<string | null>(null)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    const use = id ?? crypto.randomUUID()
    setId(use)
    if (await send('note', `${api(customerKey)}/notes`, 'POST', { id: use, kind, body, happened_on: day })) {
      setBody('')
      setId(null)
    }
  }
  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="What is it?">
          {(p) => (
            <Select {...p} value={kind} disabled={locked} onChange={(e) => setKind(e.target.value)}>
              <option value="call">Check-in call</option>
              <option value="ask">They asked for something</option>
              <option value="note">Note</option>
            </Select>
          )}
        </Field>
        <Field label="Day">{(p) => <Input {...p} type="date" max={today} value={day} disabled={locked} onChange={(e) => setDay(e.target.value)} />}</Field>
      </div>
      <Field label="What was said">{(p) => <Textarea {...p} value={body} maxLength={4000} disabled={locked} onChange={(e) => setBody(e.target.value)} />}</Field>
      <Wrong text={errorAt('note')} />
      <Button type="submit" className="sm:self-start" loading={busy === 'note'} disabled={locked || busy !== null || !body.trim()}>Save</Button>
    </form>
  )
}

export function AskDone({ customerKey, noteId, done }: { customerKey: string; noteId: string; done: boolean }) {
  const { send, busy, errorAt } = useHqSend()
  return (
    <span className="flex flex-col items-end">
      <Button variant={done ? 'ghost' : 'secondary'} size="sm" disabled={busy !== null} onClick={() => void send('ask', `${api(customerKey)}/notes`, 'PATCH', { id: noteId, done: !done })}>{done ? 'Open again' : 'Done'}</Button>
      <Wrong text={errorAt('ask')} />
    </span>
  )
}

export function CopyAsk({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button variant="secondary" className="self-start" onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
      {copied ? 'Copied' : 'Copy a message asking for access'}
    </Button>
  )
}
