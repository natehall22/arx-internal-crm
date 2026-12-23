'use client'

import { AlertTriangle, CheckCircle2, Clock, Loader2 } from 'lucide-react'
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
  /** One plain line for the change ("Add "Slab grade" — $400.00 per lot to Default Pricebook"); the title stands in when a tool has none. */
  summary?: string | null
  lines: Array<{ label: string; value: string }>
  links: Array<{ label: string; path: string }>
  warnings: string[]
  status: string
  result: { summary: string; links: Array<{ label: string; path: string }> } | null
  writesOn: boolean
  /** When the approve window closes (ISO) and that time on the company's clock ("12:44 PM"). */
  expiresAt?: string | null
  expiresLabel?: string | null
  /** Other changes waiting for this person that can be approved together on /ai-changes. */
  othersWaiting?: number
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

/** Minutes left until `iso` (never negative), refreshed every 20 seconds; null when there is no expiry. */
function useMinutesLeft(iso: string | null | undefined): number | null {
  const calc = React.useCallback(() => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000)) : null), [iso])
  const [left, setLeft] = React.useState<number | null>(calc)
  React.useEffect(() => {
    setLeft(calc())
    if (!iso) return
    const t = setInterval(() => setLeft(calc()), 20_000)
    return () => clearInterval(t)
  }, [iso, calc])
  return left
}

/** The exact change: one big line, then each detail as a readable label / value row. Plain text only (React escapes it). */
export function ChangeDetails({ title, summary, lines, warnings, links }: { title: string; summary?: string | null; lines: Props['lines']; warnings: string[]; links: Props['links'] }) {
  return (
    <Card className="overflow-hidden" aria-label="The change">
      <div className="border-b border-surface-line px-4 py-4 sm:px-5">
        <p className="text-base font-medium text-ink">{title}</p>
        {summary ? <p className="mt-1 break-words text-xl font-bold leading-snug text-ink">{summary}</p> : null}
      </div>
      <dl className="divide-y divide-surface-line">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[minmax(6.5rem,38%)_1fr] gap-3 px-4 py-3 sm:px-5">
            <dt className="text-base text-ink">{l.label}</dt>
            <dd className="whitespace-pre-wrap break-words text-base font-semibold text-ink">{l.value}</dd>
          </div>
        ))}
      </dl>
      {warnings.length > 0 ? (
        <div className="flex gap-3 border-t border-amber-300 bg-amber-50 px-4 py-3 text-base text-ink sm:px-5">
          <AlertTriangle aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <ul className="space-y-1">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {links.length > 0 ? (
        <p className="flex flex-wrap gap-x-5 border-t border-surface-line px-4 py-1 sm:px-5">
          {links.map((l) => (
            <Link key={l.path} href={l.path} className="inline-flex min-h-[44px] items-center text-base font-semibold text-ink underline underline-offset-4">
              {l.label}
            </Link>
          ))}
        </p>
      ) : null}
    </Card>
  )
}

/** The one-tap approve page (phone first). Approve is the big primary; Decline is a clear outlined secondary. */
export default function ReviewClient({ id, appName, personName, ttlMinutes, title, summary, lines, links, warnings, status, result, writesOn, expiresAt, expiresLabel, othersWaiting = 0 }: Props) {
  const [state, setState] = React.useState(status)
  const [saved, setSaved] = React.useState(result)
  const [stopped, setStopped] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<'approve' | 'decline' | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const left = useMinutesLeft(state === 'pending' ? expiresAt : null)
  const shownState = state === 'pending' && left === 0 ? 'expired' : state

  async function decide(decision: 'approve' | 'decline') {
    if (busy) return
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
  const waiting = shownState === 'pending'
  const done = shownState === 'stopped' ? { heading: 'Not saved', text: stopped ?? 'This change was not saved.' } : doneCopy(shownState, ttlMinutes)
  const heading = shownState === 'applied' ? 'Saved' : waiting ? 'Approve this change?' : done.heading
  const [firstLink, ...otherLinks] = saved?.links ?? []
  const others =
    othersWaiting > 0 ? (
      <Link href="/ai-changes" className="inline-flex min-h-[44px] items-center text-base font-semibold text-ink underline underline-offset-4">
        {othersWaiting === 1 ? 'Review the other change waiting' : `Review the other ${othersWaiting} changes together`}
      </Link>
    ) : null

  return (
    <div className="flex flex-col gap-4 pb-48 text-ink sm:pb-6">
      <PageHeader title={heading} />

      {shownState === 'applied' ? (
        <Card role="status" className="p-5">
          <div className="flex items-start gap-3">
            <CheckCircle2 aria-hidden className="mt-0.5 h-7 w-7 shrink-0 text-green-700" />
            <div className="min-w-0">
              <p className="text-lg font-semibold text-ink">{saved?.summary ?? 'Saved.'}</p>
              <p className="mt-1 text-base text-ink">{backLine}</p>
            </div>
          </div>
          {firstLink ? (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button asChild size="lg" className="min-h-[52px]">
                <Link href={firstLink.path}>{firstLink.label}</Link>
              </Button>
              {otherLinks.map((l) => (
                <Button key={l.path} asChild variant="secondary" size="lg" className="min-h-[52px]">
                  <Link href={l.path}>{l.label}</Link>
                </Button>
              ))}
            </div>
          ) : null}
          {others ? <div className="mt-2">{others}</div> : null}
        </Card>
      ) : waiting ? (
        <div className="flex flex-col gap-2">
          <p className="text-base text-ink">
            <span className="font-semibold">{appName}</span> prepared this for {personName ? <span className="font-semibold">{personName}</span> : 'you'}. Nothing is saved until you tap Approve.
          </p>
          {writesOn ? (
            <p className="inline-flex items-center gap-2 text-base text-ink">
              <Clock aria-hidden className="h-5 w-5 shrink-0" />
              {expiresLabel && left !== null ? (
                <span>
                  Approve by <span className="font-semibold">{expiresLabel}</span> ({left === 1 ? '1 minute' : `${left} minutes`} left)
                </span>
              ) : (
                <span>This link works for {ttlMinutes} minutes after the AI prepared it.</span>
              )}
            </p>
          ) : null}
        </div>
      ) : (
        <Card role="status" className="p-5">
          <p className="text-base text-ink">{done.text}</p>
          {shownState === 'declined' ? <p className="mt-3 text-base text-ink">{backLine}</p> : null}
          {others ? <div className="mt-2">{others}</div> : null}
        </Card>
      )}

      <ChangeDetails title={title} summary={summary ?? null} lines={lines} warnings={warnings} links={links} />

      {waiting && others ? <p>{others}</p> : null}

      {waiting && !writesOn ? <Card className="p-4 text-base text-ink">AI changes are turned off for your company right now, so this cannot be approved. Ask an owner to turn them back on.</Card> : null}

      {error ? (
        <div role="alert" className="flex gap-3 rounded-ui border border-l-4 border-red-300 border-l-red-700 bg-red-50 p-4 text-base text-ink">
          <AlertTriangle aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
          <p>
            <span className="font-semibold">Not saved yet. </span>
            {error}
          </p>
        </div>
      ) : null}

      {waiting && writesOn ? (
        <BottomBar nav inlineAt="sm">
          <div className="mx-auto flex w-full max-w-xl gap-3">
            {/* Never `disabled` while saving: a disabled kit button turns gray, and Decline and Saving… looked the same. */}
            <Button type="button" variant="secondary" size="lg" aria-disabled={busy !== null} onClick={() => void decide('decline')} className="min-h-[56px] flex-1 border-2 border-ink text-lg font-semibold">
              {busy === 'decline' ? <Loader2 aria-hidden className="h-5 w-5 animate-spin" /> : null}
              {busy === 'decline' ? 'Declining…' : 'Decline'}
            </Button>
            <Button type="button" size="lg" aria-disabled={busy !== null} aria-busy={busy === 'approve' || undefined} onClick={() => void decide('approve')} className="min-h-[56px] flex-[2] text-xl font-bold">
              {busy === 'approve' ? <Loader2 aria-hidden className="h-5 w-5 animate-spin" /> : null}
              {busy === 'approve' ? 'Saving…' : 'Approve'}
            </Button>
          </div>
        </BottomBar>
      ) : null}
    </div>
  )
}
