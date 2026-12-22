/**
 * The ONE place server code reads a Google API key (security audit M5, 2026-12-22).
 *
 * Server calls (Geocoding, Static Maps, Solar, Distance Matrix) use only the server key env var. They never fall back to
 * the public browser key `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`: that key sits in every page, so it must stay restricted to
 * HTTP referrers and the Maps JavaScript API, and a server fallback would force it to work server-side too.
 * A missing key returns null (each caller already answers "not configured") and logs once, by env var NAME only.
 */
const warned = new Set<string>()

function readServerKey(name: 'GOOGLE_MAPS_API_KEY' | 'GOOGLE_SOLAR_API_KEY'): string | null {
  const value = process.env[name]?.trim()
  if (value) return value
  if (!warned.has(name)) {
    warned.add(name)
    console.error(`${name} is not set: server-side Google map calls that need it are off (the public browser key is never used on the server).`)
  }
  return null
}

/** Geocoding, Static Maps, Distance Matrix, Solar building insights. */
export function googleMapsServerKey(): string | null {
  return readServerKey('GOOGLE_MAPS_API_KEY')
}

/** Solar API: its own key if set, otherwise the server Maps key (other Solar calls already use that one). */
export function googleSolarServerKey(): string | null {
  return process.env.GOOGLE_SOLAR_API_KEY?.trim() || googleMapsServerKey()
}
