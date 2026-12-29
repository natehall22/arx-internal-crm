'use client'

import * as React from 'react'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui'
import type { JobLaborView } from '@/lib/job-labor-db'

const h = (n: number | null | undefined) => (n == null ? '—' : `${n} h`)
const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/**
 * The job page's Labor block (time clock on): who was on the job and for how long, from the crews' Start job / Stop job taps.
 * The server decides what each person may see: dollars only come back for reports:financials.
 */
export default function JobLaborCard({ jobId, onSummary }: { jobId: string; onSummary?: (text: string) => void }) {
  const [data, setData] = React.useState<JobLaborView | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => {
    let live = true
    void (async () => {
      const res = await fetch(`/api/ops/jobs/${jobId}/labor`, { cache: 'no-store' })
      const d = await res.json().catch(() => ({}))
      if (!live) return
      if (res.status === 403 || res.status === 404) return setData(null)
      if (!res.ok) return setError((d as { error?: string }).error ?? 'Couldn’t load labor hours.')
      setData(d as JobLaborView)
    })()
    return () => {
      live = false
    }
  }, [jobId])
  const told = error ? 'Couldn’t load' : data?.ready ? (data.people.length === 0 ? 'No job time yet' : `${h(data.crewHours)} crew hours`) : null
  React.useEffect(() => {
    if (told) onSummary?.(told)
  }, [told, onSummary])

  if (error) return <Card data-testid="job-labor-card"><CardContent className="pt-4 text-ink">{error}</CardContent></Card>
  if (!data || !data.ready) return null
  const est = data.estimate
  return (
    <Card data-testid="job-labor-card">
      <CardHeader>
        <div>
          <CardTitle>Labor</CardTitle>
          <CardDescription>From the crew’s Start job / Stop job taps{data.crew ? ` · ${data.crew}` : ''}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-ink">
        {data.people.length === 0 ? (
          <p>No job time yet.</p>
        ) : (
          <>
            <p className="text-ui-lg font-semibold">
              {h(data.crewHours)} crew hours · {data.crewSize} {data.crewSize === 1 ? 'person' : 'people'} · {h(data.onSiteHours)} on site
              {data.days > 1 ? ` · ${data.days} days` : ''}
            </p>
            <ul className="divide-y divide-surface-line">
              {data.people.map((p, i) => (
                <li key={`${i}-${p.name}`} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0 break-words">{p.name}{p.onClockNow ? ' · on the clock now' : ''}</span>
                  <span className="shrink-0 font-semibold">{h(p.hours)}</span>
                </li>
              ))}
            </ul>
            {data.workTypes.length > 1 ? (
              <p>By work type: {data.workTypes.map((w) => `${w.label} ${h(w.hours)}`).join(' · ')}</p>
            ) : null}
            {data.openClocks > 0 ? <p>{data.openClocks} clock{data.openClocks === 1 ? '' : 's'} still running — not counted until stopped.</p> : null}
          </>
        )}
        <p>
          Estimated: {est.hours == null ? (est.linesWithoutHours > 0 ? `not set (${est.linesWithoutHours} sold item${est.linesWithoutHours === 1 ? '' : 's'} have no crew hours in the price book)` : 'not set') : `${h(est.hours)}${est.source === 'price_book' ? ' (from the price book)' : ''}`}
          {data.overHours != null ? ` · ${data.overHours > 0 ? `${data.overHours} h over` : data.overHours < 0 ? `${Math.abs(data.overHours)} h under` : 'right on'}` : ''}
        </p>
        {data.pallets ? (
          <p>
            Pallets: sold {data.pallets.sold} · used {data.pallets.used ?? 'not entered'}
            {data.hoursPerPallet != null ? ` · ${data.hoursPerPallet} crew hours per pallet` : ''}
          </p>
        ) : null}
        {data.flags && data.flags.length > 0 ? (
          <ul className="space-y-1" data-testid="job-labor-flags" aria-label="Checks">
            {data.flags.map((f, i) => (
              <li key={i} className="rounded-ui border border-amber-300 bg-amber-50 px-3 py-2 font-semibold text-ink">
                {f}
              </li>
            ))}
          </ul>
        ) : null}
        {data.money ? (
          <p>
            Crew labor cost {usd(data.money.laborCost)}
            {data.money.unpricedNote ? ' (some hours have no pay rate set)' : ''}
            {data.money.profitPerCrewHour != null ? ` · ${usd(data.money.profitPerCrewHour)} profit per crew hour (before commission)` : ''}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}
