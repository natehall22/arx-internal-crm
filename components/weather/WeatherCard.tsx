'use client'

/**
 * "Weather and work": seven days, the forecast beside that day's booked work. ONE card for Today and the dashboard (the Week
 * schedule draws the same parts in its own day headers). Reads the schedule through its own reader (lib/schedule-load.ts), so the
 * viewer's permission and work categories apply. Never moves a job, never messages anyone.
 */
import Link from 'next/link'
import * as React from 'react'

import { Card } from '@/components/ui/card'
import { Sky, WARN_TONE, WarningLine, temps } from '@/components/weather/WeatherBits'
import { useForecast, type ForecastAnswer } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
import { loadSchedule } from '@/lib/schedule-load'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { FORECAST_DAYS, WEEKDAYS, dayOutlook, scheduleDayHref, topWarning, workByDay, type DayOutlook, type DayWork } from '@/lib/weather-work'

type Work = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; work: DayWork[]; trades: Array<{ slug: string; label: string }>; partial: boolean }

export default function WeatherCard({ className }: { className?: string }) {
  const forecast = useForecast()
  const data = forecast.state === 'ready' ? forecast.data : null
  const [work, setWork] = React.useState<Work>({ state: 'loading' })
  const today = data?.today
  const visitsOn = data?.visitsOn
  React.useEffect(() => {
    if (!today) return
    let live = true
    const days = Array.from({ length: FORECAST_DAYS }, (_, i) => addDaysYmd(today, i))
    loadSchedule(today, days[days.length - 1], visitsOn === true).then(
      (s) => live && setWork({ state: 'ready', work: workByDay(days, s.scheduled, s.visits), trades: s.trades, partial: s.visitsFailed || s.moreVisits }),
      () => live && setWork({ state: 'failed' }),
    )
    return () => {
      live = false
    }
  }, [today, visitsOn])
  if (forecast.state === 'hidden') return null
  return (
    <section aria-label="Weather and work" className={cn('min-w-0', className)} data-testid="weather-card">
      <Card className="p-3 sm:p-4">
        <h2 className="px-1 pb-2 text-ui-lg font-semibold text-ink">Weather and work</h2>
        {forecast.state === 'loading' ? <p className="px-1 py-2 text-ui-base text-ink">Loading…</p> : null}
        {forecast.state === 'error' ? <p role="status" className="px-1 py-2 text-ui-base font-semibold text-ink">Forecast couldn’t load</p> : null}
        {data ? <Week data={data} work={work} /> : null}
      </Card>
    </section>
  )
}

function Week({ data, work }: { data: ForecastAnswer; work: Work }) {
  const trades = work.state === 'ready' && work.trades.length ? work.trades : data.trades
  const label = (slug: string) => trades.find((t) => t.slug === slug)?.label ?? 'Other'
  const rows = Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const day = addDaysYmd(data.today, i)
    const o = dayOutlook(day, data.today, data.days.find((d) => d.day === day) ?? null, work.state === 'ready' ? work.work : null, data.limits, label)
    // Some visits missing: what is known still warns, nothing is called open or good and no count is claimed.
    return work.state === 'ready' && work.partial && o.status !== 'warn' ? { ...o, jobs: null, status: 'unknown' as const } : o
  })
  return (
    <>
      {data.status === 'failed' ? <p role="status" className="px-1 pb-2 text-ui-base font-semibold text-ink">Forecast couldn’t load</p> : null}
      {data.status === 'no_address' ? (
        <Link href="/admin/settings" className="mb-2 flex min-h-tap items-center px-1 text-ui-base font-semibold text-ink underline underline-offset-4">Add your business address in Settings</Link>
      ) : null}
      {work.state === 'failed' || (work.state === 'ready' && work.partial) ? <p role="status" className="px-1 pb-2 text-ui-sm font-semibold text-ink">{work.state === 'failed' ? 'Schedule couldn’t load' : 'Some visits couldn’t load'}</p> : null}
      <WarningLine top={topWarning(rows)} className="mb-2" />
      <ul>
        {rows.map((r) => <DayRow key={r.day} row={r} today={data.today} />)}
      </ul>
    </>
  )
}

function DayRow({ row, today }: { row: DayOutlook; today: string }) {
  const warning = row.warnings[0]
  const refs = Array.from(new Set(row.warnings.flatMap((w) => w.refs))).map((r) => `${r}@${row.day}`)
  const strong = row.warnings.some((w) => w.strong)
  return (
    <li className="border-t border-surface-line">
      <a href={scheduleDayHref(row.day, warning ? { refs, short: warning.short } : null)} data-testid="weather-day" className="grid min-h-tap grid-cols-[3.5rem_1.25rem_4.5rem_minmax(0,1fr)] items-center gap-x-1.5 sm:gap-x-2 px-1 py-1.5 hover:bg-surface-subtle">
        <span className="whitespace-nowrap text-ui-sm font-bold text-ink">{row.day === today ? 'Today' : `${WEEKDAYS[weekdayOfYmd(row.day)].slice(0, 3)} ${Number(row.day.slice(8))}`}</span>
        <Sky icon={row.forecast?.icon} />
        <span className={cn('whitespace-nowrap text-ui-sm font-semibold tabular-nums text-ink', !row.forecast?.icon && 'col-start-3')}>{temps(row.forecast)}</span>
        <span className="col-start-4 flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-right text-ui-sm text-ink">
          {row.jobs ? <span className="whitespace-nowrap">{row.jobs} {row.jobs === 1 ? 'job' : 'jobs'}</span> : null}
          {warning ? <span className={cn('rounded-[8px] px-1.5 py-0.5 font-semibold sm:px-2', WARN_TONE(strong))}>{row.warnings.map((w) => w.short).join(', ')}</span> : null}
          {row.status === 'good' ? <span className="font-semibold">Good</span> : null}
          {row.status === 'open' ? <span className="font-semibold">Open day</span> : null}
        </span>
      </a>
    </li>
  )
}
