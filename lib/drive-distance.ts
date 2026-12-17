/**
 * DRIVING miles from the company's office to a job, for the quote travel rule (lib/quote-margin.ts; owner decision 2026-12-16:
 * 70 driving miles or more gets the travel fee). Server only: the Google key never reaches the browser.
 *
 * Which Google API: the Routes API `computeRouteMatrix` first (the current one); if the key answers that it is not enabled
 * (HTTP 403 / PERMISSION_DENIED), the legacy Distance Matrix API. If neither answers, the result is null and the builder asks
 * "Distance unknown — add travel fee?". There is NO straight-line fallback here (a straight line under-reads roads by 15-30%).
 *
 * Cache: one answer per (company, office address, job address) in `quote_drive_distances` (migration 202612160120, NOT applied).
 * A new office or job address is a new key, so it is computed again; nothing else recomputes it. Until the table exists the answer is
 * kept in this server's memory only (still never per keystroke: the builder asks once when it opens).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const METERS_PER_MILE = 1609.344
const TIMEOUT_MS = 4000
const memory = new Map<string, number>()

/** The address as a cache key: trimmed, single spaces, lower case. Line breaks become commas. */
export function addressKey(address: string): string {
  return address.replace(/\s*\n+\s*/g, ', ').replace(/\s+/g, ' ').trim().toLowerCase()
}

export type DriveFetch = (url: string, init: RequestInit) => Promise<Response>

/** Driving meters from the Routes API, or 'not_enabled', or null (failure). */
async function routesApiMeters(from: string, to: string, key: string, f: DriveFetch): Promise<number | 'not_enabled' | null> {
  const res = await f('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'originIndex,destinationIndex,distanceMeters,condition' },
    body: JSON.stringify({ origins: [{ waypoint: { address: from } }], destinations: [{ waypoint: { address: to } }], travelMode: 'DRIVE' }),
    cache: 'no-store',
  })
  if (res.status === 403) return 'not_enabled'
  if (!res.ok) return null
  const rows = (await res.json().catch(() => null)) as Array<{ distanceMeters?: number; condition?: string }> | null
  const row = Array.isArray(rows) ? rows[0] : null
  if (!row || row.condition !== 'ROUTE_EXISTS' || typeof row.distanceMeters !== 'number' || !Number.isFinite(row.distanceMeters)) return null
  return row.distanceMeters
}

/** Driving meters from the legacy Distance Matrix API, or null. */
async function distanceMatrixMeters(from: string, to: string, key: string, f: DriveFetch): Promise<number | null> {
  const url = new URL('https://maps.googleapis.com/maps/api/distancematrix/json')
  url.searchParams.set('origins', from)
  url.searchParams.set('destinations', to)
  url.searchParams.set('units', 'imperial')
  url.searchParams.set('key', key)
  const res = await f(url.toString(), { cache: 'no-store' })
  if (!res.ok) return null
  const data = (await res.json().catch(() => null)) as { status?: string; rows?: Array<{ elements?: Array<{ status?: string; distance?: { value?: number } }> }> } | null
  const el = data?.status === 'OK' ? data.rows?.[0]?.elements?.[0] : null
  const v = el?.status === 'OK' ? el.distance?.value : null
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** Driving miles (1 decimal) between two addresses through Google, or null. Never throws. */
export async function fetchDrivingMiles(from: string, to: string, opts: { fetchImpl?: DriveFetch; apiKey?: string | null } = {}): Promise<number | null> {
  const key = opts.apiKey ?? process.env.GOOGLE_MAPS_API_KEY ?? process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? null
  if (!key || !from.trim() || !to.trim()) return null
  const base = opts.fetchImpl ?? ((u: string, i: RequestInit) => fetch(u, i))
  const f: DriveFetch = (u, i) => {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    return base(u, { ...i, signal: ctrl.signal }).finally(() => clearTimeout(t))
  }
  try {
    let meters = await routesApiMeters(from, to, key, f)
    if (meters === 'not_enabled') meters = await distanceMatrixMeters(from, to, key, f)
    return meters === null ? null : Math.round((meters / METERS_PER_MILE) * 10) / 10
  } catch {
    return null
  }
}

const isMissingTable = (e: { code?: string; message?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /quote_drive_distances/.test(e.message ?? '') && /does not exist|schema cache/.test(e.message ?? ''))

/**
 * Cached driving miles for one company, office and job address. Reads the cache first; on a miss asks Google once and stores the
 * answer (a failed answer is NOT stored, so a hiccup or a key that is enabled later is tried again next time).
 */
export async function drivingMilesCached(
  admin: SupabaseClient,
  orgId: string,
  officeAddress: string,
  jobAddress: string,
  opts: { fetchImpl?: DriveFetch; apiKey?: string | null } = {}
): Promise<number | null> {
  const from = addressKey(officeAddress)
  const to = addressKey(jobAddress)
  if (!from || !to) return null
  const memKey = `${orgId}|${from}|${to}`
  if (memory.has(memKey)) return memory.get(memKey) ?? null
  const db = orgDb(admin, orgId)
  let tableReady = true
  const { data, error } = await db.from('quote_drive_distances').select('miles').eq('from_key', from).eq('to_key', to).maybeSingle()
  if (error) {
    if (isMissingTable(error) || isMissingColumn(error, 'miles')) tableReady = false
    else return null // an unreadable cache is "unknown", never a fresh paid lookup on every open
  } else if (data && Number.isFinite(Number((data as { miles?: unknown }).miles))) {
    const miles = Number((data as { miles: unknown }).miles)
    memory.set(memKey, miles)
    return miles
  }
  const miles = await fetchDrivingMiles(officeAddress, jobAddress, opts)
  if (miles === null) return null
  memory.set(memKey, miles)
  if (tableReady) {
    // Two people opening the same quote at once both store the same answer: the unique key keeps one row.
    await db.from('quote_drive_distances').upsert({ from_key: from, to_key: to, miles, computed_at: new Date().toISOString() }, { onConflict: 'org_id,from_key,to_key', ignoreDuplicates: true })
  }
  return miles
}

/** Test seam: forget remembered answers. */
export function __clearDriveDistanceMemory(): void {
  memory.clear()
}
