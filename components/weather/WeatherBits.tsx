import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, TriangleAlert, type LucideIcon } from 'lucide-react'

import type { ForecastState } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
import { statusClass } from '@/lib/color-code'
import { scheduleDayHref, topWarning, type DayForecast, type DayOutlook, type SkyIcon, type Warning } from '@/lib/weather-work'

const ICONS: Record<SkyIcon, [LucideIcon, string]> = {
  sun: [Sun, 'Sunny'], partly: [CloudSun, 'Partly cloudy'], cloud: [Cloud, 'Cloudy'], rain: [CloudRain, 'Rain'],
  storm: [CloudLightning, 'Storms'], // roofing-ok: the weather itself, every company
  snow: [CloudSnow, 'Snow or ice'], fog: [CloudFog, 'Fog'],
}

export function Sky({ icon, className }: { icon: SkyIcon | null | undefined; className?: string }) {
  if (!icon) return null
  const [Icon, label] = ICONS[icon]
  return <Icon role="img" aria-label={label} className={cn('h-5 w-5 shrink-0 text-ink', className)} strokeWidth={1.75} />
}

/** "54° / 38°"; a missing side is left blank. */
export function temps(f: Pick<DayForecast, 'high' | 'low'> | null | undefined): string {
  if (!f || (f.high === null && f.low === null)) return ''
  if (f.low === null) return `${f.high}°`
  return f.high === null ? `/ ${f.low}°` : `${f.high}° / ${f.low}°`
}

/** The status colors (lib/color-code.ts), so a warning reads the same as "Needs a crew" / "Overdue" on every look. */
export const WARN_TONE = (strong: boolean) => statusClass(strong ? 'attention' : 'waiting').pill

/** The one line on top. A plain link, so the highlight also works when already on the schedule. */
export function WarningLine({ top, className }: { top: { warning: Warning; more: number } | null; className?: string }) {
  if (!top) return null
  const { warning, more } = top
  const refs = warning.refs.map((r) => `${r}@${warning.day}`)
  return (
    <a href={scheduleDayHref(warning.day, { refs, short: warning.short })} data-testid="weather-warning" className={cn('flex min-h-tap items-center gap-2 rounded-ui border px-3 py-2 text-ui-base font-semibold', WARN_TONE(warning.strong).replace(' cc-warn', ''), className)}>
      <TriangleAlert aria-hidden="true" className="h-5 w-5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">
        {warning.line}
        {more > 0 ? <> <span className="whitespace-nowrap text-ui-sm">+{more} more</span></> : null}
      </span>
    </a>
  )
}

/** One day header's weather on the Week schedule: sky, high / low, one pill per warning (or the quiet "Cool" note). */
export function DayWeather({ outlook, className }: { outlook: DayOutlook | undefined; className?: string }) {
  if (!outlook?.forecast) return null
  const { forecast, warnings, cool } = outlook
  return (
    // Under 400px it always takes its own line under the date.
    <span data-testid="day-weather" className={cn('flex min-w-0 flex-wrap items-center justify-center gap-1 text-ui-sm font-semibold text-ink', className, 'max-[399px]:ml-0 max-[399px]:basis-full max-[399px]:justify-start')}>
      <Sky icon={forecast.icon} className="h-4 w-4" />
      <span className="whitespace-nowrap tabular-nums">{temps(forecast)}</span>
      {warnings.map((w) => <span key={w.key} className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border px-1 text-center', WARN_TONE(w.strong))}>{w.pill}</span>)}
      {cool ? <span className="whitespace-nowrap font-medium">{cool}</span> : null}
    </span>
  )
}

/** The address box itself, ringed (components/needs-you/FixSpotlight.tsx). */
export const ADDRESS_HREF = `/admin/settings?${new URLSearchParams({ fix: 'spot', at: 'company:missing_company_address', why: 'Add your address' }).toString()}`

/** Why there is no forecast, and what to do about it. */
export function ForecastProblem({ status, canSetAddress, className }: { status: 'failed' | 'no_address' | 'bad_address'; canSetAddress: boolean; className?: string }) {
  if (status === 'failed') return <p role="status" className={cn('py-2 text-ui-base font-semibold text-ink', className)}>Forecast couldn’t load</p>
  const words = status === 'no_address' ? 'Add your business address to see the weather' : 'Check your business address (street, city, state, ZIP) to see the weather'
  if (!canSetAddress) return <p role="status" className={cn('py-2 text-ui-base font-semibold text-ink', className)}>Ask an admin to {status === 'no_address' ? 'add' : 'check'} the business address</p>
  // A plain link: the ring reads the address when the page loads.
  return <a href={ADDRESS_HREF} className={cn('flex min-h-tap items-center text-ui-base font-semibold text-ink underline underline-offset-4', className)}>{words}</a>
}

/** Above the Week board: the soonest warning and where the forecast is for, or why there is none. */
export function WeekWeatherNote({ forecast, outlooks }: { forecast: ForecastState; outlooks: ReadonlyMap<string, DayOutlook> }) {
  if (forecast.state === 'loading' || forecast.state === 'hidden') return null
  if (forecast.state === 'error') return <ForecastProblem status="failed" canSetAddress={false} />
  const { status, canSetAddress, near } = forecast.data
  if (status !== 'ok') return <ForecastProblem status={status} canSetAddress={canSetAddress} />
  return (
    <div className="flex flex-col gap-1">
      <WarningLine top={topWarning(Array.from(outlooks.values()))} />
      {near ? <p className="text-ui-sm text-ink">Weather near {near}</p> : null}
    </div>
  )
}
