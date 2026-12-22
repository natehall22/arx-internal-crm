/**
 * The ONE place server code reads a Google API key (security audit M5, 2026-12-22).
 *
 * Server calls (Geocoding, Static Maps, Solar, Distance Matrix) use the server key env var `GOOGLE_MAPS_API_KEY`.
 * TEMPORARY fallback (KR-132): production has only the public browser key `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` today, so when
 * the server key is missing we still use the public one and log a warning once per boot (env var NAMES only, never values).
 * Once the owner adds `GOOGLE_MAPS_API_KEY` in Vercel and restricts the public key to referrers + Maps JavaScript API, delete
 * the fallback here (one place) and `/api/health` stops reporting "fallback".
 */
let warnedFallback = false

export type MapsServerKeySource = 'server' | 'fallback' | 'missing'

/** Which key server calls would use right now (for /api/health; no value is ever returned). */
export function mapsServerKeySource(): MapsServerKeySource {
  if (process.env.GOOGLE_MAPS_API_KEY?.trim()) return 'server'
  if (process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim()) return 'fallback'
  return 'missing'
}

/** Geocoding, Static Maps, Distance Matrix, Solar building insights. */
export function googleMapsServerKey(): string | null {
  const server = process.env.GOOGLE_MAPS_API_KEY?.trim()
  if (server) return server
  const publicKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim()
  if (!warnedFallback) {
    warnedFallback = true
    console.warn(
      publicKey
        ? 'GOOGLE_MAPS_API_KEY is not set: server-side Google calls are using NEXT_PUBLIC_GOOGLE_MAPS_API_KEY (temporary fallback, KR-132). Add a server key in Vercel.'
        : 'GOOGLE_MAPS_API_KEY is not set: server-side Google map calls are off.'
    )
  }
  return publicKey || null
}

/** Solar API: its own key if set, otherwise the Maps server key (with the same temporary fallback). */
export function googleSolarServerKey(): string | null {
  return process.env.GOOGLE_SOLAR_API_KEY?.trim() || googleMapsServerKey()
}

/** Test seam: forget the once-per-boot warning. */
export function __resetGoogleServerKeyWarningForTests(): void {
  warnedFallback = false
}
