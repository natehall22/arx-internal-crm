'use client'

/**
 * "Weather and work": a short strip, seven days side by side, with one line above only when something is wrong. ONE card for Today
 * and the dashboard (the Week schedule draws the same facts in its own day headers). Reads the schedule through its own reader (lib/schedule-load.ts) in
 * look-only mode, so the viewer's permission and work categories apply and nothing is created. Never moves a job, never messages
 * anyone.
 */
import { Hammer } from 'lucide-react'
import * as React from 'react'

import { Card } from '@/components/ui/card'
import { ForecastProblem, Sky, WARN_TONE, WarningLine } from '@/components/weather/WeatherBits'
import { useForecast, useWeatherCompany, type CompanyAnswer, type ForecastState } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
import { isWeekend } from '@/lib/dispatch-week'
import { loadSchedule } from '@/lib/schedule-load'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { FORECAST_DAYS, WEEKDAYS, dayHref, dayOutlook, topWarning, workByDay, type DayOutlook, type DayWork } from '@/lib/weather-work'

type Work = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; work: DayWork[]; trades: Array<{ slug: string; label: string }>; holidays: Record<string, string>; partial: boolean }

export default function WeatherCard({ className }: { className?: string }) {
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
  // No forecast at all: one line that says why. Today and the schedule already list the work.
  const problem = forecast.state === 'error' || company.state === 'error' ? 'failed' : forecast.state === 'ready' && forecast.data.status !== 'ok' ? forecast.data.status : null
  return (
    <section aria-label="Weather and work" className={cn('min-w-0', className)} data-testid="weather-card">
      <Card className="px-2 pb-1 pt-1.5">
        {problem ? (
          <ForecastProblem status={problem} canSetAddress={facts?.canSetAddress === true} className="px-1" />
        ) : (
          <>
            <p className="flex flex-wrap items-baseline justify-between gap-x-2 px-1 text-ui-sm leading-tight text-ink">
              <span className="font-semibold">Weather{near ? ` · ${near}` : ''}</span>
              {!facts ? <span>Loading…</span> : null}
              {work.state === 'failed' || (work.state === 'ready' && work.partial) ? <span role="status" className="font-semibold">{work.state === 'failed' ? 'Schedule couldn’t load' : 'Some visits couldn’t load'}</span> : null}
            </p>
            {facts ? <Week facts={facts} forecast={forecast} work={work} /> : null}
          </>
        )}
      </Card>
    </section>
  )
}

function Week({ facts, forecast, work }: { facts: CompanyAnswer; forecast: ForecastState; work: Work }) {
  const trades = work.state === 'ready' && work.trades.length ? work.trades : facts.trades
  const label = (slug: string) => trades.find((t) => t.slug === slug)?.label ?? 'Other'
  const days = forecast.state === 'ready' ? forecast.data.days : []
  const rows = Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const day = addDaysYmd(facts.today, i)
    const o = dayOutlook(day, facts.today, days.find((d) => d.day === day) ?? null, work.state === 'ready' ? work.work : null, facts.limits, label)
    // Some visits missing: what is known still warns, nothing is called open or good and no count is claimed.
    return work.state === 'ready' && work.partial && o.status !== 'warn' ? { ...o, jobs: null, status: 'unknown' as const, cool: null } : o
  })
  const holiday = (day: string) => work.state === 'ready' && !!work.holidays[day]
  return (
    <>
      <div className="mt-0.5 empty:hidden">
        <WarningLine top={topWarning(rows)} />
      </div>
      <ul className="mt-0.5 grid grid-cols-7 gap-0.5">
        {rows.map((r) => <DayColumn key={r.day} row={r} today={facts.today} off={holiday(r.day) || isWeekend(r.day)} holiday={holiday(r.day)} />)}
      </ul>
    </>
  )
}

/** "Thursday, high 57, low 46, 70% rain, gusts 31, 2 jobs": everything the column stands for. */
function spoken(row: DayOutlook, today: string, off: boolean, holiday: boolean): string {
  const f = row.forecast
  return [
    row.day === today ? 'Today' : WEEKDAYS[weekdayOfYmd(row.day)],
    f && f.high !== null ? `high ${f.high}` : null,
    f && f.low !== null ? `low ${f.low}` : null,
    f && f.rain.v !== null ? `${f.rain.v}% rain` : null,
    f && f.gust.v !== null ? `gusts ${f.gust.v}` : null,
    ...row.warnings.map((w) => (w.key === 'cold' ? 'cold' : null)),
    row.cool ? 'cool' : null,
    row.jobs ? `${row.jobs} ${row.jobs === 1 ? 'job' : 'jobs'}` : row.jobs === 0 ? (holiday ? 'holiday' : off ? 'weekend' : 'open') : null,
  ].filter(Boolean).join(', ')
}

function DayColumn({ row, today, off, holiday }: { row: DayOutlook; today: string; off: boolean; holiday: boolean }) {
  const warning = row.warnings[0]
  return (
    <li className="min-w-0">
      <a
        href={dayHref(row)}
        data-testid="weather-day"
        aria-label={spoken(row, today, off, holiday)}
        aria-current={row.day === today ? 'date' : undefined}
        className={cn('flex min-h-tap h-full flex-col items-center rounded-[8px] border py-px text-ui-sm leading-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', warning ? WARN_TONE(warning.strong) : 'border-transparent text-ink hover:bg-surface-subtle')}
      >
        <span className={cn('font-bold', row.day === today && 'underline underline-offset-2')}>{WEEKDAYS[weekdayOfYmd(row.day)].slice(0, 3)}</span>
        <span className="flex h-4 items-center">{row.forecast?.icon ? <Sky icon={row.forecast.icon} className={cn('h-4 w-4', warning && 'text-inherit')} /> : null}</span>
        <span className="h-[1.25em] font-semibold tabular-nums">{row.forecast && row.forecast.high !== null ? `${row.forecast.high}°` : ''}</span>
        <span className="flex h-[1.25em] items-center whitespace-nowrap">
          {row.jobs ? (
            <>
              {/* A column is about 40px wide on the smallest phones: a tool and the number there. */}
              <span className="inline-flex items-center gap-0.5 min-[400px]:hidden"><Hammer aria-hidden="true" className="h-3 w-3" />{row.jobs}</span>
              <span className="max-[399px]:hidden">{row.jobs} {row.jobs === 1 ? 'job' : 'jobs'}</span>
            </>
          ) : row.jobs === 0 ? (off ? '–' : 'Open') : ''}
        </span>
      </a>
    </li>
  )
}
