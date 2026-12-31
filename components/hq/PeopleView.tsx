'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { useHqSend } from '@/components/hq/send'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Field, Input, Textarea } from '@/components/ui/field'
import { ListCard, ListRow } from '@/components/ui/list'
import { dayLabel } from '@/lib/hq/rules'
import type { HqRequest } from '@/lib/hq/store'
import { DEFAULT_TIMEZONE, ymdInZone } from '@/lib/timezone'

const EMPTY = { name: '', company: '', phone: '', email: '', details: '' }
const linkClass = 'inline-flex min-h-tap items-center break-all text-ui-base text-ink underline'

/** Everyone who asked about the CRM and is not a customer yet. One tap makes them one. */
export default function PeopleView({ requests, ready }: { requests: HqRequest[]; ready: boolean }) {
  const router = useRouter()
  const { send, busy, errorAt } = useHqSend()
  const [form, setForm] = useState(EMPTY)
  const [id, setId] = useState<string | null>(null)
  const box = (k: keyof typeof EMPTY) => ({ value: form[k], disabled: !ready, onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value })) })

  async function toCustomer(r: HqRequest) {
    const done = await send(r.id, `/api/hq/people/${r.id}`, 'POST', { action: 'customer' })
    if (typeof done?.key === 'string') router.push(`/hq/customers/${done.key}`)
  }
  async function close(r: HqRequest) {
    if (await confirmDialog({ title: `Take ${r.name} off the list?`, description: 'They are kept in the records as not going ahead.', confirmLabel: 'Take off the list' })) await send(r.id, `/api/hq/people/${r.id}`, 'POST', { action: 'no' })
  }
  async function add(e: React.FormEvent) {
    e.preventDefault()
    const use = id ?? crypto.randomUUID()
    setId(use)
    if (await send('add', '/api/hq/people', 'POST', { id: use, ...form })) {
      setForm(EMPTY)
      setId(null)
    }
  }

  return (
    <>
      <ListCard data-tint="none">
        {requests.map((r) => (
          <ListRow
            key={r.id}
            title={<span className="text-ui-lg">{r.company}</span>}
            actions={
              <>
                <Button size="sm" loading={busy === r.id} disabled={busy !== null} onClick={() => void toCustomer(r)}>Make a customer</Button>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void close(r)}>Not going ahead</Button>
              </>
            }
          >
            <span className="text-ui-base">{r.name} · {r.source === 'website' ? 'Asked on the website' : 'Added by hand'} {dayLabel(ymdInZone(new Date(r.created_at), DEFAULT_TIMEZONE))}</span>
            <span className="flex flex-wrap gap-x-5">
              {r.phone ? <a className={linkClass} href={`tel:${r.phone}`}>{r.phone}</a> : null}
              {r.email ? <a className={linkClass} href={`mailto:${r.email}`}>{r.email}</a> : null}
            </span>
            {r.details ? <span className="whitespace-pre-wrap break-words text-ui-base">{r.details}</span> : null}
            {errorAt(r.id) ? <span role="alert" className="text-ui-base font-semibold text-danger">{errorAt(r.id)}</span> : null}
          </ListRow>
        ))}
        {requests.length === 0 ? <ListRow title="Nobody is waiting">People who ask for a walkthrough on the website show up here.</ListRow> : null}
      </ListCard>

      <Card data-tint="none">
        <CardHeader><CardTitle>Add someone</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={(e) => void add(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Company">{(p) => <Input {...p} {...box('company')} required maxLength={160} />}</Field>
            <Field label="Name">{(p) => <Input {...p} {...box('name')} required maxLength={160} />}</Field>
            <Field label="Phone">{(p) => <Input {...p} {...box('phone')} type="tel" maxLength={40} />}</Field>
            <Field label="Email">{(p) => <Input {...p} {...box('email')} type="email" maxLength={254} />}</Field>
            <Field label="Anything to remember" className="sm:col-span-2">{(p) => <Textarea {...p} {...box('details')} maxLength={600} />}</Field>
            <div className="flex flex-col gap-2 sm:col-span-2">
              {errorAt('add') ? <p role="alert" className="text-ui-base font-semibold text-danger">{errorAt('add')}</p> : null}
              <Button type="submit" className="sm:self-start" loading={busy === 'add'} disabled={!ready || busy !== null}>Add</Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </>
  )
}
