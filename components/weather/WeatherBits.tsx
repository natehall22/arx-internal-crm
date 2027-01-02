import { ChevronRight, Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, TriangleAlert, Wind, type LucideIcon } from 'lucide-react'

import type { ForecastState } from '@/components/weather/useForecast'
import { cn } from '@/lib/cn'
import { statusClass } from '@/lib/color-code'
import { dayHref, topWarning, type DayForecast, type DayOutlook, type SkyIcon } from '@/lib/weather-work'

/** What the icon slot can show: the sky, or wind on a day the company's wind limit is the news. */
export type WeatherMark = SkyIcon | 'wind'

const ICONS: Record<WeatherMark, [LucideIcon, string]> = {
  sun: [Sun, 'Sunny'], partly: [CloudSun, 'Partly cloudy'], cloud: [Cloud, 'Cloudy'], rain: [CloudRain, 'Rain'],
  storm: [CloudLightning, 'Storms'], // roofing-ok: the weather itself, every company
  snow: [CloudSnow, 'Snow or ice'], fog: [CloudFog, 'Fog'], wind: [Wind, 'Windy'],
}

/** A dry day over the wind limit (booked or not) shows wind; rain, storms and snow keep their own icon. */
export function markFor(outlook: Pick<DayOutlook, 'forecast' | 'warnings' | 'over'>): WeatherMark | null {
  const icon = outlook.forecast?.icon ?? null
  const windy = outlook.warnings.some((w) => w.key === 'wind') || outlook.over?.word === 'Wind'
  return windy && icon !== 'rain' && icon !== 'storm' && icon !== 'snow' ? 'wind' : icon
}

/** `data-sky` picks the icon's color: the ONE weather color table is in app/globals.css ("Weather colors"). */
export function Sky({ icon, className, strokeWidth = 1.75 }: { icon: WeatherMark | null | undefined; className?: string; strokeWidth?: number }) {
  if (!icon) return null
  const [Icon, label] = ICONS[icon]
  return <Icon role="img" aria-label={label} data-sky={icon} className={cn('h-5 w-5 shrink-0 text-ink', className)} strokeWidth={strokeWidth} />
}

/** "54° / 38°"; a missing side is left blank. */
export function temps(f: Pick<DayForecast, 'high' | 'low'> | null | undefined): string {
  if (!f || (f.high === null && f.low === null)) return ''
  if (f.low === null) return `${f.high}°`
  return f.high === null ? `/ ${f.low}°` : `${f.high}° / ${f.low}°`
}

/** The status colors (lib/color-code.ts) as a tint with dark text. No pill mark here: a day column and a header have no room for it,
 * and the words or the spoken name always say what is wrong. */
export const WARN_TONE = (strong: boolean) => statusClass(strong ? 'attention' : 'waiting').pill.replace(' cc-warn', '')

/** The one line in the card's title row: only when something is wrong, the whole line a tap (a plain link, so the ring also works).
 * The tap is 44px; the tinted box drawn inside it is 36px, so the card stays short. */
export function WarningLine({ top }: { top: ReturnType<typeof topWarning> }) {
  if (!top) return null
  const { warning, more, outlook } = top
  return (
    <a href={dayHref(outlook)} data-testid="weather-warning" className="group -my-1 flex min-h-tap min-w-0 items-center focus-visible:outline-none [@container(max-width:479px)]:flex-1">
      <span className={cn('flex min-h-[36px] w-full items-center gap-1 rounded-[8px] border px-1.5 text-ui-sm font-semibold leading-tight group-focus-visible:ring-2 group-focus-visible:ring-accent', WARN_TONE(warning.strong))}>
        <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 break-words">{warning.line}</span>
        {more > 0 ? <span className="whitespace-nowrap">+{more}<span className="sr-only"> more</span></span> : null}
        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
      </span>
    </a>
  )
}

/** One day header's weather on the Week schedule: sky, high / low and one pill for the worst problem. With a problem the whole of it
 * is one tap that rings the day's jobs, so the pill sits right under the temperatures. `stack` (a narrow weekend column) writes the
 * high over the low, so two columns side by side never read as one run of numbers. */
export function DayWeather({ outlook, className, stack = false }: { outlook: DayOutlook | undefined; className?: string; stack?: boolean }) {
  if (!outlook?.forecast) return null
  const { forecast } = outlook
  const mark = markFor(outlook)
  const worst = outlook.warnings[0]
  // Under 400px it always takes its own line under the date.
  const box = cn('flex min-w-0 max-w-full flex-wrap items-center justify-center gap-x-1 gap-y-0.5 text-ui-sm font-semibold text-ink', className, 'max-[399px]:ml-0 max-[399px]:basis-full max-[399px]:justify-start')
  const facts = (
    <>
      <Sky icon={mark} className="h-4 w-4" />
      {stack ? (
        <span className="flex basis-full flex-col items-center leading-tight tabular-nums">
          {forecast.high === null ? null : <span>{forecast.high}°</span>}
          {forecast.low === null ? null : <span className="font-normal">{forecast.low}°</span>}
        </span>
      ) : (
        <span className="whitespace-nowrap tabular-nums">{temps(forecast)}</span>
      )}
    </>
  )
  if (!worst) return <span data-testid="day-weather" className={box}>{facts}</span>
  return (
    <a data-testid="day-weather" href={dayHref(outlook)} aria-label={`${[temps(forecast), worst.short].filter(Boolean).join(', ')}, show the jobs`} className={cn(box, 'min-h-tap content-center rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent max-lg:-my-3')}>
      {facts}
      <span className={cn('rounded-[8px] border px-1 text-center', WARN_TONE(worst.strong))}>{worst.pill}</span>
    </a>
  )
}

/** The address box itself, ringed (components/needs-you/FixSpotlight.tsx). */
export const ADDRESS_HREF = `/admin/settings?${new URLSearchParams({ fix: 'spot', at: 'company:missing_company_address', why: 'Add your address' }).toString()}`

/** Why there is no forecast, in one line. */
export function ForecastProblem({ status, canSetAddress, className }: { status: 'failed' | 'no_address' | 'bad_address'; canSetAddress: boolean; className?: string }) {
  const line = cn('flex min-h-tap items-center text-ui-sm font-semibold leading-tight text-ink', className)
  if (status === 'failed') return <p role="status" className={line}>Forecast couldn’t load</p>
  const verb = status === 'no_address' ? 'add' : 'check'
  if (!canSetAddress) return <p role="status" className={line}>Ask an admin to {verb} the business address</p>
  // A plain link: the ring reads the address when the page loads.
  return <a href={ADDRESS_HREF} className={cn(line, 'underline underline-offset-4')}>{status === 'no_address' ? 'Add' : 'Check'} your business address for weather</a>
}

/** Above the Week board: only why there is no forecast. With one, the day headers carry it. */
export function WeekWeatherNote({ forecast }: { forecast: ForecastState }) {
  if (forecast.state === 'loading' || forecast.state === 'hidden') return null
  if (forecast.state === 'error') return <ForecastProblem status="failed" canSetAddress={false} />
  const { status, canSetAddress } = forecast.data
  return status === 'ok' ? null : <ForecastProblem status={status} canSetAddress={canSetAddress} />
}
