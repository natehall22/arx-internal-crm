import Link from 'next/link'
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, TriangleAlert, type LucideIcon } from 'lucide-react'

import type { ForecastState } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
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

export const WARN_TONE = (strong: boolean) => (strong ? 'bg-red-100 text-red-900' : 'bg-amber-100 text-amber-900')

/** The one line on top. A plain link, so the highlight also works when already on the schedule. */
export function WarningLine({ top, className }: { top: { warning: Warning; more: number } | null; className?: string }) {
  if (!top) return null
  const { warning, more } = top
  const refs = warning.refs.map((r) => `${r}@${warning.day}`)
  return (
    <a href={scheduleDayHref(warning.day, { refs, short: warning.short })} data-testid="weather-warning" className={cn('flex min-h-tap items-center gap-2 rounded-ui px-3 py-2 text-ui-base font-semibold', WARN_TONE(warning.strong), className)}>
      <TriangleAlert aria-hidden="true" className="h-5 w-5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">
        {warning.line}
        {more > 0 ? <> <span className="whitespace-nowrap text-ui-sm">+{more} more</span></> : null}
      </span>
    </a>
  )
}

/** One day header's weather on the Week schedule: sky, high / low, and the warning when its work is affected. */
export function DayWeather({ outlook, className }: { outlook: DayOutlook | undefined; className?: string }) {
  if (!outlook?.forecast) return null
  const { forecast, warnings } = outlook
  return (
    <span data-testid="day-weather" className={cn('flex min-w-0 flex-wrap items-center justify-center gap-1 text-ui-sm font-semibold text-ink', className)}>
      <Sky icon={forecast.icon} className="h-4 w-4" />
      <span className="whitespace-nowrap tabular-nums">{temps(forecast)}</span>
      {warnings.length ? <span className={cn('rounded-[8px] px-1.5 text-center', WARN_TONE(warnings.some((w) => w.strong)))}>{warnings.map((w) => w.short).join(', ')}</span> : null}
    </span>
  )
}

/** Above the Week board: the soonest warning, or why there is no forecast. */
export function WeekWeatherNote({ forecast, outlooks }: { forecast: ForecastState; outlooks: ReadonlyMap<string, DayOutlook> }) {
  if (forecast.state === 'loading' || forecast.state === 'hidden') return null
  const status = forecast.state === 'ready' ? forecast.data.status : 'failed'
  if (status === 'failed') return <p role="status" className="text-ui-sm font-semibold text-ink">Forecast couldn’t load</p>
  if (status === 'no_address') return <Link href="/admin/settings" className="flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">Add your business address in Settings</Link>
  return <WarningLine top={topWarning(Array.from(outlooks.values()))} />
}
