'use client'

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { gainLine, goalLine, noStepLine, paceHint, soldLine, soldTested, stepLine, stepTitle, type CoachForecast } from '@/lib/coaching-step'
import { plural } from '@/lib/forecast-words'

const isForecast = (d: unknown): d is CoachForecast => { const x = d as Partial<CoachForecast> | null; return !!x && !!x.month?.counts && !!x.lately?.counts && !!x.words && Array.isArray(x.thin) }

/** One person's month at the top of their Team Coaching page: where it stands, and the one step to coach. `goal` = the count from their income goal. */
export function PersonMonth({ userId, self, goal }: { userId: string; self: boolean; goal: { sales: number; sets: number | null } | null }) {
  const [data, setData] = useState<CoachForecast | null>(null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let live = true
    setData(null)
    setFailed(false)
    fetch(`/api/coaching/forecast?userId=${encodeURIComponent(userId)}`, { cache: 'no-store' })
      .then(async (r) => (r.ok ? await r.json() : null))
      .catch(() => null)
      .then((d) => { if (live) isForecast(d) ? setData(d) : setFailed(true) })
    return () => { live = false }
  }, [userId, tries])

  if (failed) return <Card className="flex flex-wrap items-center justify-between gap-3 p-4"><p role="alert" className="m-0 text-ui-base text-ink">This month could not be loaded.</p><Button variant="secondary" onClick={() => setTries((n) => n + 1)}>Try again</Button></Card>
  if (!data) return <Card className="p-4"><p role="status" className="m-0 text-ui-base text-ink">Working out this month…</p></Card>

  const { month, lately, words, kind, sold, step } = data
  const quotes = data.shape === 'quotes' && kind === 'closer'
  const tile = (label: string, n: number, recent: number): StatTile => ({ label, value: n, hint: paceHint(recent, lately.days), keepHint: true })
  const sales = tile('Sales', month.counts.sales, lately.counts.sales)
  const tiles = quotes ? [tile('Quotes sent', month.quotes, lately.quotes), sales]
    : kind === 'setter' ? [tile(words.sets, month.counts.sets, lately.counts.sets), tile(words.sits, month.counts.sits, lately.counts.sits), sales]
    : [tile(words.sits, month.counts.sits, lately.counts.sits), sales]
  const target = goalLine(data, goal)
  const tested = sold ? soldTested(sold) : null
  const gain = step ? gainLine(step, words) : null
  return (
    <Card className="p-4 text-ink sm:p-6">
      <h2 className="m-0 text-ui-base font-semibold">{month.label}</h2>
      <p className="m-0 mt-1 text-ui-section font-semibold" data-testid="coach-month">
        {sold ? soldLine(sold, month) : `${kind === 'closer' ? `${plural(month.counts.sales, 'sale')} so far this month, ` : ''}${month.daysLeft === 0 ? 'on the last day' : `${kind === 'closer' ? 'with ' : ''}${plural(month.daysLeft, 'day')} left`}.`.replace(/^on the last/, 'The last')}
      </p>
      {tested ? <p className="m-0 mt-1 text-ui-base">{tested}</p> : null}
      {target ? <p className="m-0 mt-1 text-ui-base">{target}</p> : null}
      <StatTiles tiles={tiles} className="mt-3" />
      <div className="mt-4 rounded-ui border border-surface-line bg-inset p-3" data-testid="coach-step">
        <h3 className="m-0 text-ui-base font-semibold">{self ? 'Work on this' : 'Coach this'}{step ? `: ${stepTitle(step, words)}` : ''}</h3>
        {step ? <p className="m-0 mt-1 text-ui-base">{stepLine(step, words)}</p> : <p className="m-0 mt-1 text-ui-base">{noStepLine(data)}</p>}
        {gain ? <p className="m-0 mt-1 text-ui-base font-semibold">{gain}</p> : null}
      </div>
    </Card>
  )
}
