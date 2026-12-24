'use client'

import { ChevronRight, CircleCheck, Clock, LoaderCircle } from 'lucide-react'
import Link from 'next/link'
import * as React from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button, Card, PageHeader } from '@/components/ui'

import { ChangeFacts, Problem } from '../ChangeFacts'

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

/** The exact change: one big line, then every detail. */
function ChangeDetails({ title, summary, lines, warnings, links }: Pick<Props, 'title' | 'summary' | 'lines' | 'warnings' | 'links'>) {
  return (
    <Card className="p-4 sm:p-4 sm:p-5" aria-label="The change">
      {summary ? <p className="text-ui-sm text-ink-muted">{title}</p> : null}
      <h2 className="mb-4 break-words text-ui-lg font-semibold text-ink">{summary ?? title}</h2>
      <ChangeFacts lines={lines} warnings={warnings} />
      {links.length > 0 ? (
        <p className="mt-2 flex flex-wrap gap-x-5">
          {links.map((l) => (
            <Link key={l.path} href={l.path} className="inline-flex min-h-[44px] items-center gap-1 text-ui-base font-semibold text-ink">
              {l.label}
              <ChevronRight aria-hidden strokeWidth={1.75} className="h-4 w-4" />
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
      <Link href="/ai-changes" className="inline-flex min-h-[44px] items-center gap-1 text-ui-base font-semibold text-ink">
        {othersWaiting === 1 ? 'Review the other change waiting' : `Review the other ${othersWaiting} changes together`}
        <ChevronRight aria-hidden strokeWidth={1.75} className="h-4 w-4" />
      </Link>
    ) : null

  return (
    <div className="flex flex-col gap-4 pb-48 text-ink sm:gap-6 sm:pb-6">
      <PageHeader title={heading} className="pb-0" />

      {shownState === 'applied' ? (
        <Card role="status" className="p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <CircleCheck aria-hidden strokeWidth={1.75} className="mt-0.5 h-6 w-6 shrink-0 text-green-700" />
            <div className="min-w-0">
              <p className="text-ui-lg font-semibold text-ink">{saved?.summary ?? 'Saved.'}</p>
              <p className="mt-1 text-ui-base text-ink">{backLine}</p>
            </div>
          </div>
          {firstLink ? (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button asChild size="lg">
                <Link href={firstLink.path}>{firstLink.label}</Link>
              </Button>
              {otherLinks.map((l) => (
                <Button key={l.path} asChild variant="secondary" size="lg">
                  <Link href={l.path}>{l.label}</Link>
                </Button>
              ))}
            </div>
          ) : null}
          {others ? <div className="mt-2">{others}</div> : null}
        </Card>
      ) : waiting ? (
        <div className="flex flex-col gap-2">
          <p className="text-ui-base text-ink">
            <span className="font-semibold">{appName}</span> prepared this for {personName ? <span className="font-semibold">{personName}</span> : 'you'}. Nothing is saved until you tap Approve.
          </p>
          {writesOn ? (
            <p className="inline-flex items-center gap-2 text-ui-base text-ink">
              <Clock aria-hidden strokeWidth={1.75} className="h-5 w-5 shrink-0" />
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
        <Card role="status" className="p-4 sm:p-5">
          <p className="text-ui-base text-ink">{done.text}</p>
          {shownState === 'declined' ? <p className="mt-3 text-ui-base text-ink">{backLine}</p> : null}
          {others ? <div className="mt-2">{others}</div> : null}
        </Card>
      )}

      <div data-fix={`ai:${id}`}><ChangeDetails title={title} summary={summary ?? null} lines={lines} warnings={warnings} links={links} /></div>

      {waiting && others ? <p>{others}</p> : null}

      {waiting && !writesOn ? <Problem>AI changes are turned off for your company right now, so this cannot be approved. Ask an owner to turn them back on.</Problem> : null}
      {error ? <Problem>{error}</Problem> : null}

      {waiting && writesOn ? (
        <BottomBar nav inlineAt="sm">
          <div className="flex w-full gap-3 sm:justify-end">
            {/* Never `disabled` while saving: a disabled kit button turns gray, and Decline and Saving… looked the same. */}
            <Button type="button" variant="secondary" size="lg" aria-disabled={busy !== null} onClick={() => void decide('decline')} className="min-h-[56px] flex-1 text-ui-base sm:flex-none">
              {busy === 'decline' ? <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" /> : null}
              {busy === 'decline' ? 'Declining…' : 'Decline'}
            </Button>
            <Button type="button" size="lg" aria-disabled={busy !== null} aria-busy={busy === 'approve' || undefined} onClick={() => void decide('approve')} className="min-h-[56px] flex-[2] text-ui-base sm:flex-none sm:min-w-[12rem]">
              {busy === 'approve' ? <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" /> : null}
              {busy === 'approve' ? 'Saving…' : 'Approve'}
            </Button>
          </div>
        </BottomBar>
      ) : null}
    </div>
  )
}
