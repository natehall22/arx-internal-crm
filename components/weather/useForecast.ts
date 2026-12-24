'use client'

import * as React from 'react'

import type { DayForecast, LimitTrade, WeatherLimits } from '@/lib/weather-work'

export type ForecastAnswer = { status: 'ok' | 'no_address' | 'failed'; today: string; visitsOn: boolean; days: DayForecast[]; limits: WeatherLimits; trades: LimitTrade[] }
/** `hidden` = this person may not see the schedule: draw nothing. `error` = the whole answer failed. */
export type ForecastState = { state: 'loading' } | { state: 'hidden' } | { state: 'error' } | { state: 'ready'; data: ForecastAnswer }

/** Loads after the page; never blocks it. */
export function useForecast(): ForecastState {
  const [state, setState] = React.useState<ForecastState>({ state: 'loading' })
  React.useEffect(() => {
    let live = true
    void (async () => {
      try {
        const res = await fetch('/api/weather', { cache: 'no-store', credentials: 'same-origin' })
        if (res.status === 401 || res.status === 403) return live && setState({ state: 'hidden' })
        const data = (await res.json()) as ForecastAnswer
        if (!res.ok || !Array.isArray(data?.days) || !data.limits) throw new Error('bad answer')
        if (live) setState({ state: 'ready', data })
      } catch {
        if (live) setState({ state: 'error' })
      }
    })()
    return () => {
      live = false
    }
  }, [])
  return state
}
