'use client'

import Link from 'next/link'
import * as React from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button, Card, PageHeader } from '@/components/ui'

type Props = {
  id: string
  appName: string
  personName: string | null
  ttlMinutes: number
  title: string
  lines: Array<{ label: string; value: string }>
  links: Array<{ label: string; path: string }>
  warnings: string[]
  status: string
  result: { summary: string; links: Array<{ label: string; path: string }> } | null
  writesOn: boolean
}

/** The heading and line for every state that is not "waiting for you". `stopped` = the server refused the tap (its own words). */
export function doneCopy(state: string, ttlMinutes: number): { heading: string; text: string } {
  switch (state) {
    case 'declined':
      return { heading: 'Declined', text: 'You declined this change. Nothing was saved.' }
    case 'expired':
      return { heading: 'This link expired', text: `Changes must be approved within ${ttlMinutes} minutes. Nothing was saved. Ask the AI app for it again.` }
    case 'cancelled':
      return { heading: 'Not saved', text: 'Something changed since the AI prepared this, or the AI app was disconnected. Nothing was saved. Ask the AI app for it again.' }
    case 'failed':
      return { heading: 'Not saved', text: 'This change could not be saved. Nothing was added.' }
    case 'applying':
      return { heading: 'Saving…', text: 'This change is being saved. Check the record in a minute.' }
    default:
      return { heading: 'Not saved', text: 'This change was not saved.' }
  }
}

/** Plain text only: React escapes every value, nothing here is rendered as HTML. */
export default function ReviewClient({ id, appName, personName, ttlMinutes, title, lines, links, warnings, status, result, writesOn }: Props) {
  const [state, setState] = React.useState(status)
  const [saved, setSaved] = React.useState(result)
  const [stopped, setStopped] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<'approve' | 'decline' | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  async function decide(decision: 'approve' | 'decline') {
    setBusy(decision)
    setError(null)
    try {
      const res = await fetch(`/api/ai-changes/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision }) })
      const j = (await res.json().catch(() => ({}))) as { error?: string; final?: boolean; summary?: string; records?: Array<{ label: string; path: string }> }
      if (res.ok) {
        if (decision === 'decline') setState('declined')
        else {
          setState('applied')
          setSaved({ summary: j.summary ?? 'Saved.', links: j.records ?? [] })
        }
      } else if (res.status === 401) {
        setError('You were signed out. Reload this page and sign in, then tap Approve again. Nothing was saved.')
      } else if (res.status === 404 || res.status === 409 || (res.status === 403 && j.final === true)) {
        // A final answer from the change engine (expired, changed since the preview, already handled): no second tap.
        setState('stopped')
        setStopped(j.error ?? 'This change was not saved.')
      } else if (res.status === 403) {
        // A bare refusal before the engine (cross-site check, support-session viewer): not about this change, keep the buttons.
        setError("Couldn't save from here. Reload and try again. Nothing was saved.")
      } else setError(j.error ?? 'Something went wrong. Nothing was saved. Try again.')
    } catch {
      setError('No connection. Nothing was saved. Try again.')
    }
    setBusy(null)
  }

  const backLine = `You can go back to ${appName} now.`
  const waiting = state === 'pending'
  const done = state === 'stopped' ? { heading: 'Not saved', text: stopped ?? 'This change was not saved.' } : doneCopy(state, ttlMinutes)
  const heading = state === 'applied' ? 'Saved' : waiting ? 'Approve this change?' : done.heading

  return (
    <div className="pb-40 text-ink">
      <PageHeader title={heading} />
      {state === 'applied' ? (
        <Card role="status" className="look-plain border-2 border-green-700 bg-green-50 p-5">
          <p className="text-lg font-semibold">{saved?.summary ?? 'Saved.'}</p>
          {saved && saved.links.length > 0 ? (
            <p className="mt-4 flex flex-wrap gap-3">
              {saved.links.map((l) => (
                <Button key={l.path} asChild variant="secondary" size="lg">
                  <Link href={l.path}>{l.label}</Link>
                </Button>
              ))}
            </p>
          ) : null}
          <p className="mt-4 text-base">{backLine}</p>
        </Card>
      ) : waiting ? (
        <p className="text-base">
          <span className="font-semibold">{appName}</span> prepared this for {personName ? <span className="font-semibold">{personName}</span> : 'you'}. Nothing is saved until you tap Approve.
        </p>
      ) : (
        <Card role="status" className="border-2 border-black p-5">
          <p className="text-base">{done.text}</p>
          {state === 'declined' ? <p className="mt-3 text-base">{backLine}</p> : null}
        </Card>
      )}

      <Card className="mt-4 border-black p-4" aria-label="The change">
        <h2 className="text-lg font-semibold">{title}</h2>
        <dl className="mt-3 space-y-3 text-base">
          {lines.map((l, i) => (
            <div key={i}>
              <dt className="text-sm font-semibold uppercase tracking-wide">{l.label}</dt>
              <dd className="whitespace-pre-wrap break-words">{l.value}</dd>
            </div>
          ))}
        </dl>
        {warnings.length > 0 ? (
          <ul className="mt-3 list-disc space-y-1 border-l-4 border-amber-600 bg-amber-50 py-2 pl-8 pr-3 text-base">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        ) : null}
        {links.length > 0 ? (
          <p className="mt-3 flex flex-wrap gap-3 text-base">
            {links.map((l) => (
              <Link key={l.path} href={l.path} className="inline-flex min-h-[44px] items-center underline">
                {l.label}
              </Link>
            ))}
          </p>
        ) : null}
      </Card>

      {waiting && writesOn ? <p className="mt-3 text-base">This link works for {ttlMinutes} minutes after the AI prepared it.</p> : null}
      {waiting && !writesOn ? (
        <Card className="mt-4 border-black p-4 text-base">AI changes are turned off for your company right now, so this cannot be approved.</Card>
      ) : null}

      {error ? (
        <p role="alert" className="mt-4 border-l-4 border-red-700 bg-red-50 p-3 text-base">
          {error}
        </p>
      ) : null}

      {waiting && writesOn ? (
        <BottomBar nav inlineAt="never">
          <div className="mx-auto flex w-full max-w-xl gap-3">
            <Button type="button" variant="secondary" size="lg" disabled={busy !== null} onClick={() => decide('decline')} className="min-h-[56px] flex-1 border-2 border-black">
              {busy === 'decline' ? 'Declining…' : 'Decline'}
            </Button>
            <Button type="button" size="lg" disabled={busy !== null} onClick={() => decide('approve')} className="min-h-[56px] flex-[2] text-xl font-bold">
              {busy === 'approve' ? 'Saving…' : 'Approve'}
            </Button>
          </div>
        </BottomBar>
      ) : null}
    </div>
  )
}
