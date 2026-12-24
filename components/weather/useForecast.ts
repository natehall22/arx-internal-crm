'use client'

import * as React from 'react'

import type { DayForecast, LimitTrade, WeatherLimits } from '@/lib/weather-work'

export type CompanyAnswer = { today: string; visitsOn: boolean; limits: WeatherLimits; trades: LimitTrade[]; canSetAddress: boolean }
export type ForecastAnswer = CompanyAnswer & { status: 'ok' | 'no_address' | 'bad_address' | 'failed'; days: DayForecast[]; /** The town the forecast is for. */ near?: string | null }
/** `hidden` = this person may not see the schedule: draw nothing. `error` = the whole answer failed. */
export type Loaded<T> = { state: 'loading' } | { state: 'hidden' } | { state: 'error' } | { state: 'ready'; data: T }
export type ForecastState = Loaded<ForecastAnswer>

/** Loads after the page; never blocks it. */
function useAnswer<T>(url: string, ok: (data: T) => boolean): Loaded<T> {
  const [state, setState] = React.useState<Loaded<T>>({ state: 'loading' })
  const check = React.useRef(ok)
  React.useEffect(() => {
    let live = true
    void (async () => {
      try {
        const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
        if (res.status === 401 || res.status === 403) return live && setState({ state: 'hidden' })
        const data = (await res.json()) as T
        if (!res.ok || !check.current(data)) throw new Error('bad answer')
        if (live) setState({ state: 'ready', data })
      } catch {
        if (live) setState({ state: 'error' })
      }
    })()
    return () => {
      live = false
    }
  }, [url])
  return state
}

export const useForecast = (): ForecastState => useAnswer<ForecastAnswer>('/api/weather', (d) => Array.isArray(d?.days) && !!d.limits)
/** The company facts alone (no outside call): the card reads its jobs from these without waiting for the forecast. */
export const useWeatherCompany = (): Loaded<CompanyAnswer> => useAnswer<CompanyAnswer>('/api/weather?company=1', (d) => !!d?.today && !!d.limits)
