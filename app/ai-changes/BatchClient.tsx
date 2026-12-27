'use client'

import { ChevronRight, CircleCheck, LoaderCircle } from 'lucide-react'
import Link from 'next/link'
import * as React from 'react'

import { Button, Card, PageHeader } from '@/components/ui'
import { BottomBar } from '@/components/ui/bottom-bar'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/ui/empty-state'
import { alertClass } from '@/lib/color-code'

import { ChangeFacts, Problem } from './ChangeFacts'

export type BatchItem = {
  id: string
  title: string
  summary: string | null
  lines: Array<{ label: string; value: string }>
  warnings: string[]
  appName: string
  expiresLabel: string
  batchable: boolean
  /** Kind of change, in plain words ("New price book items"); the list is grouped by it. */
  group: string
}
type Result = { id: string; ok: boolean; status: string; summary?: string; error?: string; final?: boolean; records?: Array<{ label: string; path: string }> }

/**
 * Several AI changes on one list, the main way to load a price list (owner, 2026-12-23). Every line of every change is shown
 * and nothing starts ticked (security review M7): "Select all" sits UNDER each group, so the list has gone past first. One
 * Approve; the server still saves each change through the one engine. Changes not on the batch list get their own page.
 */
export default function BatchClient({ items, writesOn }: { items: BatchItem[]; writesOn: boolean }) {
  const [picked, setPicked] = React.useState<Set<string>>(new Set())
  const [busy, setBusy] = React.useState<'approve' | 'decline' | null>(null)
  const [results, setResults] = React.useState<Map<string, Result>>(new Map())
  const [error, setError] = React.useState<string | null>(null)

  const batchable = items.filter((i) => i.batchable)
  const single = items.filter((i) => !i.batchable)
  const closed = (id: string) => results.get(id)?.ok === true || results.get(id)?.final === true
  const open = batchable.filter((i) => !closed(i.id))
  const chosen = open.filter((i) => picked.has(i.id))
  const groups = Array.from(new Set(batchable.map((i) => i.group))).map((name) => ({ name, items: batchable.filter((i) => i.group === name) }))
  const all = Array.from(results.values())
  const count = (f: (r: Result) => boolean) => all.filter(f).length
  const saved = count((r) => r.ok && r.status === 'saved')
  const declined = count((r) => r.ok && r.status === 'declined')
  const failed = count((r) => !r.ok)
  const records = Array.from(new Map(all.flatMap((r) => r.records ?? []).map((l) => [l.path, l])).values())

  function pick(ids: string[], on: boolean) {
    setPicked((p) => {
      const n = new Set(p)
      for (const id of ids) if (on) n.add(id)
      else n.delete(id)
      return n
    })
  }

  async function decide(decision: 'approve' | 'decline') {
    if (busy || chosen.length === 0) return
    setBusy(decision)
    setError(null)
    try {
      const res = await fetch('/api/ai-changes/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: chosen.map((i) => i.id), decision }) })
      const j = (await res.json().catch(() => ({}))) as { error?: string; results?: Result[] }
      if (res.status === 401) setError('You were signed out, so nothing was saved. Reload this page and sign in.')
      else if (!res.ok || !j.results) setError(j.error ?? 'Something went wrong. Reload to see what was saved, then try the rest again.')
      else {
        const got = j.results
        setResults((prev) => new Map([...Array.from(prev), ...got.map((r) => [r.id, r] as const)]))
        window.scrollTo?.({ top: 0 })
      }
    } catch {
      // The answer was lost, not necessarily the save: some may be in. Approving a saved one again saves nothing twice.
      setError('The connection dropped. Some changes may be saved. Reload to see what is still waiting.')
    }
    setBusy(null)
  }

  if (items.length === 0) {
    return (
      <>
        <PageHeader title="Changes to approve" />
        <Card className="p-4 sm:p-5">
          <EmptyState title="Nothing is waiting" body="Changes your AI app prepares show up here for you to approve." action={<Button asChild><Link href="/today">Go to Today</Link></Button>} />
        </Card>
      </>
    )
  }

  return (
    <div className="flex flex-col gap-4 pb-40 text-ink sm:gap-6">
      <PageHeader title="Changes to approve" subtitle="Look over the list, check what is right, then approve." className="pb-0" />

      {all.length > 0 ? (
        <Card role="status" className="p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <CircleCheck aria-hidden strokeWidth={1.75} className="mt-0.5 h-5 w-5 shrink-0 text-green-700" />
            <p className="text-ui-base font-medium">{[saved ? `${saved} saved` : '', declined ? `${declined} declined` : '', failed ? `${failed} not saved` : ''].filter(Boolean).join(' · ')}</p>
          </div>
          {failed > 0 ? <p className="mt-2 text-ui-base">The reason is on each one below.</p> : null}
          {saved > 0 && records.length > 0 ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {records.slice(0, 3).map((l) => (
                <Button key={l.path} asChild variant="secondary"><Link href={l.path}>{l.label}</Link></Button>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      {error ? <Problem>{error}</Problem> : null}
      {!writesOn ? <Problem>AI changes are turned off for your company, so these cannot be approved. Ask an owner to turn them on.</Problem> : null}

      {groups.map((g) => {
        const left = g.items.filter((i) => !closed(i.id))
        const on = left.length > 0 && left.every((i) => picked.has(i.id))
        return (
          <section key={g.name} aria-label={g.name}>
            <h2 className="mb-2 text-ui-lg font-semibold">
              {g.name} <span className="ml-1 text-ui-sm font-normal text-ink-muted">{g.items.length}</span>
            </h2>
            <Card className="overflow-hidden">
              <ul className="divide-y divide-surface-line">
                {g.items.map((i) => {
                  const r = results.get(i.id)
                  const name = i.summary ?? i.title
                  return (
                    <li key={i.id} className="flex items-start">
                      <label className={`flex min-w-0 flex-1 gap-3 py-3 pl-4 ${closed(i.id) ? '' : 'cursor-pointer'}`}>
                        {r?.ok ? (
                          <CircleCheck aria-label={r.status === 'declined' ? 'Declined' : 'Saved'} strokeWidth={1.75} className={`h-6 w-6 shrink-0 ${alertClass('success').ink}`} />
                        ) : (
                          <Checkbox checked={picked.has(i.id) && !closed(i.id)} disabled={closed(i.id) || !writesOn || busy !== null} onChange={(e) => pick([i.id], e.target.checked)} aria-label={name} />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="mb-1 block break-words text-ui-base font-semibold">{name}</span>
                          <ChangeFacts tight lines={i.lines} warnings={i.warnings} />
                          {r?.ok ? <span className="mt-1 block text-ui-sm">{r.status === 'declined' ? 'Declined. Nothing was saved.' : 'Saved'}</span> : null}
                          {r && !r.ok ? <span className="mt-2 block text-ui-sm font-medium text-danger">Not saved. {r.error}</span> : null}
                        </span>
                      </label>
                      <Link href={`/ai-changes/${i.id}`} aria-label={`Open ${name} on its own page`} className="flex h-12 w-11 shrink-0 items-center justify-center text-ink-muted">
                        <ChevronRight aria-hidden strokeWidth={1.75} className="h-5 w-5" />
                      </Link>
                    </li>
                  )
                })}
              </ul>
              {left.length > 1 && writesOn ? (
                <label className="flex min-h-[56px] cursor-pointer items-center gap-3 border-t border-surface-line bg-surface-subtle px-4 text-ui-base font-semibold">
                  <Checkbox checked={on} disabled={busy !== null} onChange={() => pick(left.map((i) => i.id), !on)} />
                  Select all {left.length}
                </label>
              ) : null}
            </Card>
          </section>
        )
      })}

      {single.length > 0 ? (
        <section aria-label="Approve one at a time">
          <h2 className="text-ui-lg font-semibold">
            Approve one at a time <span className="ml-1 text-ui-sm font-normal text-ink-muted">{single.length}</span>
          </h2>
          <p className="mb-2 text-ui-base text-ink-muted">Each of these has its own page.</p>
          <Card className="overflow-hidden">
            <ul className="divide-y divide-surface-line">
              {single.map((i) => (
                <li key={i.id}>
                  <Link href={`/ai-changes/${i.id}`} className="flex min-h-[64px] items-center gap-3 px-4 py-3 hover:bg-surface-subtle">
                    <span className="min-w-0 flex-1">
                      <span className="mb-1 block break-words text-ui-base font-semibold">{i.summary ?? i.title}</span>
                      <ChangeFacts tight lines={i.lines} warnings={i.warnings} />
                    </span>
                    <ChevronRight aria-hidden strokeWidth={1.75} className="h-5 w-5 shrink-0 text-ink-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      ) : null}

      {open.length > 0 ? <p className="text-ui-sm text-ink-muted">Prepared by {open[0].appName}. The first one runs out at {open[0].expiresLabel}.</p> : null}

      {/* Shown only once something is ticked: there is nothing to approve before that. */}
      {writesOn && chosen.length > 0 ? (
        <BottomBar nav inlineAt="never">
          <div className="mx-auto flex w-full max-w-3xl gap-3 sm:justify-end">
            {/* Not `disabled` while saving: a disabled kit button turns gray and the two looked the same. */}
            <Button type="button" variant="secondary" size="lg" aria-disabled={busy !== null} onClick={() => void decide('decline')} className="flex-1 text-ui-base sm:flex-none">
              {busy === 'decline' ? <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" /> : null}
              Decline {chosen.length}
            </Button>
            <Button type="button" size="lg" aria-disabled={busy !== null} aria-busy={busy === 'approve' || undefined} onClick={() => void decide('approve')} className="flex-[2] text-ui-base sm:flex-none sm:min-w-[12rem]">
              {busy === 'approve' ? <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" /> : null}
              Approve {chosen.length}
            </Button>
          </div>
        </BottomBar>
      ) : null}
    </div>
  )
}
