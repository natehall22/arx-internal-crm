'use client'

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { fewerLine, finishRow, gainLine, goalRow, monthLine, noStepLine, paceHint, stepLine, stepTitle, type CoachForecast, type CoachRow } from '@/lib/coaching-step'

/** An answer someone already opened, until it is too old to show again. */
export type KeptMonth = { data: CoachForecast; until: number }
const fresh = (kept: Map<string, KeptMonth>, id: string): CoachForecast | null => { const k = kept.get(id); return k && Date.now() < k.until ? k.data : null }

const isForecast = (d: unknown): d is CoachForecast => { const x = d as Partial<CoachForecast> | null; return !!x && !!x.month?.counts && !!x.lately?.counts && !!x.words && Array.isArray(x.thin) && Array.isArray(x.compared) }

/** One person's month at the top of their Team Coaching page: where it stands, and the one step to coach. `goal` = the count from their income goal. */
export function PersonMonth({ userId, self, goal, kept }: { userId: string; self: boolean; goal: { sales: number; sets: number | null } | null; /** Answers of people already opened, for as long as the server says they stay true: each one reads a year of the company's work. */ kept: Map<string, KeptMonth> }) {
  const [data, setData] = useState<CoachForecast | null>(() => fresh(kept, userId))
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    const have = fresh(kept, userId)
    setFailed(false)
    setData(have)
    if (have) return
    let live = true
    fetch(`/api/coaching/forecast?userId=${encodeURIComponent(userId)}`, { cache: 'no-store' })
      .then(async (r) => (r.ok ? await r.json() : null))
      .catch(() => null)
      .then((d) => {
        if (isForecast(d)) kept.set(userId, { data: d, until: Date.now() + (d.freshForMs ?? 0) })
        if (live) isForecast(d) ? setData(d) : setFailed(true)
      })
    return () => { live = false }
  }, [userId, tries, kept])

  if (failed) return <Card className="flex flex-wrap items-center justify-between gap-3 p-4"><p role="alert" className="m-0 text-ui-base text-ink">This month could not be loaded.</p><Button variant="secondary" onClick={() => setTries((n) => n + 1)}>Try again</Button></Card>
  if (!data) return <Card className="p-4"><p role="status" className="m-0 text-ui-base text-ink">Working out this month…</p></Card>

  const { month, lately, words, kind, sold, step } = data
  const quotes = data.shape === 'quotes' && kind === 'closer'
  const tile = (label: string, n: number, recent: number): StatTile => ({ label, value: n, hint: paceHint(recent, lately.days), keepHint: true })
  const sales = tile('Sales', month.counts.sales, lately.counts.sales)
  const tiles = quotes ? [tile('Quotes sent', month.quotes, lately.quotes), sales]
    : kind === 'setter' ? [tile(words.sets, month.counts.sets, lately.counts.sets), tile(words.sits, month.counts.sits, lately.counts.sits), sales]
    : [tile(words.sits, month.counts.sits, lately.counts.sits), sales]
  const target = goalRow(data, goal)
  const rows: [string, CoachRow][] = [...(sold ? [['Likely finish', finishRow(sold)] as [string, CoachRow]] : []), ...(target ? [['Goal', target] as [string, CoachRow]] : [])]
  const fewer = fewerLine(data, self)
  return (
    <Card className="p-4 text-ink sm:p-6">
      <h2 className="m-0 text-ui-base font-semibold">{month.label}</h2>
      <p className="m-0 mt-1 text-ui-section font-semibold" data-testid="coach-month">
        {monthLine(data)}
      </p>
      {rows.length ? (
        <dl className="m-0 mt-2">
          {rows.map(([label, row]) => (
            <div key={label} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-b border-surface-line py-2">
              <dt className="text-ui-base">{label}</dt>
              <dd className="m-0 text-right text-ui-base font-semibold tabular-nums">{row.value}</dd>
              {row.note ? <dd className="col-span-2 m-0 text-ui-sm">{row.note}</dd> : null}
            </div>
          ))}
        </dl>
      ) : null}
      <StatTiles tiles={tiles} className="mt-3" />
      <div className="mt-4 rounded-ui border border-surface-line bg-inset p-3" data-testid="coach-step">
        <h3 className="m-0 text-ui-base font-semibold">{self ? 'Work on this' : 'Coach this'}{step ? `: ${stepTitle(step, words)}` : ''}</h3>
        {step ? <p className="m-0 mt-1 text-ui-base">{stepLine(step, words)}</p> : <p className="m-0 mt-1 text-ui-base">{noStepLine(data, self)}</p>}
        {step ? <p className="m-0 mt-1 text-ui-base font-semibold">{gainLine(step, words)}</p> : null}
        {fewer ? <p className="m-0 mt-2 text-ui-base">{fewer}</p> : null}
      </div>
    </Card>
  )
}
