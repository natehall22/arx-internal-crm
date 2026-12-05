/**
 * Browser-side address suggestions on the one Google Maps loader (lib/google-maps-client.ts). Prefers Places API (New)
 * (`AutocompleteSuggestion`, with a session token: the typing + the one pick bill as a single session); when the key does
 * not have the new API switched on it falls back to the legacy Places service the app's other search boxes already use.
 * Every failure rejects, and the caller keeps a plain text box — an address Google does not know must never block a form.
 */
import { loadPlacesLibrary } from '@/lib/google-maps-client'
import { parsePlaceAddress, type PlaceAddress } from '@/lib/places-address'

export type Suggestion = { id: string; main: string; secondary: string; text: string; _raw: unknown }
export type LatLng = { lat: number; lng: number }
export type SuggestOptions = { token: unknown; bias?: LatLng | null }

type G = { maps: any }
const g = (): G => (window as unknown as { google: G }).google

export function newSessionToken(): unknown {
  try {
    return new (g().maps.places.AutocompleteSessionToken)()
  } catch {
    return null
  }
}

/** True once the legacy service is the only one that works for this key (the new API answered with an error). */
let legacyOnly = false

export async function fetchSuggestions(input: string, { token, bias }: SuggestOptions): Promise<Suggestion[]> {
  await loadPlacesLibrary()
  const places = g().maps.places
  if (!legacyOnly && places.AutocompleteSuggestion?.fetchAutocompleteSuggestions) {
    try {
      const req: Record<string, unknown> = { input, sessionToken: token ?? undefined, includedRegionCodes: ['us'], includedPrimaryTypes: ['street_address', 'premise', 'subpremise', 'route'] }
      if (bias) req.locationBias = { center: bias, radius: 50000 }
      const res = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions(req)
      return (res?.suggestions ?? [])
        .filter((s: any) => s?.placePrediction)
        .slice(0, 5)
        .map((s: any) => {
          const p = s.placePrediction
          return { id: String(p.placeId ?? p.text?.text ?? Math.random()), main: String(p.mainText?.text ?? p.text?.text ?? ''), secondary: String(p.secondaryText?.text ?? ''), text: String(p.text?.text ?? ''), _raw: p }
        })
    } catch {
      // Places API (New) not enabled on this key (or blocked): use the legacy service from now on.
      if (!places.AutocompleteService) throw new Error('Address suggestions are not available')
      legacyOnly = true
    }
  }
  if (!places.AutocompleteService) throw new Error('Address suggestions are not available')
  const svc = new places.AutocompleteService()
  const req: Record<string, unknown> = { input, sessionToken: token ?? undefined, componentRestrictions: { country: 'us' }, types: ['address'] }
  if (bias && g().maps.LatLng) req.locationBias = { center: new (g().maps.LatLng)(bias.lat, bias.lng), radius: 50000 }
  return new Promise<Suggestion[]>((resolve, reject) => {
    svc.getPlacePredictions(req, (preds: any[] | null, status: string) => {
      if (status === 'ZERO_RESULTS') return resolve([])
      if (status !== 'OK' || !preds) return reject(new Error('Address suggestions are not available'))
      resolve(
        preds.slice(0, 5).map((p) => ({ id: String(p.place_id), main: String(p.structured_formatting?.main_text ?? p.description ?? ''), secondary: String(p.structured_formatting?.secondary_text ?? ''), text: String(p.description ?? ''), _raw: p }))
      )
    })
  })
}

/** The full address for one picked suggestion (this ends the billing session). */
export async function resolveSuggestion(s: Suggestion, token: unknown): Promise<PlaceAddress> {
  const places = g().maps.places
  const raw = s._raw as any
  if (typeof raw?.toPlace === 'function') {
    const place = raw.toPlace()
    await place.fetchFields({ fields: ['addressComponents', 'formattedAddress', 'location'] })
    const loc = place.location ? { lat: place.location.lat(), lng: place.location.lng() } : null
    return parsePlaceAddress(place.addressComponents, { formattedAddress: place.formattedAddress, location: loc })
  }
  return new Promise<PlaceAddress>((resolve, reject) => {
    const svc = new places.PlacesService(document.createElement('div'))
    svc.getDetails({ placeId: s.id, fields: ['address_components', 'formatted_address', 'geometry'], sessionToken: token ?? undefined }, (r: any, status: string) => {
      if (status !== 'OK' || !r) return reject(new Error('Could not read that address'))
      const loc = r.geometry?.location ? { lat: r.geometry.location.lat(), lng: r.geometry.location.lng() } : null
      resolve(parsePlaceAddress(r.address_components, { formattedAddress: r.formatted_address, location: loc }))
    })
  })
}
