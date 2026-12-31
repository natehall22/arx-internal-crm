'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { useHqSend } from '@/components/hq/send'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Sheet } from '@/components/ui/form-sheet'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { dayLabel, SETUP_STEPS, type SetupDays, type SetupKey } from '@/lib/hq/rules'

const Wrong = ({ text }: { text: string | null }) => (text ? <p role="alert" className="text-ui-base font-semibold text-danger">{text}</p> : null)
const api = (key: string) => `/api/hq/customers/${key}`

/** The four setup steps: tick with today's day, or take the tick back. A company that was already running needs none of them: one tap. */
export function SetupSteps({ customerKey, steps, alreadyOn, today, locked }: { customerKey: string; steps: SetupDays; alreadyOn: string | null; today: string; locked: boolean }) {
  const { send, busy, errorAt } = useHqSend()
  const mark = (k: SetupKey | 'already_on', day: string | null) => void send('steps', api(customerKey), 'PATCH', { [k]: day })
  if (alreadyOn) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-base font-semibold text-ink">✓ Already set up</p>
        <Button variant="ghost" size="sm" disabled={locked || busy !== null} onClick={() => mark('already_on', null)}>Undo</Button>
        <Wrong text={errorAt('steps')} />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <ol className="divide-y divide-surface-line">
        {SETUP_STEPS.map((s) => {
          const on = steps[s.key]
          return (
            <li key={s.key} className="flex items-center justify-between gap-2 py-2">
              <span className="min-w-0 text-ui-base text-ink">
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
      {SETUP_STEPS.some((s) => !steps[s.key]) ? <Button variant="ghost" className="self-start px-0 underline" disabled={locked || busy !== null} onClick={() => mark('already_on', today)}>They were already set up</Button> : null}
    </div>
  )
}

export type Details = { name: string; price: string; start_date: string; contact_name: string; contact_email: string; contact_phone: string }

/** Price, start date and their contact. Sends only what was changed, so the other owner's change to another box stays. */
export function DetailsForm({ customerKey, saved, locked, named }: { customerKey: string; saved: Details; locked: boolean; /** The name is typed here only while there is no CRM: after that it is the company's own. */ named: boolean }) {
  const { send, busy, errorAt } = useHqSend()
  const [typed, setTyped] = useState<Partial<Details>>({})
  const box = (k: keyof Details) => ({ value: typed[k] ?? saved[k], disabled: locked, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTyped((t) => ({ ...t, [k]: e.target.value })) })
  const changed = Object.fromEntries(Object.entries(typed).filter(([k, v]) => v !== saved[k as keyof Details]))
  async function save(e: React.FormEvent) {
    e.preventDefault()
    const sent = { ...changed }
    if (await send('details', api(customerKey), 'PATCH', sent)) setTyped((t) => Object.fromEntries(Object.entries(t).filter(([k, v]) => sent[k] !== v)))
  }
  return (
    <form onSubmit={(e) => void save(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {named ? <Field label="Customer name" className="sm:col-span-2">{(p) => <Input {...p} {...box('name')} maxLength={160} />}</Field> : null}
      <Field label="Price a month ($)">{(p) => <Input {...p} {...box('price')} inputMode="decimal" />}</Field>
      <div id="start-date" className="scroll-mt-4"><Field label="Start date">{(p) => <Input {...p} {...box('start_date')} type="date" />}</Field></div>
      <Field label="Contact">{(p) => <Input {...p} {...box('contact_name')} />}</Field>
      <Field label="Phone">{(p) => <Input {...p} {...box('contact_phone')} type="tel" />}</Field>
      <Field label="Email" className="sm:col-span-2">{(p) => <Input {...p} {...box('contact_email')} type="email" />}</Field>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Wrong text={errorAt('details')} />
        <Button type="submit" className="sm:self-start" loading={busy === 'details'} disabled={locked || busy !== null || Object.keys(changed).length === 0}>Save</Button>
      </div>
    </form>
  )
}

/**
 * Which CRM this customer is. Tying asks first, by both names; untying puts it back. Only HQ's own link changes, never the company.
 * `cardId` (not the page's key): after untying, the company's id no longer leads here.
 */
export function CrmLink({ cardId, name, crms, tiedTo }: { cardId: string; name: string; /** Companies with no HQ card yet. */ crms: Array<{ orgId: string; name: string }>; tiedTo: string | null }) {
  const router = useRouter()
  const { send, busy, errorAt } = useHqSend()
  const [crm, setCrm] = useState('')
  const picked = crms.find((c) => c.orgId === crm)
  async function tie() {
    if (!picked || !(await confirmDialog({ title: `Is ${name} the CRM called “${picked.name}”?`, description: 'This page will then show that company’s plan and use. You can untie it later.', confirmLabel: `Yes, tie to ${picked.name}` }))) return
    await send('crm', api(cardId), 'PATCH', { orgId: picked.orgId })
  }
  async function untie() {
    if (!(await confirmDialog({ title: `Untie from the CRM of “${tiedTo}”?`, description: 'This card keeps its price, calls and notes. Nothing changes in their CRM.', confirmLabel: 'Untie' }))) return
    if (await send('crm', api(cardId), 'PATCH', { orgId: null })) router.replace(`/hq/customers/${cardId}`)
  }
  return (
    <div className="flex flex-col gap-3">
      {tiedTo ? (
        <>
          <p>Tied to <strong>{tiedTo}</strong>.</p>
          <Wrong text={errorAt('crm')} />
          <Button variant="secondary" className="self-start" loading={busy === 'crm'} onClick={() => void untie()}>Untie</Button>
        </>
      ) : (
        <>
          <Field label="Pick their CRM once it is made">
            {(p) => (
              <Select {...p} value={crm} onChange={(e) => setCrm(e.target.value)}>
                <option value="">{crms.length ? 'Pick a company' : 'No new company yet'}</option>
                {crms.map((c) => <option key={c.orgId} value={c.orgId}>{c.name}</option>)}
              </Select>
            )}
          </Field>
          <Wrong text={errorAt('crm')} />
          <Button variant="secondary" className="self-start" loading={busy === 'crm'} disabled={busy !== null || !picked} onClick={() => void tie()}>Tie them together</Button>
        </>
      )}
    </div>
  )
}

/** No longer a customer, or a customer again. HQ's own mark: their CRM, people and plan stay as they are. */
export function EndCustomer({ cardKey, name, endedOn, today, locked }: { cardKey: string; name: string; endedOn: string | null; today: string; locked: boolean }) {
  const { send, busy, errorAt } = useHqSend()
  async function end() {
    if (await confirmDialog({ title: `${name} is no longer a customer?`, description: 'They move to Past customers and stop showing in Today. Nothing changes in their CRM. You can bring them back.', confirmLabel: 'No longer a customer' })) await send('end', api(cardKey), 'PATCH', { ended_on: today })
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <Wrong text={errorAt('end')} />
      {endedOn ? (
        <Button loading={busy === 'end'} disabled={locked} onClick={() => void send('end', api(cardKey), 'PATCH', { ended_on: null })}>Make them a customer again</Button>
      ) : (
        <Button variant="ghost" className="px-0 underline" loading={busy === 'end'} disabled={locked} onClick={() => void end()}>No longer a customer</Button>
      )}
    </div>
  )
}

/** As tall as the words in it, when it opens and while typing: the sheet scrolls, never the box. */
function fitToWords(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  // Plus the border, which scrollHeight leaves out.
  el.style.height = `${el.scrollHeight + 2}px`
}

/** Put a note's day or words right. The old words stay in the history. */
export function CorrectNote({ customerKey, note, today }: { customerKey: string; note: { id: string; body: string; happened_on: string; version: number }; today: string }) {
  const router = useRouter()
  // The version on screen when it was opened, and one id for this correction: a second try never writes the history twice.
  const [open, setOpen] = useState<{ changeId: string; version: number } | null>(null)
  const [body, setBody] = useState('')
  const [day, setDay] = useState('')
  async function save(): Promise<string | null> {
    if (!open) return null
    try {
      const res = await fetch(`${api(customerKey)}/notes`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: note.id, change_id: open.changeId, version: open.version, body, happened_on: day }) })
      if (res.status === 401) window.location.assign('/hq/login')
      if (!res.ok) return String(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not save. Try again.')
      router.refresh()
      return null
    } catch {
      return 'No connection. Try again.'
    }
  }
  return (
    <>
      <Button variant="ghost" size="sm" aria-label="Correct this" onClick={() => { setBody(note.body); setDay(note.happened_on); setOpen({ changeId: crypto.randomUUID(), version: note.version }) }}>Edit</Button>
      {open ? (
        <Sheet title="Put it right" save={save} onClose={() => setOpen(null)}>
          <Field label="Day">{(p) => <Input {...p} type="date" max={today} value={day} onChange={(e) => setDay(e.target.value)} />}</Field>
          <Field label="What was said">{(p) => <Textarea {...p} ref={fitToWords} className="resize-none overflow-hidden" value={body} maxLength={4000} onChange={(e) => { setBody(e.target.value); fitToWords(e.target) }} />}</Field>
        </Sheet>
      ) : null}
    </>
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
      {copied ? 'Copied' : 'Copy a request to send'}
    </Button>
  )
}
