'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Avatar } from '@/components/team/TeamList'
import { CountTo } from '@/components/ui/count-to'
import { useRankSlide } from '@/components/ui/use-rank-slide'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { FillBar } from '@/components/ui/fill-bar'
import { MoreMenu } from '@/components/ui/more-menu'
import { PageHeader } from '@/components/ui/page-header'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import { timeRemainingLabel } from '@/lib/incentive-metrics'
import { CONTEST_PHASE_WORDS as PHASE_WORDS, contestWhen, phaseNow } from '@/lib/sisu-contest-display'
import type { ContestBoard } from '@/lib/sisu-contests-db'

const POLL_MS = 30_000

/** Places 1, 2, 3: gold, silver, bronze (app/globals.css: fixed fills with dark figures, readable in light and dark). */
const MEDALS: Record<number, string> = { 1: 'medal-gold', 2: 'medal-silver', 3: 'medal-bronze' }

/** "3 doors behind Bartholomew": the gap to the person just above, in the contest's own count. */
function gapLine(rows: ContestBoard['rows'], me: ContestBoard['rows'][number], unit: string): string {
  if (me.value <= 0) return ''
  const same = rows.find((r) => r.userId !== me.userId && r.value === me.value)
  const above = rows.filter((r) => r.value > me.value).sort((a, b) => a.value - b.value)[0]
  if (!above) return same ? `Tied for the lead with ${same.name.split(' ')[0]}` : 'In the lead'
  const gap = above.value - me.value
  const word = /^\S+s$/.test(unit) ? ` ${(gap === 1 ? unit.slice(0, -1) : unit).toLowerCase()}` : ''
  return `${gap.toLocaleString('en-US')}${word} behind ${above.name.split(' ')[0]}`
}

/**
 * The live contest board (phone first, light): names, ranks and counts only (no money on a board). Shared motion
 * (components/ui/count-to.tsx, use-rank-slide.ts): every count counts up from 0 on every open and from the old value when a poll brings a new one. Rows slide from the order you last saw
 * (localStorage `sisu-contest:<contest>:order`, the only thing remembered). Polls every 30 s while the contest is live.
 */
export default function ContestBoardClient({ contestId, initial }: { contestId: string; initial?: { available: boolean; message?: string; board?: ContestBoard } }) {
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

  useRankSlide(listRef, (board?.rows ?? []).map((r) => r.userId).join('|'), `sisu-contest:${contestId}:order`)

  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this contest?', description: 'Nobody wins: no places, points, prizes or cash.', confirmLabel: 'Cancel contest', cancelLabel: 'Keep it', destructive: true }))) return
    const res = await fetch(`/api/sisu/contests/${contestId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(json.error || 'Could not cancel')
    toast('Cancelled')
    void load()
  }

  if (error && !board) return <p className="rounded-ui border border-red-200 bg-red-50 p-4 text-base text-red-900">{error}</p>
  if (data && !data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>
  if (!board) return <p className="p-4 text-base text-ink-muted">Loading…</p>

  const phase = phaseNow(board.phase, board.startsAt, board.endsAt)
  const top = Math.max(1, ...board.rows.map((r) => r.value))

  return (
    <div className="space-y-4">
      <PageHeader
        className="pb-0"
        title={board.name}
        subtitle={`${board.formatLabel} · ${board.metricLabel}`}
        more={board.canCancel ? <MoreMenu items={[{ key: 'cancel', label: 'Cancel contest', onSelect: () => void cancel() }]} /> : undefined}
      />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Card className="p-4">
        <p className="text-[28px] font-bold leading-tight tabular-nums text-ink">{phase === 'live' ? timeRemainingLabel(board.endsAt) : PHASE_WORDS[phase]}</p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-base text-ink">
          {phase === 'live' && <Badge tone="success">Live</Badge>}
          {contestWhen(board.startsAt, board.endsAt, board.timeZone)}
        </p>
        {phase === 'ended' && <p className="mt-1 text-base font-semibold text-ink">Results soon.</p>}
        {board.parent && (
          <p className="mt-2 text-sm text-ink">
            Part of <Link className="font-semibold text-brand-700 underline" href={`/sisu/contests/${board.parent.id}`}>{board.parent.name}</Link>
          </p>
        )}
        {board.myReward && <p className="mt-3 rounded-ui bg-emerald-50 p-3 text-base font-semibold text-emerald-950">You won: {board.myReward}</p>}
        {board.rewards.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Rewards">
            {board.rewards.map((r) => (
              <li key={r.place} className={`rounded-full border border-surface-line px-3 py-1 text-sm ${MEDALS[r.place] ?? 'bg-surface-subtle text-ink'}`}>
                <span className="font-bold">#{r.place}</span> {r.label}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">

      {board.teams && (
        <section className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card" aria-label="Teams">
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

      <section className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card" aria-label="Standings">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-lg font-bold text-ink">Standings</h2>
          <span className="text-sm text-ink-muted">{board.valueLabel}</span>
        </div>
        {board.rows.length === 0 ? (
          <p className="mt-2 text-base text-ink-muted">{board.phase === 'cancelled' ? 'This contest was cancelled.' : 'Nobody has entered yet.'}</p>
        ) : (
          <ol ref={listRef} className="mt-2 divide-y divide-surface-line">
            {board.rows.map((r) => (
              <li key={r.userId} data-rank-key={r.userId} className={`flex min-h-[56px] items-center gap-3 px-2 py-2 ${r.isMe ? 'bg-brand-50' : ''}`}>
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-base font-black text-ink ${r.value > 0 ? MEDALS[r.rank] ?? '' : ''}`}>
                  {r.rank}
                </span>
                {board.rows.some((x) => x.photoUrl) && <Avatar name={r.name} online={false} size="md" photo={r.photoUrl} />}
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-base font-semibold text-ink">{r.name}{r.isMe ? ' (you)' : ''}</span>
                  {r.team && <span className="block text-sm text-ink-muted">{r.team}</span>}
                  <FillBar share={r.value / top} className="mt-1 h-2 w-full" barClassName="bg-theme-accent-fill" />
                  {r.isMe && board.phase !== 'settled' && gapLine(board.rows, r, board.valueLabel) ? <span className="mt-1 block text-sm font-medium text-ink">{gapLine(board.rows, r, board.valueLabel)}</span> : null}
                </span>
                {r.place && <Badge tone="warning">#{r.place}</Badge>}
                <span className="text-lg font-black tabular-nums text-ink"><CountTo value={r.value} /></span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {board.weeks.length > 0 && (
        <section className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card" aria-label="Weekly heats">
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

      </div>
      </div>
    </div>
  )
}
