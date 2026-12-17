'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatInTimeZone } from 'date-fns-tz'

import { CountTo } from '@/components/ui/count-to'
import { useRankSlide } from '@/components/ui/use-rank-slide'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import type { ContestBoard } from '@/lib/sisu-contests-db'

const POLL_MS = 30_000

const PHASE_WORDS: Record<ContestBoard['phase'], string> = {
  upcoming: 'Starts soon',
  live: 'Live',
  ended: 'Ended — results coming',
  settled: 'Final',
  cancelled: 'Cancelled',
}

const when = (iso: string, tz: string) => formatInTimeZone(new Date(iso), tz, 'EEE MMM d, h:mm a')

/**
 * The live contest board (phone first, light): names, ranks and counts only (no money on a board). Shared motion
 * (components/ui/count-to.tsx, use-rank-slide.ts): every count moves when a poll brings a new value; only YOUR own count is
 * remembered (`<memoryPrefix>:<contest>:me`, needs the page's MotionMemoryProvider), so it counts from what you last saw — a
 * key per row would fill the 2 KB motion cookie (the dashboard scoreboard rule). Rows slide from the order you last saw
 * (localStorage `<memoryPrefix>:<contest>:order`). Polls every 30 s while the contest is live.
 */
export default function ContestBoardClient({ contestId, initial, memoryPrefix = 'sisu-contest' }: { contestId: string; initial?: { available: boolean; message?: string; board?: ContestBoard }; memoryPrefix?: string }) {
  const [data, setData] = useState(initial ?? null)
  const [error, setError] = useState<string | null>(null)
  const listRef = useRef<HTMLOListElement>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/sisu/contests/${contestId}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not load the contest')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the contest')
    }
  }, [contestId])

  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])

  const board = data?.board
  useEffect(() => {
    if (board?.phase !== 'live' && board?.phase !== 'upcoming') return
    const t = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(t)
  }, [board?.phase, load])

  useRankSlide(listRef, (board?.rows ?? []).map((r) => r.userId).join('|'), `${memoryPrefix}:${contestId}:order`)

  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this contest? Nobody wins: no places, points, prizes or cash.' }))) return
    const res = await fetch(`/api/sisu/contests/${contestId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(json.error || 'Could not cancel')
    toast('Cancelled')
    void load()
  }

  if (error && !board) return <p className="rounded-ui border border-red-200 bg-red-50 p-4 text-base text-red-900">{error}</p>
  if (data && !data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>
  if (!board) return <p className="p-4 text-base text-ink-muted">Loading…</p>

  return (
    <div className="space-y-4">
      <PageHeader className="pb-0" title={board.name} subtitle={`${board.formatLabel} · ${board.metricLabel}`} />
      <Card className="p-4">
        <p className="text-sm text-ink">
          <Badge tone={board.phase === 'live' ? 'success' : 'neutral'} className="mr-2">{PHASE_WORDS[board.phase]}</Badge>
          {when(board.startsAt, board.timeZone)} → {when(board.endsAt, board.timeZone)}
        </p>
        {board.parent && (
          <p className="mt-2 text-sm text-ink">
            Part of <Link className="font-semibold text-brand-700 underline" href={`/sisu/contests/${board.parent.id}`}>{board.parent.name}</Link>
          </p>
        )}
        {board.myReward && <p className="mt-3 rounded-ui bg-emerald-50 p-3 text-base font-semibold text-emerald-950">You won: {board.myReward}</p>}
        {board.rewards.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Rewards">
            {board.rewards.map((r) => (
              <li key={r.place} className="rounded-full border border-surface-line bg-surface-subtle px-3 py-1 text-sm text-ink">
                <span className="font-bold">#{r.place}</span> {r.label}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {board.teams && (
        <section className="rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Teams">
          <h2 className="text-lg font-bold text-ink">Teams</h2>
          <ol className="mt-2 divide-y divide-surface-line">
            {board.teams.map((t) => (
              <li key={t.teamManagerId} className="flex min-h-[44px] items-center gap-3 py-2">
                <span className="w-8 text-lg font-black text-ink">{t.rank}</span>
                <span className="min-w-0 flex-1 break-words text-base text-ink">{t.name}</span>
                <span className="text-lg font-black tabular-nums text-ink"><CountTo value={t.value} /></span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Standings">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-lg font-bold text-ink">Standings</h2>
          <span className="text-sm text-ink-muted">{board.valueLabel}</span>
        </div>
        {board.rows.length === 0 ? (
          <p className="mt-2 text-base text-ink-muted">{board.phase === 'cancelled' ? 'This contest was cancelled.' : 'Nobody has entered yet.'}</p>
        ) : (
          <ol ref={listRef} className="mt-2 divide-y divide-surface-line">
            {board.rows.map((r) => (
              <li key={r.userId} data-rank-key={r.userId} className={`flex min-h-[44px] items-center gap-3 py-2 ${r.isMe ? 'rounded-ui bg-brand-50 px-2' : ''}`}>
                <span className="w-8 text-lg font-black text-ink">{r.rank}</span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-base font-semibold text-ink">{r.name}{r.isMe ? ' (you)' : ''}</span>
                  {r.team && <span className="block text-sm text-ink-muted">{r.team}</span>}
                </span>
                {r.place && <Badge tone="warning">#{r.place}</Badge>}
                <span className="text-lg font-black tabular-nums text-ink"><CountTo value={r.value} memoryKey={r.isMe ? `${memoryPrefix}:${board.id}:me` : undefined} /></span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {board.weeks.length > 0 && (
        <section className="rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Weekly heats">
          <h2 className="text-lg font-bold text-ink">Weekly heats</h2>
          <p className="text-sm text-ink-muted">1st = 3 season points, 2nd = 2, 3rd = 1.</p>
          <ul className="mt-2 divide-y divide-surface-line">
            {board.weeks.map((w) => (
              <li key={w.id}>
                <Link href={`/sisu/contests/${w.id}`} className="flex min-h-[44px] items-center justify-between gap-2 py-2 text-base text-ink">
                  <span className="min-w-0 break-words font-semibold">{w.name}</span>
                  <span className="shrink-0 text-sm text-ink-muted">{PHASE_WORDS[w.phase]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {board.canCancel && (
        <button type="button" onClick={cancel} className="min-h-[44px] w-full rounded-ui border border-red-300 bg-white px-4 text-base font-semibold text-red-800">
          Cancel contest
        </button>
      )}
    </div>
  )
}
