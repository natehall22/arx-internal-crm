'use client'

import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import Link from 'next/link'
import * as React from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button, Card, PageHeader } from '@/components/ui'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/ui/empty-state'

export type BatchItem = {
  id: string
  title: string
  summary: string | null
  lines: Array<{ label: string; value: string }>
  warnings: string[]
  appName: string
  expiresLabel: string
  batchable: boolean
}
type Result = { id: string; ok: boolean; status: string; summary?: string; error?: string }

/**
 * Several AI changes for the same person on one list (owner, 2026-12-23: Evan's AI prepared 15 price book items one at a
 * time). Low-risk changes get a checkbox (all ticked to start); one tap sends the ticked ones and EACH is approved by the
 * same engine as its own page. Money, contract, carrier and customer-message changes are listed apart with "Open".
 */
export default function BatchClient({ items, writesOn }: { items: BatchItem[]; writesOn: boolean }) {
  const batchable = items.filter((i) => i.batchable)
  const single = items.filter((i) => !i.batchable)
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set(batchable.map((i) => i.id)))
  const [busy, setBusy] = React.useState<'approve' | 'decline' | null>(null)
  const [results, setResults] = React.useState<Map<string, Result>>(new Map())
  const [error, setError] = React.useState<string | null>(null)

  const open = batchable.filter((i) => !results.get(i.id)?.ok)
  const chosen = open.filter((i) => picked.has(i.id))
  const allOn = open.length > 0 && chosen.length === open.length
  const saved = Array.from(results.values()).filter((r) => r.ok && r.status === 'saved').length
  const declined = Array.from(results.values()).filter((r) => r.ok && r.status === 'declined').length
  const failed = Array.from(results.values()).filter((r) => !r.ok).length

  function toggle(id: string) {
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(id)) n.delete(id)
      else n.add(id)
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
      if (res.status === 401) setError('You were signed out. Reload this page and sign in, then try again. Nothing was saved.')
      else if (!res.ok || !j.results) setError(j.error ?? 'Something went wrong. Nothing was saved. Try again.')
      else
        setResults((prev) => {
          const n = new Map(prev)
          for (const r of j.results ?? []) n.set(r.id, r)
          return n
        })
    } catch {
      setError('No connection. Nothing was saved. Try again.')
    }
    setBusy(null)
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="Changes waiting for you" />
        <EmptyState title="Nothing is waiting" body="When your AI app prepares a change, it shows up here until you approve or decline it." action={<Button asChild size="lg"><Link href="/today">Go to Today</Link></Button>} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 pb-48 text-ink sm:pb-6">
      <PageHeader title="Changes waiting for you" subtitle="Your AI app prepared these. Nothing is saved until you approve it." />

      {saved + declined + failed > 0 ? (
        <Card role="status" className="flex items-start gap-3 p-4">
          <CheckCircle2 aria-hidden className="mt-0.5 h-6 w-6 shrink-0 text-green-700" />
          <p className="text-base text-ink">
            {[saved ? `${saved} saved` : '', declined ? `${declined} declined` : '', failed ? `${failed} not saved (see below)` : ''].filter(Boolean).join(' · ')}.
            {open.length === 0 && single.length === 0 ? ' You can go back to your AI app now.' : ''}
          </p>
        </Card>
      ) : null}

      {batchable.length > 0 ? (
        <section aria-label="Approve together" className="flex flex-col gap-3">
          {open.length > 1 ? (
            <label className="flex min-h-[48px] cursor-pointer items-center gap-3 px-1 text-base font-semibold text-ink">
              <Checkbox checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(open.map((i) => i.id)))} />
              Select all ({open.length})
            </label>
          ) : null}
          {batchable.map((i) => {
            const r = results.get(i.id)
            const done = r?.ok === true
            return (
              <Card key={i.id} className="overflow-hidden">
                <label className={`flex gap-3 p-4 ${done ? '' : 'cursor-pointer'}`}>
                  {done ? <CheckCircle2 aria-label={r?.status === 'declined' ? 'Declined' : 'Saved'} className="mt-0.5 h-6 w-6 shrink-0 text-green-700" /> : <Checkbox className="mt-0.5" checked={picked.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Pick: ${i.summary ?? i.title}`} />}
                  <span className="min-w-0 flex-1">
                    <span className="block text-base font-medium text-ink">{i.title}</span>
                    <span className="mt-0.5 block break-words text-lg font-bold leading-snug text-ink">{i.summary ?? i.lines.map((l) => l.value).slice(0, 2).join(' · ')}</span>
                    {!done ? (
                      <span className="mt-2 block text-base text-ink">
                        {i.lines.slice(0, 4).map((l) => `${l.label}: ${l.value}`).join(' · ')}
                      </span>
                    ) : null}
                    {i.warnings.length > 0 && !done ? (
                      <span className="mt-2 flex gap-2 text-base text-ink">
                        <AlertTriangle aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                        {i.warnings.join(' ')}
                      </span>
                    ) : null}
                    <span className="mt-2 block text-sm text-ink">
                      {done ? (r?.status === 'declined' ? 'Declined. Nothing was saved.' : r?.summary ?? 'Saved.') : `From ${i.appName} · approve by ${i.expiresLabel}`}
                    </span>
                    {r && !r.ok ? <span className="mt-2 block border-l-4 border-red-700 bg-red-50 px-3 py-2 text-base text-ink">Not saved. {r.error}</span> : null}
                  </span>
                </label>
                {!done ? (
                  <Link href={`/ai-changes/${i.id}`} className="flex min-h-[44px] items-center border-t border-surface-line px-4 text-base font-semibold text-ink underline underline-offset-4">
                    Open this one
                  </Link>
                ) : null}
              </Card>
            )
          })}
        </section>
      ) : null}

      {single.length > 0 ? (
        <section aria-label="One at a time" className="flex flex-col gap-3">
          <h2 className="pt-2 text-lg font-bold text-ink">Review one at a time</h2>
          <p className="text-base text-ink">These move money, change contract terms or reach a customer, so each one is approved on its own page.</p>
          {single.map((i) => (
            <Card key={i.id} className="flex items-center justify-between gap-3 p-4">
              <span className="min-w-0">
                <span className="block text-base font-medium text-ink">{i.title}</span>
                <span className="block break-words text-base font-semibold text-ink">{i.summary ?? i.lines.map((l) => l.value).slice(0, 2).join(' · ')}</span>
              </span>
              <Button asChild variant="secondary" size="lg" className="min-h-[48px] border-2 border-ink">
                <Link href={`/ai-changes/${i.id}`}>Open</Link>
              </Button>
            </Card>
          ))}
        </section>
      ) : null}

      {!writesOn ? <Card className="p-4 text-base text-ink">AI changes are turned off for your company right now, so these cannot be approved. Ask an owner to turn them back on.</Card> : null}

      {error ? (
        <div role="alert" className="flex gap-3 rounded-ui border border-l-4 border-red-300 border-l-red-700 bg-red-50 p-4 text-base text-ink">
          <AlertTriangle aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
          <p>
            <span className="font-semibold">Not saved yet. </span>
            {error}
          </p>
        </div>
      ) : null}

      {writesOn && open.length > 0 ? (
        <BottomBar nav inlineAt="sm">
          <div className="mx-auto flex w-full max-w-xl gap-3">
            <Button type="button" variant="secondary" size="lg" aria-disabled={busy !== null || chosen.length === 0} onClick={() => void decide('decline')} className="min-h-[56px] flex-1 border-2 border-ink text-lg font-semibold">
              {busy === 'decline' ? <Loader2 aria-hidden className="h-5 w-5 animate-spin" /> : null}
              {busy === 'decline' ? 'Declining…' : 'Decline'}
            </Button>
            <Button type="button" size="lg" aria-disabled={busy !== null || chosen.length === 0} onClick={() => void decide('approve')} className="min-h-[56px] flex-[2] text-xl font-bold">
              {busy === 'approve' ? <Loader2 aria-hidden className="h-5 w-5 animate-spin" /> : null}
              {busy === 'approve' ? 'Saving…' : chosen.length === 0 ? 'Pick changes' : chosen.length === 1 ? 'Approve 1' : `Approve ${chosen.length}`}
            </Button>
          </div>
        </BottomBar>
      ) : null}
    </div>
  )
}
