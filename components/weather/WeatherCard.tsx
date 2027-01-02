'use client'

/**
 * "Weather and work": a short strip, seven days side by side; what is wrong (one line, only when something is) sits in the title's row,
 * and in a narrow card (a phone, half the Dashboard) takes its place. The strip keeps one height from the first paint, so nothing under it moves. ONE card for Today
 * and the dashboard (the Week schedule draws the same facts in its own day headers). Reads the schedule through its own reader (lib/schedule-load.ts) in
 * look-only mode, so the viewer's permission and work categories apply and nothing is created. Never moves a job, never messages
 * anyone.
 */
import { Hammer, MapPin } from 'lucide-react'
import * as React from 'react'

import { Card } from '@/components/ui/card'
import { ForecastProblem, Sky, WARN_TONE, WarningLine, markFor } from '@/components/weather/WeatherBits'
import { useForecast, useWeatherCompany, type CompanyAnswer, type ForecastState } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
import { isWeekend } from '@/lib/dispatch-week'
import { loadSchedule } from '@/lib/schedule-load'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { FORECAST_DAYS, WEEKDAYS, dayHref, dayOutlook, topWarning, workByDay, type DayOutlook, type DayWork } from '@/lib/weather-work'

type Work = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; work: DayWork[]; trades: Array<{ slug: string; label: string }>; holidays: Record<string, string>; partial: boolean }

/** `visits`: the company has service plans, so a day can hold a line of jobs and a line of visits; a narrow strip keeps room for both. */
export default function WeatherCard({ className, visits = false }: { className?: string; visits?: boolean }) {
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
  const rows = facts && !problem ? outlooks(facts, forecast, work) : null
  const top = rows ? topWarning(rows) : null
  // The card's sky follows today: light blue, grayer blue when it rains, storms or snows. Only with a forecast on screen.
  const todaySky = rows?.[0]?.forecast?.icon
  const sky = problem ? undefined : todaySky === 'rain' || todaySky === 'storm' || todaySky === 'snow' ? 'wet' : 'clear'
  return (
    <section aria-label="Weather and work" className={cn('min-w-0 [container-type:inline-size]', className)} data-testid="weather-card">
      <Card data-sky-tint={sky} data-tint={sky ? 'none' : undefined} className={cn('px-4 sm:px-5', !problem && 'pb-2.5 pt-1.5')}>
        {problem ? (
          <ForecastProblem status={problem} canSetAddress={facts?.canSetAddress === true} />
        ) : (
          <>
            <div className="-mx-2 flex min-h-[38px] flex-wrap items-center justify-between gap-x-2 text-ui-sm leading-4 text-ink [@container(min-width:480px)]:flex-nowrap">
              <p className={cn('min-w-0 truncate pl-2 font-semibold', top && '[@container(max-width:479px)]:sr-only')}>Weather{near ? ` · ${near}` : ''}</p>
              {!facts ? <span className="pr-2">Loading…</span> : null}
              {work.state === 'failed' || (work.state === 'ready' && work.partial) ? <span role="status" className="px-2 font-semibold">{work.state === 'failed' ? 'Schedule couldn’t load' : 'Some visits couldn’t load'}</span> : null}
              <WarningLine top={top} />
            </div>
            <div className={cn('mt-1 min-h-[76px]', visits && '[@container(max-width:767px)]:min-h-[91px]')}>{rows ? <Week rows={rows} today={facts!.today} work={work} /> : null}</div>
          </>
        )}
      </Card>
    </section>
  )
}

function outlooks(facts: CompanyAnswer, forecast: ForecastState, work: Work): DayOutlook[] {
  const trades = work.state === 'ready' && work.trades.length ? work.trades : facts.trades
  const label = (slug: string) => trades.find((t) => t.slug === slug)?.label ?? 'Other'
  const days = forecast.state === 'ready' ? forecast.data.days : []
  return Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const day = addDaysYmd(facts.today, i)
    const o = dayOutlook(day, facts.today, days.find((d) => d.day === day) ?? null, work.state === 'ready' ? work.work : null, facts.limits, label)
    // Some visits missing: what is known still warns, nothing is called open or good and no count is claimed.
    return work.state === 'ready' && work.partial && o.status !== 'warn' ? { ...o, jobs: null, status: 'unknown' as const } : o
  })
}

function Week({ rows, today, work }: { rows: DayOutlook[]; today: string; work: Work }) {
  const holiday = (day: string) => work.state === 'ready' && !!work.holidays[day]
  return (
    /* 8px into the card’s padding, for the width. The first column is at least as wide as the word "Today": on the smallest phones the
       other six give up a pixel. */
    <ul className="-mx-2 grid grid-cols-[minmax(max-content,1fr)_repeat(6,minmax(0,1fr))] gap-px">
      {rows.map((r) => <DayColumn key={r.day} row={r} today={today} off={holiday(r.day) || isWeekend(r.day)} holiday={holiday(r.day)} />)}
    </ul>
  )
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** A day's work in the words of "Next: Monday, 2 jobs · 1 visit" (lib/today-crews.ts). */
const booked = (row: DayOutlook) => {
  const visits = row.visits ?? 0
  const jobs = (row.jobs ?? 0) - visits
  return [jobs ? count(jobs, 'job') : null, visits ? count(visits, 'visit') : null].filter((x): x is string => !!x)
}

/** "Thursday, high 57, low 46, 70% rain, 31 mph gusts, 2 jobs": everything the column stands for. What tints a day is named in the
 * warning's own words (a steady-wind limit says "18 mph wind"); rain and gusts that warn nothing are read from the forecast. */
function spoken(row: DayOutlook, today: string, off: boolean, holiday: boolean): string {
  const f = row.forecast
  const warned = (key: 'rain' | 'wind' | 'cold') => row.warnings.find((w) => w.key === key)?.short ?? (row.over?.word.toLowerCase() === key ? row.over.short : undefined)
  const empty = holiday ? 'holiday' : off ? 'weekend' : row.over ? row.over.word.toLowerCase() : 'open'
  return [
    row.day === today ? 'Today' : WEEKDAYS[weekdayOfYmd(row.day)],
    f && f.high !== null ? `high ${f.high}` : null,
    f && f.low !== null ? `low ${f.low}` : null,
    warned('rain') ?? (f && f.rain.v !== null ? `${f.rain.v}% rain` : null),
    warned('wind') ?? (f && f.gust.v !== null ? `gusts ${f.gust.v}` : null),
    row.warnings.some((w) => w.key === 'cold') ? 'cold' : null, // the high is already said
    row.jobs ? booked(row).join(', ') : row.jobs === 0 ? empty : null,
  ].filter(Boolean).join(', ')
}

function DayColumn({ row, today, off, holiday }: { row: DayOutlook; today: string; off: boolean; holiday: boolean }) {
  const warning = row.warnings[0]
  const mark = markFor(row)
  return (
    <li className="min-w-0">
      <a
        href={dayHref(row)}
        data-testid="weather-day"
        aria-label={spoken(row, today, off, holiday)}
        aria-current={row.day === today ? 'date' : undefined}
        className={cn('flex min-h-tap h-full flex-col items-center gap-[3px] rounded-[8px] border py-px text-ui-sm leading-[15px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', warning ? WARN_TONE(warning.strong) : 'border-transparent text-ink hover:bg-surface-subtle')}
      >
        <span className="font-bold">{row.day === today ? 'Today' : WEEKDAYS[weekdayOfYmd(row.day)].slice(0, 3)}</span>
        <span className="flex h-5 items-center"><Sky icon={mark} strokeWidth={2} /></span>
        <span className="h-[15px] font-semibold tabular-nums">{row.forecast && row.forecast.high !== null ? `${row.forecast.high}°` : ''}</span>
        <span className="flex min-h-[15px] w-0 min-w-full flex-wrap items-center justify-center gap-x-1.5 whitespace-nowrap">
          {row.jobs ? (
            <>
              {/* A column is about 40px wide on the smallest phones: an icon and the number there. */}
              <span className="flex flex-col items-center min-[400px]:hidden">
                {row.jobs - (row.visits ?? 0) > 0 ? <span className="inline-flex items-center gap-0.5"><Hammer aria-hidden="true" className="h-3 w-3" />{row.jobs - (row.visits ?? 0)}</span> : null}
                {row.visits ? <span className="inline-flex items-center gap-0.5"><MapPin aria-hidden="true" className="h-3 w-3" />{row.visits}</span> : null}
              </span>
              {booked(row).map((words) => <span key={words} className="max-[399px]:hidden">{words}</span>)}
            </>
          ) : row.jobs === 0 ? (off ? '–' : row.over?.word ?? 'Open') : ''}
        </span>
      </a>
    </li>
  )
}
