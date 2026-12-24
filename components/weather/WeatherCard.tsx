'use client'

/**
 * "Weather and work": seven days, the forecast beside that day's booked work. ONE card for Today and the dashboard (the Week
 * schedule draws the same parts in its own day headers). Reads the schedule through its own reader (lib/schedule-load.ts) in
 * look-only mode, so the viewer's permission and work categories apply and nothing is created. Never moves a job, never messages
 * anyone.
 */
import * as React from 'react'

import { Card } from '@/components/ui/card'
import { ForecastProblem, Sky, WARN_TONE, WarningLine, temps } from '@/components/weather/WeatherBits'
import { useForecast, useWeatherCompany, type CompanyAnswer, type ForecastState } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
import { isWeekend } from '@/lib/dispatch-week'
import { loadSchedule } from '@/lib/schedule-load'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { FORECAST_DAYS, WEEKDAYS, dayOutlook, scheduleDayHref, topWarning, workByDay, type DayOutlook, type DayWork } from '@/lib/weather-work'

type Work = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; work: DayWork[]; trades: Array<{ slug: string; label: string }>; holidays: Record<string, string>; partial: boolean }

/** `wide`: the dashboard's two-column card, where jobs sit beside the temperature instead of at the far edge. */
export default function WeatherCard({ className, wide }: { className?: string; wide?: boolean }) {
  const company = useWeatherCompany()
  const forecast = useForecast()
  const [work, setWork] = React.useState<Work>({ state: 'loading' })
  const facts = company.state === 'ready' ? company.data : null
  const today = facts?.today
  const visitsOn = facts?.visitsOn
  React.useEffect(() => {
    if (!today) return
    let live = true
    const days = Array.from({ length: FORECAST_DAYS }, (_, i) => addDaysYmd(today, i))
    loadSchedule(today, days[days.length - 1], visitsOn === true, { readOnly: true }).then(
      (s) => live && setWork({ state: 'ready', work: workByDay(days, s.scheduled, s.visits), trades: s.trades, holidays: s.holidays ?? {}, partial: s.visitsFailed || s.moreVisits }),
      () => live && setWork({ state: 'failed' }),
    )
    return () => {
      live = false
    }
  }, [today, visitsOn])
  if (company.state === 'hidden' || forecast.state === 'hidden') return null
  const near = forecast.state === 'ready' && forecast.data.status === 'ok' ? forecast.data.near : null
  // No forecast at all: say why and stop. Today and the schedule already list the work.
  const problem = forecast.state === 'error' || company.state === 'error' ? 'failed' : forecast.state === 'ready' && forecast.data.status !== 'ok' ? forecast.data.status : null
  return (
    <section aria-label="Weather and work" className={cn('min-w-0', className)} data-testid="weather-card">
      <Card className="p-3 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-1 pb-2">
          <h2 className="text-ui-lg font-semibold text-ink">Weather and work</h2>
          {near ? <span className="text-ui-sm text-ink">Near {near}</span> : null}
        </div>
        {problem ? (
          <ForecastProblem status={problem} canSetAddress={facts?.canSetAddress === true} className="px-1" />
        ) : facts ? (
          <Week facts={facts} forecast={forecast} work={work} wide={wide} />
        ) : (
          <p className="px-1 py-2 text-ui-base text-ink">Loading…</p>
        )}
      </Card>
    </section>
  )
}

function Week({ facts, forecast, work, wide }: { facts: CompanyAnswer; forecast: ForecastState; work: Work; wide?: boolean }) {
  const trades = work.state === 'ready' && work.trades.length ? work.trades : facts.trades
  const label = (slug: string) => trades.find((t) => t.slug === slug)?.label ?? 'Other'
  const days = forecast.state === 'ready' ? forecast.data.days : []
  const rows = Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const day = addDaysYmd(facts.today, i)
    const o = dayOutlook(day, facts.today, days.find((d) => d.day === day) ?? null, work.state === 'ready' ? work.work : null, facts.limits, label)
    // Some visits missing: what is known still warns, nothing is called open or good and no count is claimed.
    return work.state === 'ready' && work.partial && o.status !== 'warn' ? { ...o, jobs: null, status: 'unknown' as const, cool: null } : o
  })
  const offWord = (day: string) => (work.state === 'ready' && work.holidays[day] ? 'Holiday' : isWeekend(day) ? 'Weekend' : null)
  return (
    <>
      {work.state === 'failed' || (work.state === 'ready' && work.partial) ? <p role="status" className="px-1 pb-2 text-ui-sm font-semibold text-ink">{work.state === 'failed' ? 'Schedule couldn’t load' : 'Some visits couldn’t load'}</p> : null}
      <WarningLine top={topWarning(rows)} className="mb-2" />
      <ul>
        {rows.map((r) => <DayRow key={r.day} row={r} today={facts.today} offWord={offWord(r.day)} wide={wide} />)}
      </ul>
    </>
  )
}

function DayRow({ row, today, offWord, wide }: { row: DayOutlook; today: string; offWord: string | null; wide?: boolean }) {
  const warning = row.warnings[0]
  const refs = Array.from(new Set(row.warnings.flatMap((w) => w.refs))).map((r) => `${r}@${row.day}`)
  return (
    <li className="border-t border-surface-line">
      <a
        href={scheduleDayHref(row.day, warning ? { refs, short: warning.short } : null)}
        data-testid="weather-day"
        className={cn('grid min-h-tap grid-cols-[3.25rem_1.25rem_4rem_minmax(0,1fr)] items-center gap-x-1.5 px-1 py-1.5 hover:bg-surface-subtle sm:grid-cols-[3.5rem_1.25rem_4.5rem_minmax(0,1fr)] sm:gap-x-2', wide && 'md:grid-cols-[3.5rem_1.25rem_4.5rem_minmax(0,1fr)]')}
      >
        <span className="whitespace-nowrap text-ui-sm font-bold text-ink">{row.day === today ? 'Today' : `${WEEKDAYS[weekdayOfYmd(row.day)].slice(0, 3)} ${Number(row.day.slice(8))}`}</span>
        <Sky icon={row.forecast?.icon} />
        <span className={cn('whitespace-nowrap text-ui-sm font-semibold tabular-nums text-ink', !row.forecast?.icon && 'col-start-3')}>{temps(row.forecast)}</span>
        <span className={cn('col-start-4 flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-right text-ui-sm text-ink', wide && 'md:justify-start md:pl-4 md:text-left')}>
          {row.jobs ? <span className="whitespace-nowrap">{row.jobs} {row.jobs === 1 ? 'job' : 'jobs'}</span> : null}
          {row.warnings.map((w) => <span key={w.key} className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border px-1 py-0.5 font-semibold sm:px-2', WARN_TONE(w.strong))}>{w.pill}</span>)}
          {row.cool ? <span className="whitespace-nowrap">{row.cool}</span> : row.status === 'good' ? <span className="font-semibold">Good</span> : null}
          {row.status === 'open' ? <span className="font-semibold">{offWord ?? 'Open day'}</span> : null}
        </span>
      </a>
    </li>
  )
}
