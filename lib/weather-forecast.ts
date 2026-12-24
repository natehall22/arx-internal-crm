/**
 * Weather and work, server side: where the company is (its saved business address through the existing geocoder) and the National
 * Weather Service gridpoint forecast for that spot. Every failure is an answer ("failed" / "no_address" / "bad_address"), never a
 * throw and never an empty forecast that would read as clear weather.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { geocodeAddress, type GeocodeHit } from '@/lib/lead-map-pin'
import { getOrgBrandResult } from '@/lib/org-brand'
import { mergeOrgSettings } from '@/lib/org-settings'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'
import { NWS_TIMEOUT_MS, NWS_USER_AGENT } from '@/lib/weather-nws'
import type { GridProperties } from '@/lib/weather-work'

const TTL_MS = 60 * 60 * 1000
/** A failed forecast read is not asked again for this long, so an outage does not make every view wait it out. */
export const FAIL_TTL_MS = 3 * 60 * 1000
const GEOCODE_TIMEOUT_MS = 5000

type Entry<T> = { until: number; value: Promise<T | null> }
type Cell = { url: string; near: string | null }
/** Public data keyed by place and grid cell (never by company), so companies next door share a cell and nothing else. */
const cells = new Map<string, Entry<Cell>>()
const grids = new Map<string, Entry<GridProperties>>()
/** Keyed by company AND address: each geocode is a paid call, so it is not repeated even when saving the spot fails. */
const placed = new Map<string, { lat: number; lng: number }>()
const unplaced = new Map<string, { until: number; status: 'failed' | 'bad_address' }>()

export function clearForecastCache(): void {
  cells.clear()
  grids.clear()
  placed.clear()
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

/** One read per key per hour; a failed one is remembered for a few minutes. */
function cached<T>(map: Map<string, Entry<T>>, key: string, read: () => Promise<T | null>): Promise<T | null> {
  const hit = map.get(key)
  if (hit && Date.now() < hit.until) return hit.value
  const entry: Entry<T> = { until: Date.now() + TTL_MS, value: Promise.resolve(null) }
  entry.value = read().then((v) => {
    if (v === null) entry.until = Date.now() + FAIL_TTL_MS
    return v
  })
  map.set(key, entry)
  return entry.value
}

/** The forecast for a spot and the town NWS says it is near (shown on the card, so a wrong place is visible). */
export async function fetchGridForecast(lat: number, lng: number): Promise<{ grid: GridProperties; near: string | null } | null> {
  // NWS answers at most 4 decimals.
  const point = `${lat.toFixed(4)},${lng.toFixed(4)}`
  const cell = await cached(cells, point, async () => {
    const p = (await nws(`https://api.weather.gov/points/${point}`))?.properties
    const url = p?.forecastGridData
    if (typeof url !== 'string' || !url.startsWith('https://api.weather.gov/')) return null
    const city = (p?.relativeLocation as { properties?: { city?: unknown } } | undefined)?.properties?.city
    return { url, near: typeof city === 'string' && city.trim() ? city.trim() : null }
  })
  if (!cell) return null
  const grid = await cached(grids, cell.url, async () => {
    const p = (await nws(cell.url))?.properties as GridProperties | undefined
    return p?.temperature?.values?.length ? p : null
  })
  return grid ? { grid, near: cell.near } : null
}

/**
 * Is this match the address that was typed? A partial match is refused (the geocoder guesses another town), and the state and ZIP
 * written in the address must agree with the match. An address with neither cannot be checked, so it is refused too.
 */
export function matchesAddress(address: string, hit: Pick<GeocodeHit, 'partial' | 'state' | 'stateName' | 'zip'>): boolean {
  if (hit.partial || !hit.state) return false
  const tail = address.replace(/[\s,]*(USA|US|United States)\.?\s*$/i, '').trim()
  const zip = /(?:^|[\s,])(\d{5})(?:-\d{4})?$/.exec(tail)?.[1] ?? null
  const rest = zip ? tail.slice(0, tail.lastIndexOf(zip)).replace(/[\s,]+$/, '') : tail
  const names = [hit.state, hit.stateName].filter(Boolean).join('|')
  const stateAgrees = new RegExp(`(^|[\\s,])(${names})\\.?$`, 'i').test(rest)
  if (zip) {
    // A different 2-letter state written after a comma is a contradiction even when the ZIP matches.
    const written = /,\s*(?:[^,]*\s)?([A-Z]{2})\.?$/.exec(rest)?.[1]
    return zip === hit.zip && (stateAgrees || !written || !US_STATES.has(written))
  }
  return stateAgrees
}

const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR'.split(' '))

export type CompanySpot = { status: 'ok'; lat: number; lng: number } | { status: 'no_address' } | { status: 'bad_address' } | { status: 'failed' }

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
  const known = placed.get(key)
  if (known) return { status: 'ok', ...known }
  const miss = unplaced.get(key)
  if (miss && Date.now() < miss.until) return { status: miss.status }
  const hit = await geocodeAddress(address, { timeoutMs: GEOCODE_TIMEOUT_MS })
  if (!hit || !matchesAddress(address, hit)) {
    const status = hit ? 'bad_address' : 'failed'
    unplaced.set(key, { until: Date.now() + (hit ? TTL_MS : FAIL_TTL_MS), status })
    return { status }
  }
  const at = { lat: hit.lat, lng: hit.lng }
  placed.set(key, at)
  const { error } = await mergeOrgSettings(admin, orgId, { weatherSpot: { address, ...at } }, { path: [SCHEDULING_SETTINGS_KEY] })
  if (error) console.error('[weather] could not save the company spot', error)
  return { status: 'ok', ...at }
}
