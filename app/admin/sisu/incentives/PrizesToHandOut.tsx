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
  /** Owners and admins mark and undo; they also run the prize store. */
  const [canMark, setCanMark] = useState(false)
  const [failed, setFailed] = useState(false)
  /** Wins changed on this screen since it loaded: they stay put, so a wrong tap is undone where it was made. */
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  /** When each row last changed: a slow double tap must not undo itself. */
  const changedAt = useRef(new Map<string, number>())
  const [round, setRound] = useState(0)
  const reload = useCallback(() => setRound((n) => n + 1), [])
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
      setCanMark(data.canMark === true)
    } catch {
      if (mine === ask.current) setFailed(true)
    }
  }, [view])

  useEffect(() => { load() }, [load, round])

  const set = async (win: HandOutWin, handedOut: boolean) => {
    const { id } = win
    if (Date.now() - (changedAt.current.get(id) ?? 0) < 1000) return
    const list = ask.current
    setBusy((b) => new Set(b).add(id))
    try {
      const res = await fetch('/api/admin/incentives', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resource: 'heat_win', id, handed_out: handedOut, ...(handedOut ? {} : { paid_at: win.paid_at }) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error)
      // The list was asked for again while this saved: show what is stored, not this answer.
      if (list !== ask.current) reload()
      else {
        changedAt.current.set(id, Date.now())
        setWins((all) => all && all.map((w) => (w.id === id ? { ...w, paid_at: data.paid_at ?? null } : w)))
        setFlipped((f) => {
          const next = new Set(f)
          if (handedOut === (view === 'owed')) next.add(id)
          else next.delete(id)
          return next
        })
      }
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
      {canMark && <Link href="/sisu/store/manage" className={LINK}>Prize store requests</Link>}

      {failed ? (
        <div role="alert" className="rounded-card border border-red-300 bg-red-50 p-4 text-ui-base font-medium text-red-900">
          <p>Could not load the prizes.</p>
          <Button variant="secondary" className="mt-2" onClick={reload}>Try again</Button>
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
                    {out && (view === 'owed' || flipped.has(w.id) ? ' · Handed out just now' : w.handed_out_on ? ` · Handed out ${formatDate(w.handed_out_on)}${w.handed_out_by ? ` by ${w.handed_out_by}` : ''}` : '')}
                  </p>
                  {w.note && <p className="text-ui-sm font-medium text-ink">{w.note}</p>}
                </div>
                {canMark && !w.locked && (
                  <Button
                    variant={out ? 'ghost' : 'secondary'}
                    className="min-h-tap max-sm:w-full"
                    disabled={busy.has(w.id)}
                    aria-label={`${out ? 'Undo handed out' : 'Mark handed out'}: ${label}`}
                    onClick={() => set(w, !out)}
                  >
                    {out ? 'Undo' : 'Mark handed out'}
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
