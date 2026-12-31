'use client'

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { coachCard, plansIn, type CoachingGoals } from '@/lib/coaching-goal'
import { finishRow, monthLine, paceHint, type CoachForecast, type CoachRow } from '@/lib/coaching-step'

/** An answer someone already opened, until it is too old to show again. */
export type KeptMonth = { data: CoachForecast; until: number }
const fresh = (kept: Map<string, KeptMonth>, id: string): CoachForecast | null => { const k = kept.get(id); return k && Date.now() < k.until ? k.data : null }

const isForecast = (d: unknown): d is CoachForecast => { const x = d as Partial<CoachForecast> | null; return !!x && !!x.month?.counts && !!x.lately?.counts && !!x.rates && !!x.outlook && !!x.next && !!x.words && Array.isArray(x.thin) && Array.isArray(x.compared) && !!x.teamRates }

/** One person at the top of their Team Coaching page: the one thing to work on first, then the month, the goal and the counts. `goals` = the goal form as it is typed; null while it loads. */
export function PersonMonth({ userId, self, goals, commissionRate, kept }: { userId: string; self: boolean; goals: CoachingGoals | null; commissionRate: number | null; /** Answers of people already opened, for as long as the server says they stay true: each one reads a year of the company's work. */ kept: Map<string, KeptMonth> }) {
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

  const { month, lately, words, kind, sold } = data
  const counted = plansIn(data, goals?.close_rate_override ?? null)
  const tile = (label: string, n: number, recent: number): StatTile => ({ label, value: n, hint: paceHint(recent, lately.days), keepHint: true })
  const sales = tile('Sales', month.counts.sales, lately.counts.sales)
  const tiles = kind === 'setter' ? [tile(`${words.visits} set`, month.counts.sets, lately.counts.sets), tile(words.sits, month.counts.sits, lately.counts.sits), sales]
    : counted === 'quotes' ? [tile('Quotes sent', month.quotes, lately.quotes), sales]
    : counted === 'sales' ? [...(lately.doors ? [tile('Doors', month.doors, lately.doors)] : []), sales] // roofing-ok: only where the company tracks doors
    : [tile(words.sits, month.counts.sits, lately.counts.sits), sales]
  const card = coachCard(data, goals, commissionRate, self)
  const finish = sold && finishRow(sold)
  const rows: [string, CoachRow][] = [...(finish ? [['Likely finish', finish] as [string, CoachRow]] : []), ...(card.goal ? [['Goal', card.goal] as [string, CoachRow]] : [])]
  return (
    <Card className="p-4 text-ink sm:p-6">
      <div className="rounded-ui border border-surface-line bg-inset p-3 sm:p-4" data-testid="coach-step">
        <h2 className="m-0 text-ui-base font-semibold">{card.task ? `${self ? 'Work on this' : 'Coach this'}: ` : ''}{card.title}</h2>
        <p className="m-0 mt-1 text-ui-section font-semibold" data-testid="coach-say">{card.say}</p>
        {card.work.length ? (
          <details className="mt-1">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-ui-base underline">How this is worked out</summary>
            {card.work.map((line) => <p key={line} className="m-0 mt-1 text-ui-base">{line}</p>)}
          </details>
        ) : null}
      </div>
      {card.ask || card.how || card.watch || card.good || card.save ? (
        <div className="mt-3 text-ui-base" data-testid="coach-more">
          {[card.ask, card.how, card.watch, card.good, card.save].map((line) => (line ? <p key={line} className="m-0 mt-1 first:mt-0">{line}</p> : null))}
        </div>
      ) : null}
      <h3 className="m-0 mt-4 text-ui-base font-semibold">{month.label}</h3>
      <p className="m-0 mt-1 text-ui-base" data-testid="coach-month">{monthLine(data)}</p>
      {rows.length ? (
        <dl className="m-0 mt-2">
          {rows.map(([label, row]) => (
            <div key={label} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 border-b border-surface-line py-2">
              <dt className="text-ui-base">{label}</dt>
              <dd className="m-0 text-right text-ui-base font-semibold tabular-nums">{row.value}</dd>
              {row.note ? <dd className="col-span-2 m-0 text-ui-sm">{row.note}</dd> : null}
            </div>
          ))}
        </dl>
      ) : null}
      <StatTiles tiles={tiles} className="mt-3" />
    </Card>
  )
}
