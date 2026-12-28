import { googleMapsServerKey } from '@/lib/google-server-key'

type LeadPinSource = {
  id: string
  org_id: string
  address_text?: string | null
  lat?: number | string | null
  lng?: number | string | null
}

type LatLng = {
  lat: number
  lng: number
}

type LeadMapPinResult =
  | { ok: true; coords: LatLng }
  | {
      ok: false
      reason:
        | 'missing_coordinates'
        | 'missing_address'
        | 'missing_api_key'
        | 'geocode_failed'
        | 'persist_failed'
    }

function parseCoordinate(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const NOT_A_HOUSE = new Set(['route', 'intersection', 'street_number', 'neighborhood', 'sublocality', 'locality', 'postal_code', 'colloquial_area', 'political', 'administrative_area_level_1', 'administrative_area_level_2', 'administrative_area_level_3', 'country'])

/**
 * Should a quote's automatic satellite photo be left off? Only on a clear answer that the address is not a house; a timeout,
 * quota error, missing key or no result keeps it. A quote with its own photo is not looked up.
 */
export async function satellitePhotoHidden(address: string | null | undefined, ownPhoto: string | null | undefined, timeoutMs = 800): Promise<boolean> {
  if (ownPhoto || !address?.trim()) return false
  return (await geocodeAddress(address, { timeoutMs }))?.notHouse === true
}

export async function geocodeAddressToLatLng(address: string): Promise<LatLng | null> {
  const hit = await geocodeAddress(address)
  return hit ? { lat: hit.lat, lng: hit.lng } : null
}

/** The geocoder's first match with what it matched on: `partial` = only part of the address was found; `state` is the 2-letter code. */
export type GeocodeHit = LatLng & { partial: boolean; state: string | null; stateName: string | null; zip: string | null; /** The geocoder clearly did not find a house: a street, junction or area, or no street number. A rooftop match never is. */ notHouse: boolean }

export async function geocodeAddress(address: string, opts: { timeoutMs?: number } = {}): Promise<GeocodeHit | null> {
  const apiKey = googleMapsServerKey()
  if (!apiKey || !address.trim()) return null

  try {
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json')
    url.searchParams.set('address', address)
    url.searchParams.set('key', apiKey)

    const response = await fetch(url.toString(), {
      cache: 'no-store',
      ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
    })

    if (!response.ok) {
      console.error('Lead pin geocode HTTP error:', response.status)
      return null
    }

    const data = (await response.json()) as {
      status?: string
      results?: Array<{
        geometry?: { location?: { lat?: number; lng?: number }; location_type?: string }
        partial_match?: boolean
        types?: string[]
        address_components?: Array<{ long_name?: string; short_name?: string; types?: string[] }>
      }>
      error_message?: string
    }

    if (data.status !== 'OK') {
      console.error('Lead pin geocode API error:', data.status, data.error_message || '')
      return null
    }

    const location = data.results?.[0]?.geometry?.location
    if (!location || typeof location.lat !== 'number' || typeof location.lng !== 'number') {
      return null
    }

    const part = (type: string) => data.results?.[0]?.address_components?.find((c) => c.types?.includes(type))
    const state = part('administrative_area_level_1')
    return {
      lat: location.lat,
      lng: location.lng,
      partial: data.results?.[0]?.partial_match === true,
      notHouse: data.results?.[0]?.geometry?.location_type !== 'ROOFTOP' && (!part('street_number') || !!data.results?.[0]?.types?.some((t) => NOT_A_HOUSE.has(t))),
      state: state?.short_name ?? null,
      stateName: state?.long_name ?? null,
      zip: part('postal_code')?.short_name ?? null,
    }
  } catch (error) {
    console.error('Lead pin geocode failed:', error)
    return null
  }
}

async function getLeadMapPinResult(
  supabase: any,
  lead: LeadPinSource
): Promise<LeadMapPinResult> {
  const currentLat = parseCoordinate(lead.lat)
  const currentLng = parseCoordinate(lead.lng)
  if (currentLat != null && currentLng != null) {
    return { ok: true, coords: { lat: currentLat, lng: currentLng } }
  }

  const address = lead.address_text?.trim()
  if (!address) return { ok: false, reason: 'missing_address' }

  const apiKey = googleMapsServerKey()
  if (!apiKey) return { ok: false, reason: 'missing_api_key' }

  const coords = await geocodeAddressToLatLng(address)
  if (!coords) return { ok: false, reason: 'geocode_failed' }

  const { error } = await supabase
    .from('leads')
    .update({
      lat: coords.lat,
      lng: coords.lng,
    })
    .eq('id', lead.id)
    .eq('org_id', lead.org_id)

  if (error) {
    console.error('Failed to persist lead map pin:', error.message || error)
    return { ok: false, reason: 'persist_failed' }
  }

  return { ok: true, coords }
}

export async function ensureLeadHasMapPin(
  supabase: any,
  lead: LeadPinSource
): Promise<LatLng | null> {
  const result = await getLeadMapPinResult(supabase, lead)
  return result.ok ? result.coords : null
}

export async function ensureLeadHasMapPinOrThrow(
  supabase: any,
  lead: LeadPinSource
): Promise<LatLng> {
  const result = await getLeadMapPinResult(supabase, lead)
  if (result.ok) return result.coords

  if (result.reason === 'missing_address') {
    throw new Error('Cannot schedule inspection without a mappable address. Add the address and try again.')
  }

  if (result.reason === 'missing_api_key') {
    throw new Error('Cannot create the canvass map pin because Google Maps is not configured.')
  }

  if (result.reason === 'persist_failed') {
    throw new Error('Could not save the house pin for this inspection. Please try again.')
  }

  throw new Error('Could not place a house pin for this inspection. Verify the address and try again.')
}
