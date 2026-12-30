'use client'

import { useCallback, useEffect, useState } from 'react'

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Input, Textarea, confirmDialog, toast } from '@/components/ui'
import { LoadFailed } from '@/components/ui/empty-state'
import { QrCode } from '@/components/ui/QrCode'
import type { ConnectWebsite as Data } from '@/lib/connect-website'
import { mailtoHref, telHref } from '@/lib/format'
import type { DoorState, DoorStatus } from '@/lib/lead-doors'
import type { LeadTest } from '@/lib/lead-intake-create'

/**
 * Admin → Campaigns → "Connect your website" (admins and owners): the company's request page and its links, how each way leads come in
 * is doing, a test that leaves nothing behind, and the people who tried to reach the company and were turned away.
 */
const TONE: Record<DoorState, 'success' | 'warning' | 'danger' | 'neutral'> = { working: 'success', quiet: 'warning', turning_away: 'danger', never: 'neutral', off: 'neutral' }
const SHORT: Record<DoorState, string> = { working: 'Working', quiet: 'Quiet', turning_away: 'Turning leads away', never: 'Never used', off: 'Off' }

type TestResult = LeadTest & { addressOpens: boolean }

export default function ConnectWebsite({ onChanged }: { onChanged?: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [load, setLoad] = useState<'loading' | 'ok' | 'denied' | 'failed'>('loading')
  /** The one action under way, by name; every button waits for it. */
  const [busy, setBusy] = useState<string | null>(null)
  const [tests, setTests] = useState<Record<string, TestResult>>({})

  const [peopleShown, setPeopleShown] = useState(0)

  const read = useCallback(async () => {
    try {
      const res = await fetch(`/api/lead-sources/connect${peopleShown ? `?people=${peopleShown}` : ''}`)
      if (!res.ok) return setLoad(res.status === 403 ? 'denied' : 'failed')
      setData(await res.json())
      setLoad('ok')
    } catch {
      setLoad('failed')
    }
  }, [peopleShown])
  useEffect(() => {
    void read()
  }, [read])

  const act = async (name: string, body: Record<string, unknown>, done?: string): Promise<Record<string, unknown> | null> => {
    setBusy(name)
    try {
      const res = await fetch('/api/lead-sources/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const answer = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(answer.error || 'Something went wrong. Please try again.')
        return null
      }
      if (done) toast.success(done)
      await read()
      onChanged?.()
      return answer
    } catch {
      toast.error('No answer. Check your connection and try again.')
      return null
    } finally {
      setBusy(null)
    }
  }
  const test = async (id: string) => {
    const answer = await act(`test:${id}`, { action: 'test', id })
    if (answer?.test) setTests((t) => ({ ...t, [id]: answer.test as TestResult }))
  }

  if (load === 'denied') return <p className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center text-ui-base text-ink">Only admins and owners can connect your website.</p>
  if (load === 'failed') return <LoadFailed what="your website connection" onRetry={() => { setLoad('loading'); void read() }} />
  if (load === 'loading' || !data) return <p className="p-8 text-center text-ink">Loading...</p>

  const { page } = data
  const trouble = [...(page.status?.state === 'turning_away' ? [{ name: 'Request page', ...page.status }] : []), ...data.doors.filter((d) => d.status.state === 'turning_away').map((d) => ({ name: d.name, ...d.status })), ...data.others]
  return (
    <div className="flex flex-col gap-4">
      {trouble.length > 0 && (
        <Card className="border-danger" role="alert" data-tint="none">
          <CardHeader><CardTitle>Leads are being turned away</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-4">
            {trouble.map((t, i) => (
              <div key={i} className="break-words">
                <p className="font-semibold">{t.name}</p>
                <p>{t.words}. {t.why}</p>
                {t.fix ? <p>{t.fix}</p> : null}
              </div>
            ))}
            <Button variant="secondary" className="self-start max-sm:w-full" disabled={!!busy} onClick={() => void act('fixed', { action: 'fixed', seenAt: data.asOf }, 'Cleared. You will hear from us if it happens again.')}>It’s fixed</Button>
          </CardContent>
        </Card>
      )}

      {data.people.length === 0 && data.notEveryone ? <Card role="note" data-tint="none"><CardContent className="pt-4 sm:pt-5">{data.notEveryone}</CardContent></Card> : null}

      {data.people.length > 0 && (
        <Card data-tint="none">
          <CardHeader><CardTitle>People who could not get through ({data.people.length + data.morePeople})</CardTitle></CardHeader>
          <CardContent>
            <p>They tried to send you a request. Call them, or add them as leads. We keep them for 90 days.</p>
            {data.notEveryone ? <p role="note" className="mt-2 font-semibold">{data.notEveryone}</p> : null}
            <ul className="mt-2 divide-y divide-surface-line">
              {data.people.map((p) => <Person key={p.id} person={p} busy={busy} act={act} />)}
            </ul>
            {data.morePeople > 0 ? <Button variant="secondary" className="mt-3 max-sm:w-full" disabled={!!busy} onClick={() => setPeopleShown(data.people.length + 50)}>Show more ({data.morePeople} left)</Button> : null}
          </CardContent>
        </Card>
      )}

      <Card data-tint="none">
        <CardHeader className="max-sm:flex-col">
          <div className="min-w-0">
            <CardTitle>Your request page</CardTitle>
            <p className="mt-1 text-ui-base">A ready-made page where customers ask you for work. Your name, logo and phone. Each request becomes a lead.</p>
          </div>
          {page.on ? <StatusBadge status={page.status} on /> : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {!page.url ? (
            <p>Your company does not have its own web address yet. Contact support to get one, then turn this on.</p>
          ) : !page.on ? (
            <>
              <p className="break-all font-semibold">{page.url}</p>
              <Button size="lg" className="self-start max-sm:w-full" loading={busy === 'page'} disabled={!!busy} onClick={() => void act('page', { action: 'page', on: true }, 'Your request page is on')}>Turn on my request page</Button>
            </>
          ) : (
            <PageOn data={data} busy={busy} act={act} test={test} result={page.sourceId ? tests[page.sourceId] : undefined} />
          )}
        </CardContent>
      </Card>

      <Card data-tint="none">
        <CardHeader><CardTitle>Other ways leads come in</CardTitle></CardHeader>
        <CardContent>
          {data.doors.length === 0 ? (
            <p>None yet. Your own website form, Zapier and other tools are set up under Lead Sources.</p>
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.doors.map((d) => (
                <li key={d.id} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-3 max-sm:flex-col">
                    <div className="min-w-0 break-words">
                      <p className="flex flex-wrap items-center gap-2 font-semibold">{d.name} <StatusBadge status={d.status} /></p>
                      <p className="mt-1">{d.status.words}</p>
                      {d.status.note ? <p className="mt-1">{d.status.note}</p> : null}
                      {d.status.state === 'quiet' ? <p className="mt-1">{d.status.why} {d.status.fix}</p> : null}
                    </div>
                    {d.canTest ? <Button variant="secondary" className="shrink-0 max-sm:w-full" loading={busy === `test:${d.id}`} disabled={!!busy} onClick={() => void test(d.id)} aria-label={`Send a test to ${d.name}`}>Send a test</Button> : null}
                  </div>
                  {tests[d.id] ? <TestAnswer result={tests[d.id]} ownForm /> : null}
                </li>
              ))}
            </ul>
          )}
          {!data.counting ? <p className="mt-4">Turned-away leads are not counted yet. That starts after the next database update.</p> : null}
        </CardContent>
      </Card>
    </div>
  )
}

type Act = (name: string, body: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>

function StatusBadge({ status, on }: { status: DoorStatus | null; on?: boolean }) {
  if (!status) return null
  return <Badge tone={on && status.state === 'never' ? 'success' : TONE[status.state]} className="shrink-0">{on && status.state === 'never' ? 'On' : SHORT[status.state]}</Badge>
}

const copy = (text: string, done: string) => void navigator.clipboard.writeText(text).then(() => toast.success(done), () => toast.error('Could not copy. Press and hold the text to copy it.'))

function PageOn({ data, busy, act, test, result }: { data: Data; busy: string | null; act: Act; test: (id: string) => Promise<void>; result?: TestResult }) {
  const { page } = data
  const url = page.url!
  const qr = page.links.find((l) => l.from === 'qr')?.url ?? url
  const total = page.links.reduce((n, l) => n + l.requests, 0)
  return (
    <>
      <div>
        <p className="break-all text-ui-lg font-semibold">{url}</p>
        <p className="mt-1">{page.status?.state === 'never' ? 'No requests yet.' : page.status?.words}</p>
        {page.status?.note ? <p className="mt-1">{page.status.note}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2 max-sm:[&>*]:flex-1">
          <Button disabled={!!busy} onClick={() => copy(url, 'Link copied')}>Copy link</Button>
          <Button asChild variant="secondary"><a href={url} target="_blank" rel="noopener noreferrer">Open</a></Button>
          {page.sourceId ? <Button variant="secondary" loading={busy === `test:${page.sourceId}`} disabled={!!busy} onClick={() => void test(page.sourceId!)}>Send a test</Button> : null}
        </div>
        {result ? <TestAnswer result={result} /> : null}
      </div>

      <div>
        <h4 className="font-semibold">Links to share</h4>
        <p>Use the matching link in each place, and you see which one brings people.{total > 0 ? '' : ' Counts show here once requests come in.'}</p>
        <ul className="mt-2 divide-y divide-surface-line">
          {page.links.map((l) => (
            <li key={l.from} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 break-words">{l.label}{l.requests ? ` · ${l.requests} ${l.requests === 1 ? 'request' : 'requests'}` : ''}</span>
              <Button variant="secondary" className="shrink-0" onClick={() => copy(l.url, `${l.label} link copied`)} aria-label={`Copy the ${l.label} link`}>Copy</Button>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <div className="min-w-0">
          <h4 className="font-semibold">Button for your website</h4>
          <p>Paste this into your site, or send it to the person who runs it.</p>
          <Textarea readOnly rows={5} value={page.buttonHtml} aria-label="Button code for your website" className="mt-2 font-mono" onFocus={(e) => e.currentTarget.select()} />
          <Button variant="secondary" className="mt-2" onClick={() => copy(page.buttonHtml, 'Button code copied')}>Copy button code</Button>
        </div>
        <div>
          <h4 className="font-semibold">QR code</h4>
          <p>For a truck, a yard sign or a card.</p>
          <div className="mt-2"><QrCode value={qr} size={176} label="QR code for your request page" /></div>
        </div>
      </div>

      <Choices key={`${page.services.join('|')}:${page.dailyCap}`} services={page.services} dailyCap={page.dailyCap} busy={busy} act={act} />

      <Button variant="secondary" className="self-start max-sm:w-full" disabled={!!busy} onClick={async () => {
        if (await confirmDialog({ title: 'Turn off your request page?', description: 'People who open it will be told to call you instead.', confirmLabel: 'Turn off' })) void act('page', { action: 'page', on: false }, 'Your request page is off')
      }}>Turn off the page</Button>
    </>
  )
}

function Choices({ services, dailyCap, busy, act }: { services: string[]; dailyCap: number; busy: string | null; act: Act }) {
  const [list, setList] = useState(services.join('\n'))
  const [cap, setCap] = useState(String(dailyCap))
  const changed = list.trim() !== services.join('\n') || cap !== String(dailyCap)
  return (
    <details className="rounded-ui border border-surface-line p-3">
      <summary className="min-h-tap cursor-pointer py-2 font-semibold">Services and daily limit</summary>
      <div className="mt-2 flex flex-col gap-4">
        <Field label="Services people can pick (one per line)" hint="Leave empty to use the services on your other lead sources, or for no list at all.">
          {(p) => <Textarea {...p} rows={5} value={list} onChange={(e) => setList(e.target.value)} />}
        </Field>
        <Field label="Most requests a day" hint="Stops a flood of spam. We tell you if it is reached.">
          {(p) => <Input {...p} inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value.replace(/\D/g, ''))} className="max-w-32" />}
        </Field>
        <Button className="self-start max-sm:w-full" loading={busy === 'choices'} disabled={!!busy || !changed || !cap} onClick={() => void act('choices', { action: 'choices', services: list, dailyCap: Number(cap) }, 'Saved')}>Save</Button>
      </div>
    </details>
  )
}

/** What the test did, line by line. It says what it could not check. */
function TestAnswer({ result: r, ownForm }: { result: TestResult; ownForm?: boolean }) {
  const goesTo = r.goesTo.turns > 1 ? `${r.goesTo.turns} people take turns` : r.goesTo.name ? `goes to ${r.goesTo.name}` : 'nobody is set to get new leads yet'
  const steps: Array<[boolean, string]> = [
    [r.addressOpens, r.addressOpens ? 'The address opens' : 'The address did not open. Try again; if it stays, contact support.'],
    [r.saved, r.saved ? 'A request saves as a lead' : 'The request did not save. Contact support.'],
    ...(r.saved ? ([
      [r.email === 'sent', r.email === 'sent' ? 'We emailed you the notice (it starts with “Test”)' : r.email === 'failed' ? 'The email did not go out. Contact support.' : 'You have no email address on your account, so no email was sent'],
      [r.goesTo.turns > 0 || !!r.goesTo.name, `A real one: ${goesTo}`],
    ] as Array<[boolean, string]>) : []),
  ]
  return (
    <div role="status" className="mt-3 rounded-ui border border-surface-line p-3">
      <p className="font-semibold">{steps.every(([ok]) => ok) ? 'It works' : 'Something needs a look'}</p>
      <ul className="mt-1">
        {steps.map(([ok, words]) => <li key={words}><span aria-hidden="true">{ok ? '✓' : '✕'}</span><span className="sr-only">{ok ? 'Yes: ' : 'No: '}</span> {words}</li>)}
      </ul>
      {r.saved ? <p className="mt-1">{r.removed ? 'The test is already deleted and counts nowhere.' : 'The test will be deleted within the hour and counts nowhere.'}</p> : null}
      {ownForm ? <p className="mt-1">This can’t see the form on your own website. To check that, fill it in once yourself, then delete that lead.</p> : null}
    </div>
  )
}

function Person({ person: p, busy, act }: { person: Data['people'][number]; busy: string | null; act: Act }) {
  const { name, phone, email, address, service_requested, message } = p.details
  const tel = telHref(phone)
  const mail = mailtoHref(email)
  const linkClass = 'inline-flex min-h-tap min-w-tap items-center break-all font-semibold underline underline-offset-4'
  const who = name || phone || email || 'this person'
  return (
    <li className="py-4 last:pb-0">
      <p className="break-words font-semibold">{who}</p>
      <p className="flex flex-wrap gap-x-5">
        {phone ? tel ? <a className={linkClass} href={tel}>{phone}</a> : <span>{phone}</span> : null}
        {email ? mail ? <a className={linkClass} href={mail}>{email}</a> : <span className="break-all">{email}</span> : null}
      </p>
      {[address, service_requested].filter(Boolean).map((x) => <p key={x} className="break-words">{x}</p>)}
      {message ? <p className="mt-1 whitespace-pre-line break-words">{message}</p> : null}
      <p className="mt-1 text-ui-sm">{p.day}{p.tries > 1 ? ` · tried ${p.tries} times` : ''} · {p.door}. {p.why}</p>
      <div className="mt-2 flex flex-wrap gap-2 max-sm:[&>*]:flex-1">
        <Button loading={busy === `add:${p.id}`} disabled={!!busy} onClick={() => void act(`add:${p.id}`, { action: 'add', id: p.id }, `${who} is now a lead`)}>Add as a lead</Button>
        <Button variant="secondary" loading={busy === `remove:${p.id}`} disabled={!!busy} aria-label={`Remove ${who}`} onClick={async () => {
          if (await confirmDialog({ title: `Remove ${who}?`, description: 'Their details are deleted for good.', confirmLabel: 'Remove', destructive: true })) void act(`remove:${p.id}`, { action: 'remove', id: p.id }, 'Removed')
        }}>Remove</Button>
      </div>
    </li>
  )
}
