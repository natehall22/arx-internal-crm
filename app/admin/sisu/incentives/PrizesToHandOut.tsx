'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toast'
import { formatDate } from '@/lib/format'
import type { HandOutWin } from '@/lib/sisu-handout'

const BOX = 'rounded-card border border-surface-line bg-surface shadow-card'
const LINK = 'inline-flex min-h-tap items-center rounded-ui font-semibold text-ink underline underline-offset-4'

/** Heat gift cards and cash that does not go through payroll, each with "Mark handed out" and Undo (lib/sisu-handout.ts). */
export default function PrizesToHandOut() {
  const [view, setView] = useState<'owed' | 'handed_out'>('owed')
  const [wins, setWins] = useState<HandOutWin[] | null>(null)
  const [canRunStore, setCanRunStore] = useState(false)
  const [failed, setFailed] = useState(false)
  /** Wins flipped on this screen since it loaded: they stay put, so a wrong tap is undone where it was made. */
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  /** Which list is being asked for: an answer for any other is thrown away. */
  const ask = useRef(0)

  const load = useCallback(async () => {
    const mine = ++ask.current
    setWins(null)
    setFailed(false)
    setFlipped(new Set())
    try {
      const res = await fetch(`/api/admin/incentives?resource=prizes${view === 'handed_out' ? '&view=handed_out' : ''}`)
      if (!res.ok) throw new Error()
      const data = await res.json()
      if (mine !== ask.current) return
      setWins(data.wins ?? [])
      setCanRunStore(data.canRunStore === true)
    } catch {
      if (mine === ask.current) setFailed(true)
    }
  }, [view])

  useEffect(() => { load() }, [load])

  const set = async (id: string, handedOut: boolean) => {
    setBusy((b) => new Set(b).add(id))
    try {
      const res = await fetch('/api/admin/incentives', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resource: 'heat_win', id, handed_out: handedOut }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error)
      setFlipped((f) => {
        const next = new Set(f)
        if (handedOut === (view === 'owed')) next.add(id)
        else next.delete(id)
        return next
      })
    } catch (e) {
      toast.error((e as Error).message || 'That did not save. Try again.')
    }
    setBusy((b) => {
      const next = new Set(b)
      next.delete(id)
      return next
    })
  }

  return (
    <div className="space-y-4">
      <Segmented
        label="Show prizes"
        className="max-sm:w-full max-sm:[&_button]:flex-auto"
        value={view}
        onChange={setView}
        items={[{ value: 'owed', label: 'To hand out' }, { value: 'handed_out', label: 'Handed out' }]}
      />
      <p className="text-ui-sm text-ink-muted">
        Heat gift cards, and heat cash that does not go through payroll. Item prizes are handed out in the prize store, contest prizes on Contests.
      </p>
      {canRunStore && <Link href="/sisu/store/manage" className={LINK}>Prize store requests</Link>}

      {failed ? (
        <div role="alert" className="rounded-card border border-red-300 bg-red-50 p-4 text-ui-base font-medium text-red-900">
          <p>Could not load the prizes.</p>
          <Button variant="secondary" className="mt-2" onClick={load}>Try again</Button>
        </div>
      ) : !wins ? (
        <div role="status" aria-label="Loading prizes"><Skeleton className="h-32 w-full" /></div>
      ) : wins.length === 0 ? (
        <EmptyState title={view === 'owed' ? 'Nothing to hand out' : 'Nothing handed out yet'} />
      ) : (
        <ul className={`${BOX} divide-y divide-surface-line`}>
          {wins.map((w) => {
            const out = (view === 'handed_out') !== flipped.has(w.id)
            const label = `${w.who}, ${w.what}, ${w.heat}`
            return (
              <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="break-words text-ui-base font-semibold text-ink">{w.who} · {w.what}</p>
                  <p className="break-words text-ui-sm text-ink">{w.heat}{w.detail ? ` · ${w.detail}` : ''}</p>
                  <p className="text-ui-sm text-ink-muted">
                    {w.won_on ? `Won ${formatDate(w.won_on)}` : 'Won'}
                    {out && (view === 'owed' ? ' · Handed out just now' : w.handed_out_on ? ` · Handed out ${formatDate(w.handed_out_on)}` : '')}
                  </p>
                  {w.note && <p className="text-ui-sm font-medium text-ink">{w.note}</p>}
                </div>
                <Button
                  variant={out ? 'ghost' : 'secondary'}
                  className="min-h-tap max-sm:w-full"
                  disabled={busy.has(w.id)}
                  aria-label={`${out ? 'Undo handed out' : 'Mark handed out'}: ${label}`}
                  onClick={() => set(w.id, !out)}
                >
                  {out ? 'Undo' : 'Mark handed out'}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
