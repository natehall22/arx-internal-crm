/**
 * Weather and work, server side: where the company is (its saved business address through the existing geocoder) and the National
 * Weather Service gridpoint forecast for that spot. Every failure is an answer ("failed" / "no_address"), never a throw and never
 * an empty forecast that would read as clear weather.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { geocodeAddressToLatLng } from '@/lib/lead-map-pin'
import { getOrgBrandResult } from '@/lib/org-brand'
import { mergeOrgSettings } from '@/lib/org-settings'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'
import { NWS_TIMEOUT_MS, NWS_USER_AGENT } from '@/lib/weather-nws'
import type { GridProperties } from '@/lib/weather-work'

const TTL_MS = 60 * 60 * 1000
/** Public data keyed by place and grid cell (never by company), so companies next door share a cell and nothing else. */
const cells = new Map<string, { at: number; value: Promise<string | null> }>()
const grids = new Map<string, { at: number; value: Promise<GridProperties | null> }>()
/** An address the geocoder could not place is not asked again (a paid call) for an hour. */
const unplaced = new Map<string, number>()

export function clearForecastCache(): void {
  cells.clear()
  grids.clear()
  unplaced.clear()
}

async function nws(url: string): Promise<{ properties?: Record<string, unknown> } | null> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/geo+json', 'User-Agent': NWS_USER_AGENT }, cache: 'no-store', signal: AbortSignal.timeout(NWS_TIMEOUT_MS) })
    return res.ok ? ((await res.json()) as { properties?: Record<string, unknown> }) : null
  } catch (e) {
    console.error('[weather] forecast read failed', e)
    return null
  }
}

/** One read per key per hour; a failed one is forgotten at once. */
function cached<T>(map: Map<string, { at: number; value: Promise<T | null> }>, key: string, read: () => Promise<T | null>): Promise<T | null> {
  const hit = map.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const value = read().then((v) => {
    if (v === null) map.delete(key)
    return v
  })
  map.set(key, { at: Date.now(), value })
  return value
}

export async function fetchGridForecast(lat: number, lng: number): Promise<GridProperties | null> {
  // NWS answers at most 4 decimals.
  const point = `${lat.toFixed(4)},${lng.toFixed(4)}`
  const url = await cached(cells, point, async () => {
    const u = (await nws(`https://api.weather.gov/points/${point}`))?.properties?.forecastGridData
    return typeof u === 'string' && u.startsWith('https://api.weather.gov/') ? u : null
  })
  if (!url) return null
  return cached(grids, url, async () => {
    const p = (await nws(url))?.properties as GridProperties | undefined
    return p?.temperature?.values?.length ? p : null
  })
}

export type CompanySpot = { status: 'ok'; lat: number; lng: number } | { status: 'no_address' } | { status: 'failed' }

/**
 * The company's forecast spot. The geocode is saved beside the address it came from (`orgs.settings.scheduling.weatherSpot`), so
 * a changed address looks up again and nothing else does. `scheduling` = the company's stored scheduling settings.
 */
export async function companySpot(admin: SupabaseClient, orgId: string, scheduling: unknown): Promise<CompanySpot> {
  const brand = await getOrgBrandResult(admin, orgId)
  // The defaults are not this company's address.
  if (!brand.ok) return { status: 'failed' }
  const address = brand.brand.address.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(', ')
  if (!address) return { status: 'no_address' }
  const saved = (scheduling as { weatherSpot?: { address?: unknown; lat?: unknown; lng?: unknown } } | null | undefined)?.weatherSpot
  if (saved && saved.address === address && typeof saved.lat === 'number' && typeof saved.lng === 'number') return { status: 'ok', lat: saved.lat, lng: saved.lng }
  const key = `${orgId}|${address}`
  if (Date.now() - (unplaced.get(key) ?? 0) < TTL_MS) return { status: 'failed' }
  const at = await geocodeAddressToLatLng(address)
  if (!at) {
    unplaced.set(key, Date.now())
    return { status: 'failed' }
  }
  const { error } = await mergeOrgSettings(admin, orgId, { weatherSpot: { address, lat: at.lat, lng: at.lng } }, { path: [SCHEDULING_SETTINGS_KEY] })
  if (error) console.error('[weather] could not save the company spot', error)
  return { status: 'ok', lat: at.lat, lng: at.lng }
}
